import { planRunWait, visiblePlanRunWait } from "@/definition/AgentPlanRunWait";

import { activeStages, describePlanRun } from "./AgentPlanActiveRuns";
import { canIdentifyPlanRun, planResumeKind } from "./AgentPlanControl";
import { isPlanHistoryReadFailure } from "./AgentPlanControlAccess";
import { planRunStateKey } from "./AgentPlanRunFingerprint";
import { readAuthorizedPlanRun } from "./AgentPlanRunReader";
import { readPlanRunRelease } from "./AgentPlanRunReleases";
import { failureReason } from "./AgentPlanRunTransitions";
import { readPlanSnapshot } from "./AgentPlanSnapshot";

import type { AgentPlanLatestRunEntry } from "@/backend/database/repositories/agent/AgentPlanRunRepository";
import type { AgentPlanRun, AgentPlanSummary } from "@/definition/AgentPlan";
import type { AgentPlanResumeKind } from "@/definition/AgentPlanControl";
import type {
  AgentPlanActiveRun,
  AgentPlanActiveStep,
} from "./AgentPlanActiveRuns";
import type { PlanStepProjection } from "./AgentPlanRunFingerprint";
import type { AgentPlanService, PlanDependencies } from "./AgentPlanService";
import type { ReadableRun } from "./diagnosis/AgentPlanRunTeamReader";

/** How long a checked run counts as checked; the session check of a connection has the same pace. */
export const PLAN_OVERVIEW_CHECK_MILLISECONDS = 60_000;

/** Most runs one read checks again only because their last check expired. */
export const PLAN_OVERVIEW_MAXIMUM_EXPIRED_CHECKS = 20;

/** The failure of a run; neither field carries free text. */
export interface AgentPlanOverviewFailure {
  /** The machine code of the failure; `null` for any other content. */
  readonly code: string | null;
  /** Name of the first failed step; `null` when only the run failed. */
  readonly stepName: string | null;
}

/** What the overview tells about the latest own run of a plan. */
export interface AgentPlanOverviewRun {
  readonly id: string;
  readonly status: AgentPlanRun["status"];
  /** Names of the steps that run now, in flow order. */
  readonly runningSteps: readonly string[];
  /** Display name of the agent of the first running agent step; `null` when no agent step runs. */
  readonly agent: string | null;
  /** Succeeded steps, without Start, End, decisions and skipped steps. */
  readonly completedSteps: number;
  /** Every step of the run, counted like {@link completedSteps}. */
  readonly totalSteps: number;
  /** Set when a step or the run failed. */
  readonly failure: AgentPlanOverviewFailure | null;
  /** Start of the run. */
  readonly startedAt: string;
  /** End of the run, otherwise its start. */
  readonly at: string;
  /** What the plan page continues the run with; `null` when nothing waits for its starter. */
  readonly resumeKind: AgentPlanResumeKind | null;
  /** Changes exactly when something the structure view of the run shows changes. */
  readonly state: string;
}

/** A plan of the overview with its latest own run. */
export interface AgentPlanOverviewEntry {
  readonly planId: string;
  readonly name: string;
  readonly projectId: string;
  readonly projectName: string;
  /** `null` when the person has no own run of the plan they may read. */
  readonly run: AgentPlanOverviewRun | null;
}

/**
 * The latest own run of one plan of the overview.
 * @remarks
 * `gone` means the plan does not or no longer belong to the overview of the
 * person; `run: null` that it belongs there without an own run they may read.
 */
export type AgentPlanOverviewPlan =
  | { readonly kind: "gone" }
  | { readonly kind: "ok"; readonly run: AgentPlanActiveRun | null };

/** What a read of one plan adds to the run. */
export interface AgentPlanReadOptions {
  /** Adds the reservations of ended runs the person may release; only for the latest own run. */
  readonly withRelease?: boolean;
}

/** The outcome of the last check of one run. */
export interface AgentPlanCheckedRun {
  readonly runId: string;
  readonly revision: number;
  readonly checkedAt: number;
  /** `null` when the person may not read the run. */
  readonly run: AgentPlanOverviewRun | null;
}

/**
 * The checked runs of one reader of the overview, such as one connection.
 * @remarks
 * A run is checked again only once it was written or its last check is older
 * than {@link PLAN_OVERVIEW_CHECK_MILLISECONDS}. The rights to the plan
 * itself are never cached.
 */
