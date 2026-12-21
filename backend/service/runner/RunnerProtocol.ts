import { planContentDigest } from "@/backend/agents/AgentPlanContentDigest";

import { applyExecutionState } from "./RunnerExecutionState";
import { mergeRunnerCatalog } from "./RunnerCatalog";

import type {
  RunnerJob,
  RunnerMessage,
  RunnerReply,
  RunnerState,
} from "@/definition/RunnerProtocol";

const TRANSITIONS: Readonly<
  Record<RunnerJob["status"], readonly RunnerJob["status"][]>
> = {
  queued: ["queued", "accepted", "failed", "interrupted", "lost"],
  accepted: ["running", "failed", "interrupted", "lost"],
  running: ["running", "completed", "failed", "interrupted", "lost"],
  completed: [],
  failed: [],
  interrupted: [],
  lost: [],
};

/** Applies a sequenced event or reconciles a reconnect without replaying work. */
export function applyRunnerMessage(
  state: RunnerState,
  message: RunnerMessage,
): {
  readonly state: RunnerState;
  readonly reply: RunnerReply;
} {
  if (message.sessionId !== state.sessionId)
    throw new Error("Runner session mismatch");
  if (message.type === "execution-state")
    return applyExecutionState(state, message);
  if (message.type === "stop-result") return applyStopResult(state, message);
  if (message.type === "catalog")
    return {
      state: { ...state, catalog: mergeRunnerCatalog(state.catalog, message) },
      reply: {
        version: 1,
        type: "catalog-ack",
        sessionId: state.sessionId,
        generation: message.catalog.generation,
      },
    };
  if (message.type === "heartbeat")
    return {
      state,
      reply: { version: 1, type: "heartbeat", sessionId: state.sessionId },
    };
  if (message.type === "reconcile") {
    return reconcileRunner(state, message);
  }
  if (
    message.sequence === state.sequence &&
    message.eventId === state.lastEventId
  ) {
    if (state.lastEventDigest !== planContentDigest(message))
      throw new Error("Runner event requires reconciliation");
    return {
      state,
      reply: {
        version: 1,
        type: "ack",
        eventId: message.eventId,
        sequence: state.sequence,
      },
    };
  }
  if (
    message.sequence !== state.sequence + 1 ||
    message.job.sessionId !== state.sessionId
  )
    throw new Error("Runner event out of sequence");
  const stale = staleTerminalJob(state, message);
  if (stale) return applyStaleEvent(state, message, stale);
  requireTransition(state, message);
  return {
    state: mergeEventIntoState(state, message),
    reply: {
      version: 1,
      type: "ack",
      eventId: message.eventId,
      sequence: message.sequence,
    },
  };
}

function mergeEventIntoState(
  state: RunnerState,
  message: Extract<RunnerMessage, { type: "event" }>,
): RunnerState {
  return {
    ...state,
    lastContactAt: new Date().toISOString(),
    sequence: message.sequence,
    lastEventId: message.eventId,
    lastEventDigest: planContentDigest(message),
    jobs: state.jobs.map((job) =>
      job.jobId === message.job.jobId ? mergeEventJob(job, message) : job,
    ),
  };
}

function mergeEventJob(
  job: RunnerJob,
  message: Extract<RunnerMessage, { type: "event" }>,
): RunnerJob {
  return {
    ...message.job,
    outcome:
      job.outcome ??
      (job.plan?.managed &&
      ["completed", "failed", "interrupted", "lost"].includes(
        message.job.status,
      )
        ? message.result
        : undefined),
    ...(job.isPaused === undefined ? {} : { isPaused: job.isPaused }),
    executionPauseRequestedAt: job.executionPauseRequestedAt,
    executionControl: job.executionControl,
    canFreezeExecution: message.job.launch?.isolation
      ? message.job.launch.isolation === "cgroup_v2"
      : job.canFreezeExecution,
    ...(job.pauseRequestedAt ? { pauseRequestedAt: job.pauseRequestedAt } : {}),
    ...(job.cancellation
      ? { cancellation: mergedCancellation(job.cancellation, message.job) }
      : {}),
    ...(message.delta ? { execution: job.execution } : {}),
  };
}

