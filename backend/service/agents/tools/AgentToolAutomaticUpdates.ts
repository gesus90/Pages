import { SerialQueue } from "@/backend/concurrency/SerialQueue";
import {
  AgentAccessDeniedError,
  AgentError,
} from "@/backend/error/AgentErrors";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";
import { requireAgentAdministrator } from "@/backend/service/agents/AgentServiceAccess";
import { zonedInstant } from "@/backend/service/automation/AutomationSchedule";
import {
  addDays,
  serverTimeZone,
  toLocal,
} from "@/backend/service/calendar/CalendarTime";
import { isAgentToolUpdateTime } from "@/definition/AgentTools";

import { readActiveToolRuns } from "./AgentToolActiveRuns";
import { DEFAULT_AGENT_TOOL_AUTOMATIC_STATE } from "./AgentToolAutomaticState";
import { agentToolCombination } from "./AgentToolCombinations";

import type { AcpResourceScheduler } from "@/backend/service/agents/AcpResourceScheduler";
import type { AccountAccess } from "@/definition/Authorization";
import type {
  AgentToolAutomaticStatus,
  AgentToolAutomaticUpdatesView,
  AgentToolDiagnostic,
  AgentToolId,
  AgentToolPhase,
  AgentToolView,
} from "@/definition/AgentTools";
import type {
  AgentToolAutomaticPair,
  AgentToolAutomaticResult,
  AgentToolAutomaticRun,
  AgentToolAutomaticState,
  AgentToolWaitingUpdate,
} from "./AgentToolAutomaticState";
import type { AgentToolFiles } from "./AgentToolFiles";
import type { AgentToolManagerService } from "./AgentToolManagerService";
import type { AgentToolUpdateJobs } from "./AgentToolUpdateJobs";

interface AutomaticUpdateDependencies {
  readonly files: Pick<
    AgentToolFiles,
    "readAutomaticUpdates" | "writeAutomaticUpdates" | "lock" | "isLocked"
  >;
  readonly manager: Pick<
    AgentToolManagerService,
    "start" | "whenInventoryReady" | "checkUpdates" | "list" | "activities"
  >;
  readonly jobs: Pick<AgentToolUpdateJobs, "complete" | "onManualStart">;
  /** The durable runs of every Pages process; a separate engine shows its runs only there. */
  readonly resources: Pick<AcpResourceScheduler, "reservations">;
  /** Loads the current rights of an account, or `null` when it no longer exists. */
  readonly account: (userId: string) => Promise<AccountAccess | null>;
  /** Epoch clock in milliseconds. */
  readonly now?: () => number;
  readonly timeZone?: string;
}

/** The setting an administrator saves on the Tools page. */
export interface AgentToolAutomaticSetting {
  readonly enabled: boolean;
  /** `HH:MM` in the time zone of the server. */
  readonly time: string;
}

/** One daily start: its local date and its instant. */
interface DailySlot {
  readonly date: string;
  readonly at: number;
}

/** A pair with a newer checked release and the row whose update moves it. */
interface UpdateCandidate extends AgentToolAutomaticPair {
  readonly requested: AgentToolView;
}

/** The installation that runs now, counted in tools. */
interface InstallationProgress {
  readonly total: number;
  readonly done: number;
  readonly current: AgentToolAutomaticPair;
}

/** The run whose pairs are updated now. */
interface ActiveRun {
  readonly actor: AccountAccess;
  /** Identifies the run in the kept state. */
  readonly startedAt: string;
  readonly signal: AbortSignal;
}

const COMPONENT = "AgentToolAutomaticUpdates";
/** How often the end of the remembered runs is checked. */
const WAITING_CHECK_MS = 10_000;
/** Steps of a pair that come after its CLI is installed and checked. */
const ADAPTER_PHASES: ReadonlySet<AgentToolPhase> = new Set([
  "installing_adapter",
  "verifying_adapter",
  "activating",
  "rebinding",
]);

function slotOf(date: string, time: string, timeZone: string): DailySlot {
  const instant = zonedInstant(`${date}T${time}`, timeZone);
  return { date, at: instant === null ? Number.NaN : Date.parse(instant) };
}

