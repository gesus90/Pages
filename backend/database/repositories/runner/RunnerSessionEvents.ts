import { requireAgentFiles } from "@/backend/storage/AgentPayloadFileStore";
import { sanitizePlanOutput } from "@/backend/service/agents/AgentPlanOutput";

import { persistRunnerStructuredProgress } from "./RunnerStructuredProgress";
import { persistRunnerSessionUsage } from "./RunnerSessionUsage";
import {
  appendSessionHistoryChunks,
  prepareSessionHistoryChunks,
} from "../agent/AgentSessionHistoryChunks";

import type { AgentSessionEvent } from "@/definition/AgentSessionJournal";
import type { PreparedSessionChunk } from "../agent/AgentSessionHistoryChunks";
import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentSessionState } from "@/definition/AgentSessionEvents";
import type { RunnerPlanBinding } from "@/definition/RunnerProtocol";
import type { RunnerLiveEvent } from "@/definition/RunnerLiveHistory";

/** Only server-prepared, synchronized files can enter a runner receipt transaction. */
export interface PreparedRunnerSessionEvents {
  readonly events: readonly AgentSessionEvent[];
  readonly bodies: readonly string[];
  readonly chunks: readonly PreparedSessionChunk[];
}

interface RunnerSessionAppend {
  readonly binding: RunnerPlanBinding;
  readonly jobId: string;
  readonly launchId?: string;
  readonly events: readonly RunnerLiveEvent[];
  readonly prepared?: PreparedRunnerSessionEvents;
  readonly hasTerminalUsage?: boolean;
}

function recordingEvents(input: RunnerSessionAppend): RunnerSessionAppend {
  if (!input.binding.managed || !input.binding.recordingAttemptId) return input;
  return {
    ...input,
    binding: { ...input.binding, attemptId: input.binding.recordingAttemptId },
    events: input.events.map((event) => ({
      ...event,
      sequence: event.sequence + (input.binding.historyBase ?? 0),
    })),
  };
}

/** Prepares sanitized remote event bodies and full immutable chunks before opening the importer transaction. */
export async function prepareRunnerSessionEvents(
  access: DatabaseTransaction,
  input: RunnerSessionAppend,
): Promise<PreparedRunnerSessionEvents> {
  input = recordingEvents(input);
  const events = input.events.map((event) => ({
    ...event,
    id: `${input.binding.attemptId}:${event.sequence}`,
    attemptId: input.binding.attemptId,
    stepId: input.binding.stepId,
    turn: input.binding.turn ?? 1,
    text: sanitizePlanOutput(event.text),
  }));
  const bodies: string[] = [];
  for (const event of events)
    bodies.push(
      await requireAgentFiles(access).write(
        input.binding.planId,
        event.text.slice(0, 4_000).replaceAll("\u0000", ""),
      ),
    );
  return {
    events,
    bodies,
    chunks: input.launchId
      ? await prepareSessionHistoryChunks(access, input.binding.planId, events)
      : [],
  };
}

/** A queued pause ends its never-spawned attempt while retaining the plan's pause boundary. */
export function runnerSessionState(
  step: AgentPlanStepResult,
): AgentSessionState {
  if (step.status === "succeeded") return "ended";
  if (
    step.status === "running" ||
    step.status === "failed" ||
    step.status === "cancelled"
  )
    return step.status;
  if (
    step.status === "paused" &&
    step.cancellation === "not_started" &&
    step.remote?.status === "interrupted" &&
    step.remote.closeout === "confirmed"
  )
    return "cancelled";
  throw new Error("Runner session requires an attested attempt state");
}

/** Writes remote history in the same transaction as its receipt and the immutable plan progress. */
export async function persistRunnerSessionEvents(
  transaction: DatabaseTransaction,
  run: AgentPlanRun,
  input: {
    readonly stepId: string;
    readonly events: readonly RunnerLiveEvent[];
    readonly prepared?: PreparedRunnerSessionEvents;
  },
): Promise<void> {
  const step = run.steps.find((entry) => entry.id === input.stepId);
  const record = step?.session;
  if (!record?.attemptId || step?.remote?.liveHistoryVersion !== 1) return;
  const state = runnerSessionState(step);
  const next = (input.events.at(-1)?.sequence ?? 0) + 1;
  await transaction.execute(
    `
    INSERT INTO agent_session_attempts (
        attempt_id,
        plan_id,
        run_id,
        step_id,
        user_id,
        provider,
        requested_model,
        instance_id,
        state,
        next_sequence,
        updated_at
    ) VALUES (
        $attempt_id, $plan_id, $run_id, $step_id, $user_id,
        $provider, $requested_model, $instance_id, $state, $next_sequence, $updated_at
    )
    ON CONFLICT (attempt_id) DO UPDATE SET
        state = excluded.state,
        requested_model = COALESCE(agent_session_attempts.requested_model, excluded.requested_model),
        next_sequence = GREATEST(agent_session_attempts.next_sequence, excluded.next_sequence),
        updated_at = excluded.updated_at;
  `,
    {
      attempt_id: record.attemptId,
      plan_id: run.planId,
      run_id: run.id,
      step_id: step.id,
      user_id: run.userId,
      provider: record.runner,
      requested_model: record.requested.model,
      instance_id: record.instanceId,
      state,
      next_sequence: next,
      updated_at: new Date().toISOString(),
    },
  );
  await persistRunnerSessionUsage(transaction, step);
  await appendRunnerSessionEvents(transaction, {
    binding: {
      planId: run.planId,
      runId: run.id,
      stepId: step.id,
      attemptId: record.attemptId,
      planRevision: run.planRevision,
    },
    jobId: record.instanceId,
    hasTerminalUsage: Object.values(step.remote.terminal?.usage ?? {}).some(
      (reading) => typeof reading === "number",
    ),
    ...(step.remote.outputJournalVersion === 2
      ? { launchId: step.remote.launchId }
      : {}),
    events: input.events,
    prepared: input.prepared,
  });
}