function mergedCancellation(
  current: NonNullable<RunnerJob["cancellation"]>,
  incoming: RunnerJob,
): NonNullable<RunnerJob["cancellation"]> {
  return {
    ...current,
    ...(incoming.cancellation?.requestedAt === current.requestedAt &&
    !current.completedAt
      ? incoming.cancellation
      : {}),
  };
}

/** Late execution facts cannot move a terminal job backwards or replace its result. */
export function isStaleTerminalRunnerEvent(
  state: RunnerState,
  message: RunnerMessage,
): boolean {
  return staleTerminalJob(state, message) !== undefined;
}

function staleTerminalJob(
  state: RunnerState,
  message: RunnerMessage,
): RunnerJob | undefined {
  if (message.type !== "event") return undefined;
  const previous = state.jobs.find((job) => job.jobId === message.job.jobId);
  return previous &&
    ["completed", "failed", "interrupted", "lost"].includes(previous.status) &&
    !isTerminalHistory(previous, message)
    ? previous
    : undefined;
}

/** Reconciles the peer to immutable server facts after acknowledging custody of a late event. */
export function reconciledRunnerReply(state: RunnerState): RunnerReply {
  return {
    version: 1,
    type: "reconcile",
    state: runnerWireState(state),
    outputJournalVersion: 2,
    communicationVersion: 1,
    planControlVersion: 1,
  };
}

function applyStopResult(
  state: RunnerState,
  message: Extract<RunnerMessage, { type: "stop-result" }>,
): { readonly state: RunnerState; readonly reply: RunnerReply } {
  const job = state.jobs.find((entry) => entry.jobId === message.jobId);
  if (
    !job?.cancellation ||
    job.plan?.attemptId !== message.attemptId ||
    job.cancellation.requestedAt !== message.cancellation.requestedAt ||
    !message.cancellation.completedAt ||
    !message.cancellation.receivedAt ||
    !message.cancellation.closeout
  )
    throw new Error("Runner stop evidence binding mismatch");
  return {
    state: {
      ...state,
      jobs: state.jobs.map((entry) =>
        entry.jobId === job.jobId
          ? {
              ...entry,
              cancellation:
                job.cancellation?.closeout === "confirmed"
                  ? job.cancellation
                  : { ...job.cancellation, ...message.cancellation },
            }
          : entry,
      ),
    },
    reply: { version: 1, type: "heartbeat", sessionId: state.sessionId },
  };
}

function reconcileRunner(
  state: RunnerState,
  message: Extract<RunnerMessage, { type: "reconcile" }>,
): { readonly state: RunnerState; readonly reply: RunnerReply } {
  requireAccountCapabilities(state, message);
  requireOutstandingCapabilities(state, message);
  if (message.sequence > state.sequence)
    throw new Error("Runner journal ahead of Pages");
  const reported = new Map(message.jobs.map((job) => [job.jobId, job]));
  if (reported.size !== message.jobs.length)
    throw new Error("Duplicate runner job");
  for (const job of message.jobs)
    if (
      job.sessionId !== state.sessionId ||
      !state.jobs.some(
        (stored) =>
          stored.jobId === job.jobId &&
          planContentDigest(stored.plan ?? null) ===
            planContentDigest(job.plan ?? null),
      )
    )
      throw new Error("Unknown runner job");
  const jobs = state.jobs.map((job): RunnerJob => {
    if (
      (job.status === "running" || job.status === "accepted") &&
      !reported.has(job.jobId)
    )
      return { ...job, status: "lost" };
    return job;
  });
  const reconciled = {
    ...state,
    jobs,
    catalog: mergeRunnerCatalog(state.catalog, message),
    executionLeaseVersion: message.executionLeaseVersion,
    communicationVersion: message.communicationVersion,
    planControlVersion: message.planControlVersion,
    runnerVersion: message.runnerVersion,
    managedExecutionVersion: message.managedExecutionVersion,
    isolationVersion: message.isolationVersion,
    executionControlVersion: message.executionControlVersion,
    cgroupVersion: message.cgroupVersion,
    agentAccountsVersion: message.agentAccountsVersion,
    browserVersion: message.browserVersion,
    progressVersion: message.progressVersion,
    lastContactAt: new Date().toISOString(),
  };
  return {
    state: reconciled,
    reply: {
      version: 1,
      type: "reconcile",
      state: runnerWireState(reconciled),
      outputJournalVersion: 2,
      communicationVersion: 1,
      planControlVersion: 1,
    },
  };
}