/**
 * The daily slot that has to run now.
 * @remarks
 * Only the latest passed slot counts, so several missed days lead to one run.
 * It has to lie after the moment the setting was saved and must not have
 * begun yet. A begun date in the future comes from a clock that was set back
 * since and blocks nothing.
 */
function dueSlot(
  state: AgentToolAutomaticState,
  now: number,
  timeZone: string,
): DailySlot | null {
  const { enabled, time, configuredAt, lastScheduledSlot } = state;
  if (!enabled || configuredAt === null) return null;
  const today = toLocal(now, timeZone).date;
  const latest = [today, addDays(today, -1)]
    .map((date) => slotOf(date, time, timeZone))
    .find((slot) => slot.at <= now);
  if (!latest || latest.at <= Date.parse(configuredAt)) return null;
  const isBegun =
    lastScheduledSlot !== null &&
    lastScheduledSlot <= today &&
    latest.date <= lastScheduledSlot;
  return isBegun ? null : latest;
}

function nextSlot(
  state: AgentToolAutomaticState,
  now: number,
  timeZone: string,
): DailySlot | null {
  if (!state.enabled) return null;
  const today = toLocal(now, timeZone).date;
  return (
    [today, addDays(today, 1)]
      .map((date) => slotOf(date, state.time, timeZone))
      .find((slot) => slot.at > now) ?? null
  );
}

function pairOf(candidate: AgentToolAutomaticPair): AgentToolAutomaticPair {
  return { id: candidate.id, tools: candidate.tools };
}

function skippedResult(
  pair: AgentToolAutomaticPair,
  diagnostic: AgentToolDiagnostic | null,
): AgentToolAutomaticResult {
  return { ...pairOf(pair), outcome: "skipped", diagnostic };
}

function toolCount(pairs: readonly AgentToolAutomaticPair[]): number {
  return pairs.reduce((sum, pair) => sum + pair.tools.length, 0);
}

function withoutPair<T extends AgentToolAutomaticPair>(
  entries: readonly T[],
  id: AgentToolId,
): readonly T[] {
  return entries.filter((entry) => entry.id !== id);
}

function withResult(
  run: AgentToolAutomaticRun,
  result: AgentToolAutomaticResult,
): AgentToolAutomaticRun {
  return {
    ...run,
    current: run.current?.id === result.id ? null : run.current,
    results: [...withoutPair(run.results, result.id), result],
  };
}

// System, disabled and missing tools have no managed generation an update could replace.
function updateCandidates(
  tools: readonly AgentToolView[],
): readonly UpdateCandidate[] {
  const pairs = new Map<AgentToolId, AgentToolView[]>();
  for (const tool of tools) {
    const { isSupported, isNewer } = tool.update;
    if (!isSupported || !isNewer || tool.source !== "managed") continue;
    const id = agentToolCombination(tool.id).cli.id;
    pairs.set(id, [...(pairs.get(id) ?? []), tool]);
  }
  return [...pairs].flatMap(([id, views]) => {
    const requested =
      views.find((view) => view.update.blocker === null) ?? views[0];
    return requested
      ? [{ id, tools: views.map((view) => view.id), requested }]
      : [];
  });
}

/**
 * Installs found updates once per day at the time an administrator set.
 * @remarks
 * Every run acts for the account that saved the setting, as long as it is an
 * active administrator account at that moment, and uses the same search, lock and update steps as a click on
 * the Tools page. A pair of a CLI and its adapter that agents use waits for
 * exactly the runs that were active when its update was due; runs that start
 * later use the old generation and do not extend the wait. Setting, daily
 * slot, waiting updates and results are kept in the tools directory, so a
 * restart neither repeats a run nor forgets a waiting update.
 */
export class AgentToolAutomaticUpdates {
  private readonly dependencies: AutomaticUpdateDependencies;
  private readonly now: () => number;
  private readonly timeZone: string;
  private readonly changes = new SerialQueue();
  private progress: InstallationProgress | null = null;
  private pending: Promise<void> | null = null;