function requirePreparedRunnerEvents(input: RunnerSessionAppend): void {
  if (
    input.events.length &&
    (!input.prepared || input.prepared.bodies.length !== input.events.length)
  )
    throw new Error(
      "Runner events must be synchronized before their transaction.",
    );
}

/** Appends diagnostics to the already bound attempt without changing its terminal result or checkpoint. */
export async function appendRunnerSessionEvents(
  transaction: DatabaseTransaction,
  input: RunnerSessionAppend,
): Promise<void> {
  input = recordingEvents(input);
  const [attempt] = await transaction.query(
    `
    SELECT attempt_id
    FROM agent_session_attempts
    WHERE attempt_id = $attempt_id
        AND plan_id = $plan_id
        AND run_id = $run_id
        AND step_id = $step_id
        AND instance_id = $instance_id;
  `,
    {
      attempt_id: input.binding.attemptId,
      plan_id: input.binding.planId,
      run_id: input.binding.runId,
      step_id: input.binding.stepId,
      instance_id: input.binding.recordingInstanceId ?? input.jobId,
    },
  );
  if (!attempt) throw new Error("Runner session binding mismatch");
  requirePreparedRunnerEvents(input);
  await insertSessionEvents(transaction, input);
  await persistStructuredProgress(transaction, input);
  if (input.launchId)
    await appendSessionHistoryChunks(
      transaction,
      {
        attemptId: input.binding.attemptId,
        launchId: input.launchId,
        firstLaunchSequence:
          input.binding.managed && input.binding.recordingAttemptId
            ? (input.binding.historyBase ?? 0) + 1
            : undefined,
      },
      input.prepared?.events ?? [],
      input.prepared?.chunks ?? [],
    );
  const next = (input.events.at(-1)?.sequence ?? 0) + 1;
  await transaction.execute(
    `
    UPDATE agent_session_attempts
    SET next_sequence = GREATEST(next_sequence, $next_sequence)
    WHERE attempt_id = $attempt_id;
  `,
    { attempt_id: input.binding.attemptId, next_sequence: next },
  );
  if (next > 2_001)
    await transaction.execute(
      `
      DELETE FROM agent_session_events
      WHERE attempt_id = $attempt_id
          AND sequence < $first_kept;
    `,
      { attempt_id: input.binding.attemptId, first_kept: next - 2_000 },
    );
}

async function insertSessionEvents(
  transaction: DatabaseTransaction,
  input: RunnerSessionAppend,
): Promise<void> {
  for (const [index, event] of input.events.entries()) {
    const text = sanitizePlanOutput(event.text);
    const bodyFile = input.prepared?.bodies[index];
    if (!bodyFile) throw new Error("Prepared runner event body missing.");
    await transaction.execute(
      `
      INSERT INTO agent_session_events (
          attempt_id,
          sequence,
          turn,
          kind,
          body,
          body_file,
          is_truncated,
          created_at
      ) VALUES ($attempt_id, $sequence, $turn, $kind, $body, $body_file, $is_truncated, $created_at);
    `,
      {
        attempt_id: input.binding.attemptId,
        sequence: event.sequence,
        turn: input.binding.turn ?? 1,
        kind: event.kind,
        body: "",
        body_file: bodyFile,
        is_truncated: event.isTruncated || text.length > 4_000,
        created_at: event.createdAt,
      },
    );
  }
}

async function persistStructuredProgress(
  transaction: DatabaseTransaction,
  input: RunnerSessionAppend,
): Promise<void> {
  for (const event of input.events)
    await persistRunnerStructuredProgress(transaction, {
      attemptId: input.binding.attemptId,
      turn: input.binding.turn ?? 1,
      event,
      hasTerminalUsage: input.hasTerminalUsage === true,
    });
}