export class AgentPlanOverviewCache {
  /** All state keys in this cache use the same set of visible fields. */
  public readonly detail?: PlanStepProjection;
  private readonly runs = new Map<string, AgentPlanCheckedRun>();
  private userId: string | null = null;

  /** Binds the cached summaries to the fields requested by the reader. */
  public constructor(detail?: PlanStepProjection) {
    this.detail = detail;
  }

  /**
   * Binds the cache to a person; a cache of somebody else starts empty.
   * @param userId - The person the overview is read for.
   */
  public bind(userId: string): void {
    if (this.userId !== userId) {
      this.runs.clear();
      this.userId = userId;
    }
  }

  /**
   * Returns the last check of the run of a plan.
   * @param planId - The plan.
   */
  public get(planId: string): AgentPlanCheckedRun | undefined {
    return this.runs.get(planId);
  }

  /**
   * Stores the check of the run of a plan.
   * @param planId - The plan.
   * @param checked - The outcome.
   */
  public set(planId: string, checked: AgentPlanCheckedRun): void {
    this.runs.set(planId, checked);
  }

  /**
   * Forgets every plan that left the overview.
   * @param planIds - The plans of the overview now.
   */
  public retain(planIds: ReadonlySet<string>): void {
    for (const planId of this.runs.keys()) {
      if (!planIds.has(planId)) {
        this.runs.delete(planId);
      }
    }
  }
}

/**
 * Summarizes a run for the overview.
 * @param run - The authorized view of the run.
 * @param stages - The steps of the revision it executes.
 * @param detail - Optional additional fields tracked by the state key.
 * @returns Running, succeeded and all steps, failure, time and state key.
 * @remarks
 * Only the steps of the stages count: Start, End, decisions, stacks and
 * steps on a branch a decision did not take never do, and a loop counts as
 * one step whatever its members and iterations did.
 */
export function summarizePlanRun(
  run: AgentPlanRun,
  stages: readonly (readonly AgentPlanActiveStep[])[],
  detail?: PlanStepProjection,
): AgentPlanOverviewRun {
  const results = new Map(run.steps.map((step) => [step.id, step]));
  // Steps on a branch a decision did not take never ran and do not count.
  const planned = stages.flat().flatMap((step) => {
    const result = results.get(step.id);

    return result === undefined || result.status === "skipped" ? [] : [result];
  });
  const failed = run.steps.find((step) => step.status === "failed");
  const hasFailed =
    failed !== undefined ||
    run.status === "failed" ||
    run.controlError !== undefined;
  const agentIds = new Set(
    stages
      .flat()
      .filter((step) => step.isAgent)
      .map((step) => step.id),
  );
  const running = planned.filter((step) => step.status === "running");

  return {
    id: run.id,
    status: run.status,
    runningSteps: running.map((step) => step.name),
    agent: running.find((step) => agentIds.has(step.id))?.name ?? null,
    completedSteps: planned.filter((step) => step.status === "succeeded")
      .length,
    totalSteps: planned.length,
    failure: hasFailed
      ? { code: failureReason(run), stepName: failed?.name ?? null }
      : null,
    startedAt: run.startedAt,
    at: run.endedAt ?? run.startedAt,
    resumeKind: planResumeKind(run),
    state: planRunStateKey(run, detail),
  };
}

/**
 * Lists the plans that concern a person, each with their latest own run.
 * @remarks
 * A plan belongs to the overview while the person may read it and either
 * edits it (an own plan or one of their team) or started a run of it. Only
 * the latest own run is read, through the same checks as opening it on the
 * plan page; runs of others are never read. The plan rights apply on every
 * read, so a deleted plan or a revoked right leaves at once; a revoked right
 * to what a run used applies with its next check, at most a minute later.
 */
export class AgentPlanOverviewService {
  private readonly dependencies: PlanDependencies;
  private readonly plans: Pick<AgentPlanService, "control" | "readableRun">;
  private readonly now: () => number;