  public constructor(dependencies: AutomaticUpdateDependencies) {
    this.dependencies = dependencies;
    this.now = dependencies.now ?? ((): number => Date.now());
    this.timeZone = dependencies.timeZone ?? serverTimeZone();
    dependencies.jobs.onManualStart(async (id) => {
      // The accepted update runs either way; the next look at the pair drops a kept wait.
      try {
        await this.endWaiting(id);
      } catch (error: unknown) {
        logCaughtError(COMPONENT, error, "warn");
      }
    });
  }

  /**
   * Saves the switch and the daily time.
   * @param actor - The requesting account; later runs use the rights it has then.
   * @param setting - The switch and the time `HH:MM` of the server's time zone.
   * @remarks
   * The first slot after this moment counts, also on the same day. Switching
   * the updates off also ends every wait; the manual functions stay as they are.
   */
  public async configure(
    actor: AccountAccess,
    setting: AgentToolAutomaticSetting,
  ): Promise<void> {
    requireAgentAdministrator(actor);
    const { enabled, time } = setting;
    if (!isAgentToolUpdateTime(time))
      throw new AgentError("configuration_invalid");
    await this.change((state) => ({
      ...state,
      enabled,
      time,
      configuredByUserId: actor.userId,
      configuredAt: this.timestamp(),
      lastScheduledSlot: null,
      waiting: enabled ? state.waiting : [],
      lastRun: enabled && !state.lastRun?.skipped ? state.lastRun : null,
    }));
    this.log("configured", {
      state: enabled ? "enabled" : "disabled",
      userId: actor.userId,
    });
  }

  /** The setting with its one current status; requires active system administrator rights. */
  public async view(
    actor: AccountAccess,
  ): Promise<AgentToolAutomaticUpdatesView> {
    const tools = this.dependencies.manager.list(actor);
    const state = await this.read();
    const next = nextSlot(state, this.now(), this.timeZone);
    return {
      enabled: state.enabled,
      time: state.time,
      timeZone: this.timeZone,
      nextCheckAt: next === null ? null : new Date(next.at).toISOString(),
      status: this.status(state, tools),
      waitingTools: state.waiting.flatMap(
        (entry) => agentToolCombination(entry.id).ids,
      ),
    };
  }

