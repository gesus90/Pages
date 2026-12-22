import { controlOwnedNamespace } from "@/backend/agents/cli/CliNamespaceControl";
import { SerialQueue } from "@/backend/concurrency/SerialQueue";
import { withBackgroundDatabaseWork } from "@/backend/database/executor/DatabaseWorkContext";
import { readAcpResourceOptions } from "@/backend/config/AcpResourceConfig";
import { logCaughtError } from "@/backend/logging/Logger";
import { isAcpSessionLimit, MAX_ACP_SESSIONS } from "@/definition/AcpResource";

import {
  prepareRestartLeases,
  releaseRestartLeases,
} from "./resources/AcpRestartLease";
import { forceReleaseAcpRun } from "./resources/AcpRunRelease";
import {
  controlAcpRun,
  schedulerSnapshot,
  isPausedWaiting,
} from "./resources/AcpSchedulerViews";
import { cleanupAcpLease } from "./resources/AcpLeaseRecovery";
import {
  recoverStartupLeases,
  removeResumeLeases,
} from "./resources/AcpStartupRecovery";
import { AcpWaitDiagnostics } from "./resources/AcpWaitDiagnostics";
import { AcpLeaseAdmission } from "./resources/AcpLeaseAdmission";
import { AcpLeaseChecks } from "./resources/AcpLeaseChecks";
import { endLeaseProcesses } from "./resources/AcpLeaseProcesses";
import { openScheduledSession } from "./resources/AcpScheduledOpen";
import {
  acpMemoryWaitReason,
  readAcpAvailableMemory,
  readScheduledAcpMemory,
} from "./resources/AcpMemory";
import {
  acquireAcpRequest,
  markAcpStorageFailed,
} from "./resources/AcpResourceAdmission";
import { wrapAcpSession } from "./resources/AcpScheduledSessionWrap";
import {
  registerAcpNamespace,
  reconcileAcpRunLeases,
} from "./resources/AcpLeaseOwnership";
import { AcpLeaseReconciler } from "./AcpLeaseReconciler";
import { AcpAdmissionPump } from "./resources/AcpAdmissionPump";
import {
  finishAcpLease,
  saveAcpActive,
  transitionAcpLease,
} from "./resources/AcpLeaseJournal";

import type { AcpLeaseJournalContext } from "./resources/AcpLeaseJournal";
import type { ScheduledAcpSession } from "./resources/ScheduledAcpSession";
import type { SchedulerDependencies } from "./resources/AcpSchedulerDependencies";
import type { AcpLeaseCleanup } from "./resources/AcpLeaseCleanup";
import type {
  AcpOpenRequest,
  WaitingRequest,
} from "./resources/AcpAdmissionRequest";
import type {
  PlanSession,
  PlanSessionObserver,
} from "@/backend/agents/AgentPlanExecution";
import type {
  AcpResourceDiagnostics,
  AcpResourceOptions,
  AcpResourceLimitSource,
  AcpResourceOwner,
  AcpResourceRecord,
  AcpResourceSnapshot,
  AcpResourceState,
  AcpNamespaceOwner,
  AcpWaitReason,
} from "@/definition/AcpResource";
import type { AcpResourceStore } from "./resources/AcpResourceStore";
import type { AcpAdmissionHost } from "./resources/AcpAdmissionPump";

/** Uncertain leases are checked again at most this often while they block admission. */
const LEASE_RECHECK_MS = 60_000;