  /**
   * Creates the service.
   * @param dependencies - Plan rights, run storage and the checks of a run.
   * @param plans - Reads the current control state of a plan and the runs of
   * a plan the person may read.
   * @param now - Clock in milliseconds; tests replace it.
   */
  public constructor(
    dependencies: PlanDependencies,
    plans: Pick<AgentPlanService, "control" | "readableRun">,
    now: () => number = Date.now,
  ) {
    this.dependencies = dependencies;
    this.plans = plans;
    this.now = now;
  }

  /**
   * Reads the overview of a person.
   * @param userId - The person; only their own runs are read.
   * @param cache - The checked runs of the reader, updated by the read.
   * @returns The plans in no particular order.
   * @throws When Pages cannot read the plans or a run; a refused run is no failure.
   */
  public async read(
    userId: string,
    cache: AgentPlanOverviewCache,
  ): Promise<readonly AgentPlanOverviewEntry[]> {
    const [summaries, latest] = await Promise.all([
      this.dependencies.access.summaries(userId),
      this.dependencies.runs.latestOwn(userId),
    ]);
    const latestByPlan = new Map(latest.map((entry) => [entry.planId, entry]));
    const members = summaries.filter(
      (summary) => summary.canEdit || latestByPlan.has(summary.id),
    );
    const current = this.now();

    cache.bind(userId);

    for (const entry of dueChecks(members, latestByPlan, cache, current)) {
      cache.set(
        entry.planId,
        await this.check(userId, entry, current, cache.detail),
      );
    }

    cache.retain(new Set(members.map((summary) => summary.id)));

    return members.flatMap((summary) =>
      toEntry(summary, latestByPlan.get(summary.id), cache),
    );
  }

  /**
   * Reads one run of one plan with its structure.
   * @param userId - The person.
   * @param planId - The plan.
   * @param runId - The run to read, whoever started it; absent, the latest own
   * run of the plan.
   * @param options - What the read adds to the latest own run.
   * @returns The run, active or ended, or why there is none. A run of somebody
   * else is read only and never resumable; it is `gone` unless the person may
   * read everything the run used.
   * @throws When Pages cannot read the plan or the run; a refused run is no failure.
   */
  public async readPlan(
    userId: string,
    planId: string,
    runId?: string,
    options: AgentPlanReadOptions = {},
  ): Promise<AgentPlanOverviewPlan> {
    if (runId !== undefined) {
      return this.readTeamRun(userId, planId, runId);
    }

    const [summaries, latestRuns] = await Promise.all([
      this.dependencies.access.summaries(userId),
      this.dependencies.runs.latestOwn(userId),
    ]);
    const summary = summaries.find((entry) => entry.id === planId);
    // Read before the view, so the view is never older than its revision.
    const latest = latestRuns.find((entry) => entry.planId === planId);

    if (summary === undefined || (latest === undefined && !summary.canEdit)) {
      return { kind: "gone" };
    }

    if (latest === undefined) {
      return { kind: "ok", run: null };
    }

    const run = await this.readOwnRun(userId, latest.id);

    if (run === null) {
      return summary.canEdit ? { kind: "ok", run: null } : { kind: "gone" };
    }

    const described = await describePlanRun(this.dependencies, run, (id) =>
      this.plans.control(userId, id),
    );

    return {
      kind: "ok",
      run: {
        ...described,
        revision: latest.revision,
        ...(await this.readerWait(userId, run)),
        ...(options.withRelease === true
          ? await this.readerRelease(userId, run)
          : {}),
      },
    };
  }

  /** A run of a plan the person may read, as the run view of the web shows it. */
  private async readTeamRun(
    userId: string,
    planId: string,
    runId: string,
  ): Promise<AgentPlanOverviewPlan> {
    const summaries = await this.dependencies.access.summaries(userId);

    if (!summaries.some((summary) => summary.id === planId)) {
      return { kind: "gone" };
    }

    let readable: ReadableRun;

    try {
      readable = await this.plans.readableRun(userId, runId);
    } catch (error: unknown) {
      if (isPlanHistoryReadFailure(error)) return { kind: "gone" };
      throw error;
    }

    const { run, hiddenSources } = readable;

    // A run without full content stays closed: nothing of it may leave in part.
    if (run.planId !== planId || hiddenSources.length > 0) {
      return { kind: "gone" };
    }

    const described = await describePlanRun(
      this.dependencies,
      run,
      run.userId === userId ? (id) => this.plans.control(userId, id) : null,
    );

    return {
      kind: "ok",
      run: { ...described, ...(await this.readerWait(userId, run)) },
    };
  }