  /**
   * Runs the due daily slot and switches the waiting pairs whose remembered runs ended.
   * @param signal - Ends the work before its next pair; a begun update ends with the manager.
   */
  public runDue(signal: AbortSignal): Promise<void> {
    this.pending ??= this.work(signal).finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  /** Milliseconds until the next slot or the next look at the waiting pairs; `null` without either. */
  public async nextDelayMs(): Promise<number | null> {
    const state = await this.read();
    if (!state.enabled) return null;
    const now = this.now();
    const next = nextSlot(state, now, this.timeZone);
    const untilNext = next === null ? null : next.at - now;
    if (state.waiting.length === 0) return untilNext;
    return Math.min(WAITING_CHECK_MS, untilNext ?? WAITING_CHECK_MS);
  }

  /** Waits for running work to settle, after the manager's shutdown ended its children. */
  public async shutdown(): Promise<void> {
    await this.pending;
    await this.changes.idle();
  }

  private async work(signal: AbortSignal): Promise<void> {
    try {
      await this.settleInterrupted();
      await this.runDailySlot(signal);
      await this.switchWaiting(signal);
    } catch (error: unknown) {
      logCaughtError(COMPONENT, error, "warn");
    } finally {
      this.progress = null;
    }
  }

  private async runDailySlot(signal: AbortSignal): Promise<void> {
    const state = await this.read();
    if (signal.aborted || !dueSlot(state, this.now(), this.timeZone)) return;
    // Loaded before the slot begins, so a database error leaves the slot open for a repetition.
    const actor = await this.administrator(state);
    const startedAt = this.timestamp();
    const begun = await this.change((current) => {
      const slot = dueSlot(current, this.now(), this.timeZone);
      if (!slot || current.configuredByUserId !== state.configuredByUserId)
        return null;
      return {
        ...current,
        lastScheduledSlot: slot.date,
        waiting: actor === null ? [] : current.waiting,
        lastRun: {
          trigger: "automatic",
          startedAt,
          finishedAt: actor === null ? startedAt : null,
          skipped: actor === null ? "administrator_required" : null,
          current: null,
          results: [],
        },
      };
    });
    if (!begun) return;
    if (actor === null) {
      this.log("skipped", { reason: "administrator_required" });
      return;
    }
    this.log("started", { userId: actor.userId });
    try {
      await this.updateAll({ actor, startedAt, signal });
    } finally {
      const ended = await this.changeRun(startedAt, (run) => ({
        lastRun: { ...run, finishedAt: this.timestamp() },
      }));
      this.log("completed", { count: ended?.lastRun?.results.length ?? 0 });
    }
  }

  private async updateAll(run: ActiveRun): Promise<void> {
    const { manager } = this.dependencies;
    await manager.start([], "all");
    await manager.whenInventoryReady();
    if (run.signal.aborted) return;
    await manager.checkUpdates(run.actor);
    const free: AgentToolAutomaticPair[] = [];
    const activeRuns = await this.activeRuns();
    for (const candidate of updateCandidates(manager.list(run.actor))) {
      if (run.signal.aborted) return;
      const refusal = await this.refusalOf(candidate);
      const runIds = activeRuns(candidate.id);
      if (refusal !== null) await this.finish(run.startedAt, refusal);
      else if (runIds.length > 0)
        await this.wait(run.startedAt, candidate, runIds);
      else free.push(candidate);
    }
    await this.installAll(run, free, false);
  }

  /**
   * Updates pairs one after another; an error in one never stops the others.
   * @param run - The run the results belong to.
   * @param pairs - The pairs to update.
   * @param hasWaited - The remembered runs ended, so runs that started later no longer count.
   * @remarks
   * The pairs before may take minutes, so each one is read again right before its turn.
   */
  private async installAll(
    run: ActiveRun,
    pairs: readonly AgentToolAutomaticPair[],
    hasWaited: boolean,
  ): Promise<void> {
    const total = toolCount(pairs);
    let done = 0;
    for (const pair of pairs) {
      if (run.signal.aborted) return;
      const candidate = updateCandidates(
        this.dependencies.manager.list(run.actor),
      ).find(({ id }) => id === pair.id);
      const refusal = candidate
        ? await this.refusalOf(candidate)
        : skippedResult(pair, null);
      const runIds = hasWaited ? [] : (await this.activeRuns())(pair.id);
      if (!candidate || refusal) {
        // The pair is current by now, or a manual update took it over.
        await this.finish(run.startedAt, refusal ?? skippedResult(pair, null));
        await this.endWaiting(pair.id);
      } else if (runIds.length > 0) {
        await this.wait(run.startedAt, candidate, runIds);
      } else {
        this.progress = { total, done, current: pairOf(candidate) };
        if (!(await this.install(run, candidate))) return;
      }
      done += pair.tools.length;
    }
  }

  /**
   * Updates one pair and keeps its result.
   * @returns `false` when the updates were switched off or saved for another run in between.
   */
  private async install(
    { actor, startedAt }: ActiveRun,
    candidate: UpdateCandidate,
  ): Promise<boolean> {
    const pair = pairOf(candidate);
    // Kept first: after a crash the pair counts as interrupted and is not started again.
    const begun = await this.changeRun(startedAt, (run, state) => ({
      lastRun: { ...run, current: pair },
      waiting: withoutPair(state.waiting, pair.id),
    }));
    if (!begun) return false;
    const { requested } = candidate;
    const result = await this.dependencies.jobs.complete(
      actor,
      requested.id,
      requested.update.target,
    );
    await this.finish(startedAt, { ...pair, ...result });
    return true;
  }

  // Pairs that already wait keep the runs remembered first, so later runs never extend the wait.
  private async wait(
    startedAt: string,
    candidate: UpdateCandidate,
    runIds: readonly string[],
  ): Promise<void> {
    const pair = pairOf(candidate);
    await this.changeRun(startedAt, (run, state) => {
      const known = state.waiting.find((entry) => entry.id === pair.id);
      const entry: AgentToolWaitingUpdate = {
        ...pair,
        targetVersions: candidate.requested.update.targetVersions,
        runIds: known?.runIds ?? runIds,
        since: known?.since ?? this.timestamp(),
      };
      return {
        lastRun: withResult(run, {
          ...pair,
          outcome: "waiting",
          diagnostic: null,
        }),
        waiting: [...withoutPair(state.waiting, pair.id), entry],
      };
    });
    this.log("waiting", { tool: pair.id, count: runIds.length });
  }

  private async finish(
    startedAt: string,
    result: AgentToolAutomaticResult,
  ): Promise<void> {
    this.log(result.outcome, {
      tool: result.id,
      diagnostic: result.diagnostic,
    });
    await this.changeRun(startedAt, (run) => ({
      lastRun: withResult(run, result),
    }));
  }

  // A manual update of the pair runs, or its checked release cannot be installed.
  private async refusalOf(
    candidate: UpdateCandidate,
  ): Promise<AgentToolAutomaticResult | null> {
    const isLocked = await this.dependencies.files.isLocked(candidate.id);
    const diagnostic = isLocked
      ? "update_running"
      : candidate.requested.update.blocker;
    return diagnostic === null ? null : skippedResult(candidate, diagnostic);
  }

  private async switchWaiting(signal: AbortSignal): Promise<void> {
    const { waiting } = await this.read();
    if (signal.aborted || waiting.length === 0) return;
    const activeRuns = await this.activeRuns();
    const isActive = (entry: AgentToolWaitingUpdate, runId: string): boolean =>
      activeRuns(entry.id).includes(runId);
    const changed = await this.change((current) =>
      current.waiting.some((entry) =>
        entry.runIds.some((runId) => !isActive(entry, runId)),
      )
        ? {
            ...current,
            waiting: current.waiting.map((entry) => ({
              ...entry,
              runIds: entry.runIds.filter((runId) => isActive(entry, runId)),
            })),
          }
        : null,
    );
    const state = changed ?? (await this.read());
    const free = state.waiting.filter((entry) => entry.runIds.length === 0);
    if (!state.lastRun || free.length === 0) return;
    const actor = await this.administrator(state);
    if (actor === null) {
      await this.changeRun(state.lastRun.startedAt, (run) => ({
        lastRun: { ...run, skipped: "administrator_required" },
        waiting: [],
      }));
      this.log("skipped", { reason: "administrator_required" });
      return;
    }
    const { manager } = this.dependencies;
    await manager.start([], "all");
    await manager.whenInventoryReady();
    await this.installAll(
      { actor, startedAt: state.lastRun.startedAt, signal },
      free,
      true,
    );
  }

  private async endWaiting(id: AgentToolId): Promise<void> {
    const pair = agentToolCombination(id).cli.id;
    await this.change((state) =>
      state.waiting.some((entry) => entry.id === pair)
        ? { ...state, waiting: withoutPair(state.waiting, pair) }
        : null,
    );
  }

  // A run whose process ended in between is closed; its begun pair is not started again.
  private async settleInterrupted(): Promise<void> {
    const { lastRun } = await this.read();
    if (!lastRun || (lastRun.finishedAt !== null && lastRun.current === null))
      return;
    const { current } = lastRun;
    // Another live process still updates this pair and keeps the result itself.
    if (current && (await this.dependencies.files.isLocked(current.id))) return;
    if (current)
      await this.finish(lastRun.startedAt, {
        ...current,
        outcome: "failed",
        diagnostic: "update_interrupted",
      });
    await this.changeRun(lastRun.startedAt, (run) => ({
      lastRun: { ...run, finishedAt: run.finishedAt ?? this.timestamp() },
    }));
  }

  private activeRuns(): ReturnType<typeof readActiveToolRuns> {
    const { manager, resources } = this.dependencies;
    return readActiveToolRuns(manager, resources);
  }

  // The account's rights decide anew for every run. A run has no session in which someone
  // switches the admin mode on, so an active administrator account is enough.
  private async administrator(
    state: AgentToolAutomaticState,
  ): Promise<AccountAccess | null> {
    if (state.configuredByUserId === null) return null;
    const account = await this.dependencies.account(state.configuredByUserId);
    if (account === null) return null;
    const actor: AccountAccess = account.isAdmin
      ? { ...account, mode: "admin" }
      : account;
    try {
      requireAgentAdministrator(actor);
      return actor;
    } catch (error: unknown) {
      if (error instanceof AgentAccessDeniedError) return null;
      throw error;
    }
  }

  private status(
    state: AgentToolAutomaticState,
    tools: readonly AgentToolView[],
  ): AgentToolAutomaticStatus {
    if (this.progress) return this.runningStatus(this.progress, tools);
    if (!state.enabled) return { kind: "scheduled" };
    // A repeated click that succeeded ends the failure before the next attempt.
    const failed = (state.lastRun?.results ?? [])
      .filter((result) => result.outcome === "failed")
      .flatMap((result) => result.tools)
      .filter((id) =>
        tools.some(
          (tool) => tool.id === id && tool.operation?.state === "failed",
        ),
      );
    if (failed.length > 0) return { kind: "failed", count: failed.length };
    if (state.waiting.length > 0)
      return { kind: "waiting", count: toolCount(state.waiting) };
    return { kind: state.lastRun?.skipped ? "skipped" : "scheduled" };
  }

  private runningStatus(
    progress: InstallationProgress,
    tools: readonly AgentToolView[],
  ): AgentToolAutomaticStatus {
    const { total, done, current } = progress;
    const phase = tools.find((tool) => tool.id === current.id)?.operation
      ?.phase;
    const isAtAdapter =
      current.tools.length > 1 &&
      phase !== undefined &&
      ADAPTER_PHASES.has(phase);
    return {
      kind: "running",
      total,
      current: Math.min(total, done + (isAtAdapter ? 2 : 1)),
    };
  }

  private async read(): Promise<AgentToolAutomaticState> {
    return (
      (await this.dependencies.files.readAutomaticUpdates()) ??
      DEFAULT_AGENT_TOOL_AUTOMATIC_STATE
    );
  }

  /**
   * Changes the kept state under the lock all Pages processes share.
   * @param apply - Returns the next state, or `null` to leave it as it is.
   * @returns The written state, or `null` when nothing changed.
   */
  private change(
    apply: (state: AgentToolAutomaticState) => AgentToolAutomaticState | null,
  ): Promise<AgentToolAutomaticState | null> {
    const { files } = this.dependencies;
    return this.changes.run(async () => {
      const release = await files.lock("automatic_updates");
      try {
        const next = apply(await this.read());
        if (next !== null) await files.writeAutomaticUpdates(next);
        return next;
      } finally {
        await release();
      }
    });
  }

  // Changes only the run that began at this time, so a late result never reaches a newer setting.
  private changeRun(
    startedAt: string,
    apply: (
      run: AgentToolAutomaticRun,
      state: AgentToolAutomaticState,
    ) => Pick<AgentToolAutomaticState, "lastRun"> &
      Partial<Pick<AgentToolAutomaticState, "waiting">>,
  ): Promise<AgentToolAutomaticState | null> {
    return this.change((state) =>
      state.enabled && state.lastRun?.startedAt === startedAt
        ? { ...state, ...apply(state.lastRun, state) }
        : null,
    );
  }

  private timestamp(): string {
    return new Date(this.now()).toISOString();
  }

  private log(
    event: string,
    metadata: Readonly<Record<string, string | number | null>>,
  ): void {
    logEvent({
      level: event === "failed" || event === "skipped" ? "warn" : "info",
      event: `agent.tools.automatic_update.${event}`,
      component: COMPONENT,
      message: `Automatic agent tool update: ${event}`,
      metadata: { origin: "automatic", ...metadata },
    });
  }
}