/** Shared FIFO admission for ACP processes, independent of DAG scheduling and provider. */
export class AcpResourceScheduler {
  private readonly store: AcpResourceStore;
  private readonly admission: AcpLeaseAdmission;
  private optionsRevision = 0;
  private options: AcpResourceOptions;
  private limitSource: AcpResourceLimitSource;
  private readonly memory: () => Promise<number | null>;
  private readonly cleanup: NonNullable<SchedulerDependencies["cleanup"]>;
  private readonly settleUnits: SchedulerDependencies["settleUnits"];
  private readonly writes = new SerialQueue();
  private readonly active = new Map<string, AcpResourceRecord>();
  private readonly sessions = new Map<string, PlanSession>();
  private readonly waiting: WaitingRequest[] = [];
  private readonly waitDiagnostics = new AcpWaitDiagnostics();
  private waitObserver:
    ((waiting: AcpResourceSnapshot["waiting"]) => Promise<void>) | null = null;
  private readonly pausedRuns = new Set<string>();
  private readonly shutdownController = new AbortController();
  private readonly opening = new Set<Promise<PlanSession>>();
  private readonly checks: AcpLeaseChecks;
  private readonly reconciler: AcpLeaseReconciler;
  /** The administrator's check and confirmed cleanup of the leases this service owns. */
  public readonly leaseCleanup: AcpLeaseCleanup;
  private unverifiedLocal: Set<string> = new Set();
  private availableMemory: number | null = null;
  private problem: AcpResourceSnapshot["problem"] = null;
  private reconcileTimer: ReturnType<typeof setTimeout> | undefined;
  private reconcileTask: Promise<void> | null = null;
  private isReady = false;
  private isClosing = false;
  private readonly admissionPump: AcpAdmissionPump;
  private lastLeaseCheck = 0;
  private reclaimIdle: (() => boolean) | null = null;

  public constructor(dependencies: SchedulerDependencies) {
    this.store = dependencies.store;
    this.admission = new AcpLeaseAdmission(
      dependencies.store,
      dependencies.recoveryScope ?? "all",
      dependencies.readOptions,
    );
    this.options = readAcpResourceOptions(dependencies.options, {});
    this.limitSource =
      dependencies.limitSource ??
      (dependencies.options?.maxConcurrentAcpSessions === undefined
        ? "default"
        : "config");
    this.memory = dependencies.memory ?? readAcpAvailableMemory;
    this.cleanup = dependencies.cleanup ?? endLeaseProcesses;
    this.settleUnits = dependencies.settleUnits;
    this.checks = new AcpLeaseChecks({
      store: this.store,
      scope: this.admission.recoveryScope(),
      active: this.active,
      sessions: this.sessions,
      pausedRuns: this.pausedRuns,
      hasRunningUnit: dependencies.hasRunningUnit,
      unverifiedLocal: () => this.unverifiedLocal,
      persist: (task) => this.persist(task),
      wake: () => this.wake(),
      owns: (record) => this.admission.owns(record),
    });
    this.leaseCleanup = this.checks.cleanup;
    this.reconciler = new AcpLeaseReconciler({
      store: this.store,
      active: this.active,
      sessions: this.sessions,
      unverifiedLocal: () => this.unverifiedLocal,
      cleanup: this.cleanup,
      settleUnits: this.settleUnits,
      persist: (task) => this.persist(task),
      transition: (instanceId, state) => this.transition(instanceId, state),
      finish: (instanceId, isConfirmed) => this.finish(instanceId, isConfirmed),
    });
    this.admissionPump = new AcpAdmissionPump(this.admissionHost());
  }

  /**
   * Recovers durable leases before admission; never resumes or retries an interrupted job.
   * @param legacyOwners - Interrupted sessions from before the lease journal.
   * @param retained - Sessions whose cleanup an earlier startup step could not
   * confirm; their leases keep capacity until a later start confirms it.
   */
  public async recover(
    legacyOwners: readonly AcpResourceOwner[] = [],
    retained: ReadonlySet<string> = new Set(),
    preserved: ReadonlySet<string> = new Set(),
    unverified: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    if (this.isReady || this.isClosing)
      throw new Error("ACP scheduler already initialized");
    const previous = await this.admission.recoverable();
    this.unverifiedLocal = new Set(unverified);
    await recoverStartupLeases(
      previous,
      legacyOwners,
      { preserved, retained },
      {
        active: this.active,
        store: this.store,
        persist: (task) => this.persist(task),
        transition: (id, state) => this.transition(id, state),
        cleanup: (record, since) => this.cleanupLease(record, since),
        finish: (id, confirmed) => this.finish(id, confirmed),
      },
    );
    await this.checks.reconcile();
    this.isReady = true;
    this.wake();
    // The periodic check runs with the service, also without queue or open settings page.
    this.checks.start();
    this.scheduleReconcile(0);
  }