  /**
   * What the run waits for as the reader may see it, with the rights of the plan page.
   * @remarks
   * The plan is read only for a run that waits.
   */
  private async readerWait(
    userId: string,
    run: AgentPlanRun,
  ): Promise<Pick<AgentPlanActiveRun, "wait">> {
    const wait = planRunWait(run);

    if (wait === undefined) {
      return {};
    }

    const plan = await this.dependencies.access.require(userId, run.planId);
    const visible = visiblePlanRunWait(
      wait,
      canIdentifyPlanRun(plan, run, userId),
    );

    return visible === undefined ? {} : { wait: visible };
  }

  /** The reservations the person may release for their own run, with the rights of the plan page. */
  private async readerRelease(
    userId: string,
    run: AgentPlanRun,
  ): Promise<Pick<AgentPlanActiveRun, "release">> {
    const release = await readPlanRunRelease(
      this.dependencies,
      this.plans,
      userId,
      run,
    );

    return release === undefined ? {} : { release };
  }

  /** The authorized view of a run; `null` when the person may not read it. */
  private async readOwnRun(
    userId: string,
    runId: string,
  ): Promise<AgentPlanRun | null> {
    try {
      return await readAuthorizedPlanRun(this.dependencies, userId, runId);
    } catch (error: unknown) {
      // A person who lost the right to what the run used no longer sees it.
      if (isPlanHistoryReadFailure(error)) return null;
      throw error;
    }
  }

  private async check(
    userId: string,
    entry: AgentPlanLatestRunEntry,
    checkedAt: number,
    detail?: PlanStepProjection,
  ): Promise<AgentPlanCheckedRun> {
    const checked = { runId: entry.id, revision: entry.revision, checkedAt };
    const run = await this.readOwnRun(userId, entry.id);

    if (run === null) {
      return { ...checked, run: null };
    }

    const { plan } = readPlanSnapshot(
      await this.dependencies.runs.snapshot(entry.id),
    );

    return {
      ...checked,
      run: summarizePlanRun(run, activeStages(plan), detail),
    };
  }
}

/**
 * The runs one read checks: every new or written run, and of the expired
 * checks the oldest {@link PLAN_OVERVIEW_MAXIMUM_EXPIRED_CHECKS}.
 */
function dueChecks(
  members: readonly AgentPlanSummary[],
  latestByPlan: ReadonlyMap<string, AgentPlanLatestRunEntry>,
  cache: AgentPlanOverviewCache,
  current: number,
): readonly AgentPlanLatestRunEntry[] {
  const changed: AgentPlanLatestRunEntry[] = [];
  const expired: { entry: AgentPlanLatestRunEntry; checkedAt: number }[] = [];

  for (const summary of members) {
    const entry = latestByPlan.get(summary.id);
    const checked = cache.get(summary.id);

    if (entry === undefined) continue;

    if (
      checked === undefined ||
      checked.runId !== entry.id ||
      checked.revision !== entry.revision
    ) {
      changed.push(entry);
    } else if (current - checked.checkedAt > PLAN_OVERVIEW_CHECK_MILLISECONDS) {
      expired.push({ entry, checkedAt: checked.checkedAt });
    }
  }

  expired.sort((first, second) => first.checkedAt - second.checkedAt);

  return [
    ...changed,
    ...expired
      .slice(0, PLAN_OVERVIEW_MAXIMUM_EXPIRED_CHECKS)
      .map(({ entry }) => entry),
  ];
}

/** The plan with its checked run; none when it belonged to the overview only through a refused run. */
function toEntry(
  summary: AgentPlanSummary,
  latest: AgentPlanLatestRunEntry | undefined,
  cache: AgentPlanOverviewCache,
): AgentPlanOverviewEntry[] {
  const run =
    latest === undefined ? null : (cache.get(summary.id)?.run ?? null);

  if (run === null && !summary.canEdit) {
    return [];
  }

  return [
    {
      planId: summary.id,
      name: summary.name,
      projectId: summary.projectId,
      projectName: summary.projectName,
      run,
    },
  ];
}