function isActiveJob(job: RunnerJob): boolean {
  return ["queued", "accepted", "running"].includes(job.status);
}

function needsNewerCapability(
  job: RunnerJob,
  message: Extract<RunnerMessage, { type: "reconcile" }>,
): boolean {
  if (job.execution?.agentAccount && message.agentAccountsVersion !== 1)
    return true;
  if (job.execution?.browser && message.browserVersion !== 1) return true;
  if (job.execution?.progressVersion && message.progressVersion !== 1)
    return true;
  return false;
}

function requireAccountCapabilities(
  state: RunnerState,
  message: Extract<RunnerMessage, { type: "reconcile" }>,
): void {
  for (const job of state.jobs) {
    if (!isActiveJob(job)) continue;
    if (needsNewerCapability(job, message))
      throw new Error(
        "Runner update required for outstanding account, browser or progress jobs",
      );
  }
}

function needsExactResult(job: RunnerJob): boolean {
  return (
    job.execution?.program.kind === "cli" &&
    job.execution.resultPayloadVersion === 1
  );
}

function requireOutstandingCapabilities(
  state: RunnerState,
  message: Extract<RunnerMessage, { type: "reconcile" }>,
): void {
  if (
    message.resultPayloadVersion !== 1 &&
    state.jobs.some((job) => isActiveJob(job) && needsExactResult(job))
  )
    throw new Error(
      "Runner 1.13.0 is required for outstanding exact-result jobs",
    );
  if (
    message.continuationVersion !== 1 &&
    state.jobs.some(
      (job) => isActiveJob(job) && job.execution?.continuation !== undefined,
    )
  )
    throw new Error(
      "Runner 1.16.0 is required for outstanding continuation jobs",
    );
  if (
    message.outputJournalVersion !== 2 &&
    state.jobs.some(requiresChunkExecutor)
  )
    throw new Error("Runner update required for outstanding chunk journals");
  if (
    message.managedExecutionVersion !== 1 &&
    state.jobs.some((job) => isActiveJob(job) && job.plan?.managed === true)
  )
    throw new Error("Runner update required for outstanding managed execution");
}

function requiresChunkExecutor(job: RunnerJob): boolean {
  return (
    job.outputJournalVersion === 2 &&
    (["queued", "accepted", "running"].includes(job.status) ||
      (job.historyCursor ?? 0) < (job.historyLength ?? 0))
  );
}

function requireTransition(
  state: RunnerState,
  message: Extract<RunnerMessage, { type: "event" }>,
): void {
  const previous = state.jobs.find((job) => job.jobId === message.job.jobId);
  if (
    !previous ||
    (!TRANSITIONS[previous.status].includes(message.job.status) &&
      !isTerminalHistory(previous, message))
  )
    throw new Error("Invalid runner job transition");
  requireHistory(previous, message);
  requireCommand(previous, message);
  if (
    planContentDigest(previous.plan ?? null) !==
    planContentDigest(message.job.plan ?? null)
  )
    throw new Error("Runner context changed");
  if (
    previous.launch &&
    planContentDigest(previous.launch) !== planContentDigest(message.job.launch)
  )
    throw new Error("Runner launch changed");
  requireLaunch(previous, message);
}

function requireLaunch(
  previous: RunnerJob,
  message: Extract<RunnerMessage, { type: "event" }>,
): void {
  if (
    !previous.execution ||
    message.job.status === "lost" ||
    message.job.launch ||
    isUnlaunchedQueueReport(previous, message)
  )
    return;
  throw new Error("Runner launch confirmation required");
}

/** Without a worker, a queued job may only keep waiting, end by its stop or be refused with a named reason. */
function isUnlaunchedQueueReport(
  previous: RunnerJob,
  message: Extract<RunnerMessage, { type: "event" }>,
): boolean {
  if (previous.status !== "queued") return false;
  const status = message.job.status;
  return (
    status === "queued" ||
    (status === "interrupted" &&
      (previous.cancellation !== undefined ||
        hasLocalRevocation(message) ||
        (previous.pauseRequestedAt !== undefined &&
          message.result?.failureCode === "plan_paused_before_launch" &&
          message.result.closeout === "confirmed"))) ||
    (status === "failed" && message.result?.failureCode !== undefined)
  );
}