  /** Waits without a native process; the durable starting lease precedes the callback. */
  public open(
    owner: AcpResourceOwner,
    signal: AbortSignal,
    start: AcpOpenRequest["start"],
    observer?: PlanSessionObserver,
  ): Promise<PlanSession> {
    return this.openWithin({ owner, signal, start, observer });
  }

  /**
   * Opens a session like {@link open}; with a deadline the request leaves the
   * queue without a place when none became free in time.
   * @throws {AcpAdmissionTimeoutError} After the deadline.
   */
  public openWithin(request: AcpOpenRequest): Promise<PlanSession> {
    const pending = this.openSession(request);
    this.opening.add(pending);
    const settled = this.checks.opening(request.owner.instanceId);
    const settle = (): void => {
      this.opening.delete(pending);
      settled();
    };
    void pending.then(settle, settle);
    return pending;
  }

  /** Persists an owned namespace supervisor before its first ACP request. */
  public async registerNamespace(
    instanceId: string,
    namespace: AcpNamespaceOwner,
  ): Promise<void> {
    await this.persist(async () => {
      await registerAcpNamespace(
        this.store,
        this.active,
        instanceId,
        namespace,
      );
      const runId = this.active.get(instanceId)?.runId;
      if (runId && this.pausedRuns.has(runId))
        await controlOwnedNamespace(namespace, "pause");
    });
  }

  /** Suspends queued requests of a paused run; existing sessions continue to own capacity. */
  public async adoptSession(
    instanceId: string,
    session: PlanSession,
    observer: PlanSessionObserver,
  ): Promise<PlanSession> {
    if (
      !this.active.has(instanceId) ||
      this.unverifiedLocal.has(instanceId) ||
      session.isDurable !== true
    )
      throw new Error("ACP durable lease cannot be adopted");
    const wrapped = this.wrap(instanceId, session, observer);
    this.sessions.set(instanceId, wrapped);
    return wrapped;
  }

  /** Releases a recovered lease only after its trusted local owner proved native closeout. */
  public async completeAdopted(
    instanceId: string,
    closed: { readonly isConfirmed: boolean },
  ): Promise<void> {
    if (this.unverifiedLocal.has(instanceId))
      throw new Error("Unverified local lease");
    if (this.active.has(instanceId))
      await this.finish(instanceId, closed.isConfirmed);
  }

  /**
   * Installs what ends the longest idle chat session when a start waits at
   * the instance limit.
   * @param reclaim - Ends one idle session and returns whether it found one.
   */
  public setIdleReclaimer(reclaim: () => boolean): void {
    this.reclaimIdle = reclaim;
  }

  /** Installs the engine's serialized persistence of current admission reasons. */
  public setWaitObserver(
    observer: (waiting: AcpResourceSnapshot["waiting"]) => Promise<void>,
  ): void {
    this.waitObserver = observer;
  }

  /** Suspends queued requests of a paused run; existing sessions continue to own capacity. */
  public pauseRun(runId: string): void {
    this.pausedRuns.add(runId);
  }

  /** Makes suspended requests eligible again in their original FIFO position. */
  public resumeRun(runId: string): void {
    this.pausedRuns.delete(runId);
    this.wake();
  }

  /** Controls every native process of a run, including decision and swarm sessions. */
  public async controlRun(
    runId: string,
    action: "pause" | "resume" | "stop",
  ): Promise<void> {
    await controlAcpRun(this.active.values(), runId, action);
  }

