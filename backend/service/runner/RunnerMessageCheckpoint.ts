import { planContentDigest } from "@/backend/agents/AgentPlanContentDigest";
import { applyRunnerMessage, reconciledRunnerReply } from "./RunnerProtocol";

import type {
  RunnerRecord,
  RunnerRepository,
} from "@/backend/database/repositories/runner/RunnerRepository";
import type {
  RunnerJob,
  RunnerMessage,
  RunnerReply,
  RunnerState,
} from "@/definition/RunnerProtocol";
import type { RunnerPlanEventService } from "./RunnerPlanEventService";

interface CheckpointInput {
  readonly closeManaged?: (job: RunnerJob) => Promise<void>;
  readonly connectionId: string;
  readonly repository: Pick<RunnerRepository, "checkpoint"> &
    Partial<Pick<RunnerRepository, "archivedJob">>;
  readonly record: RunnerRecord;
  readonly events: RunnerPlanEventService | undefined;
  readonly message: RunnerMessage;
}

interface CheckpointResult {
  readonly state: RunnerState;
  readonly reply: RunnerReply;
}

/** Commits control and lossless event custody before independently restoring the public archive. */
export async function checkpointRunnerMessage(
  input: CheckpointInput,
): Promise<CheckpointResult> {
  const { events, record, connectionId, repository } = input;
  const { message } = input;
  if (message.sessionId !== record.state.sessionId)
    throw new Error("Runner session mismatch");
  const retired = await checkpointOrphanedJobs(input);
  if (retired) return retired;
  const replay = await events?.replay(connectionId, record.state, message);
  if (replay)
    return {
      state: record.state,
      reply: replay,
    };
  const basis =
    message.type === "reconcile" && events
      ? await events.fenceStoppedRuns(record.state)
      : record.state;
  const accepted = await reconcileArchivedJobs(input, basis);
  const result = applyRunnerMessage(basis, accepted);
  await closeManagedMessage(input, result.state, message);
  if (result.state !== record.state) await events?.prepareHistory(message);
  if (result.state !== record.state)
    await repository.checkpoint(
      connectionId,
      result.state,
      (transaction) =>
        events?.apply(transaction, connectionId, {
          previous: record.state,
          state: result.state,
          message,
        }) ?? Promise.resolve(),
    );
  return {
    state: result.state,
    reply: result.reply,
  };
}

async function checkpointOrphanedJobs(
  input: CheckpointInput,
): Promise<CheckpointResult | null> {
  const { connectionId, events, message, record, repository } = input;
  if (!events) return null;
  let state = record.state;
  if (message.type === "heartbeat") {
    state = await events.retireOrphanedJobs(state);
    if (state === record.state) return null;
  } else if (
    message.type === "event" &&
    message.job.plan &&
    (await events.isOrphanedEvent(message))
  ) {
    const isRunMissing = await events.isRunMissing(message.job.plan.runId);
    state = discardOrphanedEvent(state, message, isRunMissing);
  } else {
    return null;
  }
  if (state !== record.state) await repository.checkpoint(connectionId, state);
  return { state, reply: reconciledRunnerReply(state) };
}

async function reconcileArchivedJobs(
  input: CheckpointInput,
  basis: RunnerState,
): Promise<RunnerMessage> {
  const message = input.message;
  if (message.type !== "reconcile") return message;
  if (
    new Set(message.jobs.map((job) => job.jobId)).size !== message.jobs.length
  )
    throw new Error("Duplicate runner job");
  const jobs = [];
  for (const job of message.jobs) {
    if (basis.jobs.some((entry) => entry.jobId === job.jobId)) {
      jobs.push(job);
      continue;
    }
    if (!(await isRetiredReconcileJob(input, job, basis.sessionId)))
      throw new Error("Unknown runner job");
  }
  return { ...message, jobs };
}

async function isRetiredReconcileJob(
  input: CheckpointInput,
  job: RunnerJob,
  sessionId: string,
): Promise<boolean> {
  if (job.sessionId !== sessionId) return false;
  const known =
    input.record.state.jobs.find((entry) => entry.jobId === job.jobId) ??
    (await input.repository.archivedJob?.(input.connectionId, job.jobId));
  if (known && planContentDigest(known.plan) !== planContentDigest(job.plan))
    return false;
  if (known?.status === job.status && known.sessionId === job.sessionId)
    return true;
  return Boolean(
    job.plan &&
    isTerminalJob(known ?? job) &&
    (await input.events?.isRunMissing(job.plan.runId)),
  );
}

function isTerminalJob(job: RunnerJob): boolean {
  return ["completed", "failed", "interrupted", "lost"].includes(job.status);
}

function discardOrphanedEvent(
  state: RunnerState,
  message: Extract<RunnerMessage, { type: "event" }>,
  isRunMissing: boolean,
): RunnerState {
  if (message.job.sessionId !== state.sessionId)
    throw new Error("Runner session mismatch");
  const previous = state.jobs.find((job) => job.jobId === message.job.jobId);
  if (
    previous &&
    planContentDigest(previous.plan) !== planContentDigest(message.job.plan)
  )
    throw new Error("Runner context changed");
  if (message.sequence < state.sequence) return state;
  const digest = planContentDigest(message);
  if (message.sequence === state.sequence) {
    if (
      message.eventId !== state.lastEventId ||
      digest !== state.lastEventDigest
    )
      throw new Error("Runner event requires reconciliation");
    return state;
  }
  if (message.sequence !== state.sequence + 1)
    throw new Error("Runner event out of sequence");
  // An orphaned worker still counts as active until the usual worker protocol ends it.
  const updated =
    previous && !isTerminalJob(previous)
      ? applyRunnerMessage(state, message).state
      : state;
  const jobs = updated.jobs.flatMap((job) => {
    if (job.jobId !== message.job.jobId || !isTerminalJob(job)) return [job];
    if (isRunMissing) return [];
    // Missing history ownership does not settle a worker's outstanding closeout.
    return [{ ...job, historyCursor: job.historyLength ?? job.historyCursor }];
  });
  return {
    ...updated,
    sequence: message.sequence,
    lastEventId: message.eventId,
    lastEventDigest: digest,
    jobs,
  };
}

async function closeManagedMessage(
  input: CheckpointInput,
  state: RunnerState,
  message: RunnerMessage,
): Promise<void> {
  let jobId: string | undefined;
  if (message.type === "event" && message.result?.closeout === "confirmed")
    jobId = message.job.jobId;
  if (
    message.type === "stop-result" &&
    message.cancellation.closeout === "confirmed"
  )
    jobId = message.jobId;
  const job = state.jobs.find((entry) => entry.jobId === jobId);
  if (job?.plan?.managed) await input.closeManaged?.(job);
}