function hasLocalRevocation(
  message: Extract<RunnerMessage, { type: "event" }>,
): boolean {
  return Boolean(
    message.job.cancellation?.receivedAt &&
    message.result?.reason === "cancelled" &&
    ["confirmed", "failed"].includes(message.result.closeout),
  );
}

function requireCommand(
  previous: RunnerJob,
  message: Extract<RunnerMessage, { type: "event" }>,
): void {
  if (message.delta) {
    if (message.job.execution !== undefined)
      throw new Error("Runner delta must reuse the stored command");
    return;
  }
  if (
    planContentDigest(previous.execution ?? null) !==
    planContentDigest(message.job.execution ?? null)
  )
    throw new Error("Runner command changed");
}

function requireHistory(
  previous: RunnerJob,
  message: Extract<RunnerMessage, { type: "event" }>,
): void {
  if (
    previous.liveHistoryVersion !== message.job.liveHistoryVersion ||
    previous.outputJournalVersion !== message.job.outputJournalVersion
  )
    throw new Error("Runner history capability changed");
  let cursor = previous.historyCursor ?? 0;
  const history = message.history ?? [];
  requireFinalHistoryLength(previous, message.job);
  if (history.length && previous.liveHistoryVersion !== 1)
    throw new Error("Runner history not enabled");
  if (Buffer.byteLength(JSON.stringify(history)) > 32_768)
    throw new Error("Runner history packet too large");
  for (const event of history) {
    if (event.sequence !== cursor + 1)
      throw new Error("Runner history out of sequence");
    cursor = event.sequence;
  }
  if ((message.job.historyCursor ?? 0) !== cursor)
    throw new Error("Runner history cursor mismatch");
}

function requireFinalHistoryLength(previous: RunnerJob, next: RunnerJob): void {
  if (
    previous.historyLength !== undefined &&
    previous.historyLength !== next.historyLength &&
    next.historyFailure !== "journal_unreadable"
  )
    throw new Error("Runner final history count changed");
  if (
    next.historyLength !== undefined &&
    !["completed", "failed", "interrupted", "lost"].includes(next.status)
  )
    throw new Error("Runner final history count requires a terminal job");
  const maximum =
    previous.outputJournalVersion === 2 ? Number.MAX_SAFE_INTEGER : 2_000;
  if (
    (next.historyLength ?? 0) > maximum ||
    (next.historyCursor ?? 0) > (next.historyLength ?? maximum)
  )
    throw new Error("Runner history exceeds its final count");
}

/** Only missing diagnostics may advance a terminal job; its result and plan remain immutable. */
export function isTerminalHistory(
  previous: RunnerJob,
  message: Extract<RunnerMessage, { type: "event" }>,
): boolean {
  return (
    previous.status === message.job.status &&
    ["completed", "failed", "interrupted", "lost"].includes(previous.status) &&
    previous.liveHistoryVersion === 1 &&
    previous.historyLength !== undefined &&
    message.delta === true &&
    message.result === undefined &&
    (message.history?.length ?? 0) > 0
  );
}

function applyStaleEvent(
  state: RunnerState,
  message: Extract<RunnerMessage, { type: "event" }>,
  previous: RunnerJob,
): { readonly state: RunnerState; readonly reply: RunnerReply } {
  requireCommand(previous, message);
  if (planContentDigest(previous.plan) !== planContentDigest(message.job.plan))
    throw new Error("Runner context changed");
  const settled = {
    ...state,
    sequence: message.sequence,
    lastEventId: message.eventId,
    lastEventDigest: planContentDigest(message),
  };
  return { state: settled, reply: reconciledRunnerReply(settled) };
}

/** Keeps private terminal payloads out of the bounded reconciliation channel. */
export function runnerWireState(state: RunnerState): RunnerState {
  return {
    ...state,
    jobs: state.jobs.map((job) => {
      const publicJob = { ...job };
      // Reconnecting runners still need the closeout fact to reach an update boundary.
      if (job.outcome)
        publicJob.outcome = { output: null, closeout: job.outcome.closeout };
      delete publicJob.nativePlan;
      if (
        job.plan?.managed &&
        ["completed", "failed", "interrupted", "lost"].includes(job.status)
      )
        delete publicJob.execution;
      return publicJob;
    }),
  };
}