  /** Refreshes RAM for monitoring even while capacity is full or the queue is empty. */
  public async inspect(): Promise<Omit<AcpResourceDiagnostics, "leftovers">> {
    await this.refreshOptions();
    this.availableMemory = await readScheduledAcpMemory(this.memory);
    return {
      ...this.snapshot(),
      ...(await this.admission.records((entry) => this.checks.describe(entry))),
    };
  }

  /** Changes admission immediately and wakes FIFO waiters without interrupting occupied leases. */
  public updateMaxConcurrentAcpSessions(limit: number): AcpResourceSnapshot {
    if (!isAcpSessionLimit(limit))
      throw new Error("Invalid ACP resource setting: maxConcurrentAcpSessions");
    if (this.limitSource === "environment")
      throw new Error("ACP concurrency is controlled by the environment");
    this.options = { ...this.options, maxConcurrentAcpSessions: limit };
    this.optionsRevision += 1;
    this.limitSource = "config";
    this.wake();
    return this.snapshot();
  }

  /** Whether this process still counts a reservation of the run, also an unconfirmed one. */
  public isReserved(instanceId: string): boolean {
    return this.active.has(instanceId);
  }

  /** The durable reservations of all service processes, as a separate engine adds them. */
  public reservations(): Promise<readonly AcpResourceRecord[]> {
    return this.store.list();
  }

  /** Returns secret-free global diagnostics; callers must require administrative access. */
  public snapshot(): AcpResourceSnapshot {
    return schedulerSnapshot({
      state: {
        options: this.options,
        limitSource: this.limitSource,
        availableMemory: this.availableMemory,
        problem: this.problem,
        check: this.checks.summary(),
      },
      active: this.active.values(),
      waiting: this.waiting,
      describe: (entry) => this.checks.describe(entry),
      reason: (request) => this.waitReason(request),
    });
  }

  /**
   * Checks uncertain leases again and releases each one whose processes are proven gone.
   * @param runId - Only the leases of this plan run; `undefined` checks every uncertain lease.
   * @returns How many leases stay uncertain.
   * @remarks
   * With a run, the cleanup of its leases is attempted again first, and a
   * lease is released only when it succeeded. A registered namespace
   * supervisor is then checked against its boot and start identity; legacy
   * leases without containment evidence remain uncertain.
   */
  public async reconcile(runId?: string): Promise<number> {
    if (runId !== undefined)
      await reconcileAcpRunLeases(runId, this.active, this.sessions, {
        cleanup: (record) => this.cleanupLease(record),
        finish: (id, confirmed) => this.finish(id, confirmed),
      });
    return this.checks.reconcile(runId);
  }

  /** Checks idle failed leases without signalling processes, including leases of plan runs. */
  public checkEndedLeases(): Promise<number> {
    return this.checks.reconcile();
  }

  /** Stops all durable leases of an explicitly restarting run before releasing any capacity. */
  public prepareRestart(runId: string): Promise<ReadonlySet<string>> {
    return prepareRestartLeases(runId, {
      store: this.store,
      sessions: this.sessions,
      waiting: this.waiting,
      pausedRuns: this.pausedRuns,
    });
  }

  /** Frees a previously checked restart's durable leases, then wakes waiting admissions. */
  public async releaseRestart(
    runId: string,
    proven: ReadonlySet<string>,
    retire: () => Promise<void>,
  ): Promise<void> {
    await releaseRestartLeases(runId, proven, retire, {
      store: this.store,
      active: this.active,
      sessions: this.sessions,
    });
    this.wake();
  }

  /** Frees only an explicitly superseded run's capacity after its process cleanup was attempted. */
  public async forceReleaseRun(runId: string): Promise<boolean> {
    return forceReleaseAcpRun(runId, {
      active: this.active,
      waiting: this.waiting,
      pausedRuns: this.pausedRuns,
      finish: (id, confirmed) => this.finish(id, confirmed),
    });
  }

  /** Releases only the reservations of an ended run whose executor explicitly resumes it. */
  public async releaseForResume(runId: string): Promise<void> {
    await this.persist(() =>
      removeResumeLeases(runId, this.store, this.active, this.sessions),
    );
    this.wake();
  }

  /** Cancels all waiters and drains sessions; uncertain leases survive server exit. */
  public async shutdown(): Promise<void> {
    this.isClosing = true;
    this.admissionPump.cancelTimer();
    clearTimeout(this.reconcileTimer);
    await this.reconcileTask;
    this.shutdownController.abort();
    await this.checks.stop();
    await Promise.allSettled([...this.opening]);
    await Promise.allSettled(
      [...this.sessions.values()]
        .filter((session) => !session.isDetached)
        .map((session) => session.close()),
    );
  }

  private scheduleReconcile(delay: number): void {
    if (this.isClosing) return;
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTask = this.reconcile()
        .then(() => undefined)
        .catch((error: unknown) => {
          logCaughtError("AcpResourceScheduler", error);
        })
        .finally(() => {
          this.reconcileTask = null;
          this.scheduleReconcile(5 * 60_000);
        });
    }, delay);
    this.reconcileTimer.unref();
  }

  private cleanupLease(
    record: AcpResourceRecord,
    since: string | null = record.since,
  ): Promise<{ readonly remaining: number }> {
    return cleanupAcpLease(record, since, {
      unverified: this.unverifiedLocal,
      cleanup: this.cleanup,
      settleUnits: this.settleUnits,
    });
  }

  private openSession(request: AcpOpenRequest): Promise<PlanSession> {
    return openScheduledSession(request, {
      shutdown: this.shutdownController.signal,
      isClosing: () => this.isClosing,
      acquire: (owner, signal, deadline) =>
        this.acquire(owner, signal, deadline),
      checks: this.checks,
      active: this.active,
      sessions: this.sessions,
      transition: (id, state) => this.transition(id, state),
      wrap: (id, native, observer) => this.wrap(id, native, observer),
      cleanup: (record, since) => this.cleanupLease(record, since),
      finish: (id, confirmed) => this.finish(id, confirmed),
    });
  }

  private acquire(
    owner: AcpResourceOwner,
    signal: AbortSignal,
    deadlineMs?: number,
  ): Promise<void> {
    return acquireAcpRequest(
      {
        isClosing: () => this.isClosing,
        active: this.active,
        waiting: this.waiting,
        wake: () => this.wake(),
      },
      owner,
      signal,
      deadlineMs,
    );
  }

  private wrap(
    instanceId: string,
    session: PlanSession,
    observer: PlanSessionObserver | undefined,
  ): ScheduledAcpSession {
    return wrapAcpSession(instanceId, session, observer, {
      active: this.active,
      transition: (id, state, stepId) => this.transition(id, state, stepId),
      finish: (id, isConfirmed) => this.finish(id, isConfirmed),
      cleanupLease: (record) => this.cleanupLease(record),
    });
  }

  /**
   * Stores a lease in the order of the scheduler, outside any request.
   * @remarks
   * Leases belong to all sessions, and a refused write blocks admission until
   * the next start, so a client that left must not be able to cause one.
   */
  private persist<Result>(task: () => Promise<Result>): Promise<Result> {
    return withBackgroundDatabaseWork("acp_resources", () =>
      this.writes.run(task),
    );
  }

  private wake(): void {
    this.admissionPump.wake();
  }

  private async refreshOptions(): Promise<void> {
    const revision = this.optionsRevision;
    const options = await this.admission.options(this.options);
    if (revision === this.optionsRevision) this.options = options;
  }

  /** The scheduler state that the admission pump reads and changes. */
  private admissionHost(): AcpAdmissionHost {
    return {
      active: this.active,
      waiting: this.waiting,
      isClosing: () => this.isClosing,
      isReady: () => this.isReady,
      canAdmit: () => this.canAdmit(),
      capacity: () => admissionCapacity(this.options),
      isPaused: (request) => isPausedWaiting(request, this.pausedRuns),
      refreshOptions: () => this.refreshOptions(),
      recheckBlockingLeases: () => this.recheckBlockingLeases(),
      reclaimIdleSession: () => {
        this.reclaimIdle?.();
      },
      probeMemory: async () => {
        this.availableMemory = await readScheduledAcpMemory(this.memory);
      },
      memoryBlocksAdmission: () =>
        acpMemoryWaitReason(this.options, this.availableMemory) !== null,
      reserve: (record) =>
        this.persist(() =>
          this.admission.reserve(record, admissionCapacity(this.options)),
        ),
      storageFailed: (record, error) => this.storageFailed(record, error),
      markStorageProblem: () => {
        this.problem = "storage";
      },
      publishWaiting: async () => {
        this.waitDiagnostics.report(this.waiting, (request) =>
          this.waitReason(request),
        );
        await this.waitObserver?.(this.snapshot().waiting);
      },
    };
  }

  private storageFailed(record: AcpResourceRecord, error: unknown): void {
    markAcpStorageFailed(this.active, record, error, () => {
      this.problem = "storage";
    });
  }

  private async saveActive(record: AcpResourceRecord): Promise<void> {
    await saveAcpActive(record, this.leaseJournal());
  }

  private async transition(
    instanceId: string,
    state: AcpResourceState,
    stepId?: string,
  ): Promise<void> {
    await transitionAcpLease(instanceId, state, stepId, this.leaseJournal());
  }

  private async finish(
    instanceId: string,
    isConfirmed: boolean,
  ): Promise<boolean> {
    return finishAcpLease(instanceId, isConfirmed, this.leaseJournal());
  }

  /** The durable lease bookkeeping this scheduler provides. */
  private leaseJournal(): AcpLeaseJournalContext {
    return {
      store: this.store,
      active: this.active,
      sessions: this.sessions,
      persist: (task) => this.persist(task),
      storageFailed: (record, error) => this.storageFailed(record, error),
      markStorageProblem: () => {
        this.problem = "storage";
      },
      wake: () => this.wake(),
    };
  }

  /** A waiting request blocked only by uncertain leases gets them checked again, bounded in time. */
  private async recheckBlockingLeases(): Promise<void> {
    if (
      !this.isReady ||
      this.isClosing ||
      this.waiting.length === 0 ||
      this.active.size < admissionCapacity(this.options) ||
      Date.now() - this.lastLeaseCheck < LEASE_RECHECK_MS ||
      ![...this.active.values()].some(
        (entry) => entry.state === "cleanup_failed",
      )
    )
      return;
    this.lastLeaseCheck = Date.now();
    await this.reconcile();
  }

  private canAdmit(): boolean {
    return (
      this.isReady &&
      !this.isClosing &&
      !this.problem &&
      this.active.size < admissionCapacity(this.options)
    );
  }

  private waitReason(request: WaitingRequest): AcpWaitReason {
    return acpWaitReason(this.options, {
      isPaused: isPausedWaiting(request, this.pausedRuns),
      isReady: this.isReady,
      problem: this.problem,
      activeCount: this.active.size,
      availableMemory: this.availableMemory,
    });
  }
}

interface AcpWaitState {
  readonly isPaused: boolean;
  readonly isReady: boolean;
  readonly problem: AcpResourceSnapshot["problem"];
  readonly activeCount: number;
  readonly availableMemory: number | null;
}

function admissionCapacity(options: AcpResourceOptions): number {
  return options.maxConcurrentAcpSessions === 0
    ? MAX_ACP_SESSIONS
    : options.maxConcurrentAcpSessions;
}

function acpWaitReason(
  options: AcpResourceOptions,
  state: AcpWaitState,
): AcpWaitReason {
  if (state.isPaused) return "paused";
  if (!state.isReady) return "recovery";
  if (state.problem) return "scheduler_error";
  if (state.activeCount >= admissionCapacity(options)) return "capacity";
  return acpMemoryWaitReason(options, state.availableMemory) ?? "capacity";
}
