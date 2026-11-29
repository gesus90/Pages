import { describe, expect, it } from "vitest";

import { applyExecutionState } from "./RunnerExecutionState";

import type {
  RunnerJob,
  RunnerMessage,
  RunnerState,
} from "@/definition/RunnerProtocol";

const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const JOB_ID = "11111111-1111-4111-8111-111111111111";
const ATTEMPT_ID = "33333333-3333-4333-8333-333333333333";
const REQUESTED_AT = "2026-01-01T00:00:00.000Z";

function job(overrides: Partial<RunnerJob> = {}): RunnerJob {
  return {
    jobId: JOB_ID,
    sessionId: SESSION_ID,
    status: "running",
    plan: {
      planId: SESSION_ID,
      runId: SESSION_ID,
      stepId: "start",
      attemptId: ATTEMPT_ID,
      planRevision: 1,
    },
    isPaused: true,
    executionPauseRequestedAt: REQUESTED_AT,
    ...overrides,
  };
}

function state(entry: RunnerJob, hasControl = true): RunnerState {
  return {
    version: 1,
    sessionId: SESSION_ID,
    sequence: 0,
    lastEventId: null,
    ...(hasControl ? { executionControlVersion: 1 as const } : {}),
    jobs: [entry, job({ jobId: ATTEMPT_ID })],
  };
}

function message(
  overrides: {
    attemptId?: string;
    isPaused?: boolean;
    requestedAt?: string;
  } = {},
): Extract<RunnerMessage, { type: "execution-state" }> {
  return {
    version: 1,
    type: "execution-state",
    sessionId: SESSION_ID,
    jobId: JOB_ID,
    attemptId: overrides.attemptId ?? ATTEMPT_ID,
    control: {
      state: "frozen",
      observedAt: REQUESTED_AT,
      requestedAt: overrides.requestedAt ?? REQUESTED_AT,
      isPaused: overrides.isPaused ?? true,
    },
  };
}

describe("applyExecutionState", () => {
  it("stores the observation of the current request", () => {
    const result = applyExecutionState(state(job()), message());

    expect(result.state.jobs[0]?.executionControl).toEqual(message().control);
    expect(result.state.jobs[1]?.executionControl).toBeUndefined();
    expect(result.reply).toEqual({
      version: 1,
      type: "heartbeat",
      sessionId: SESSION_ID,
    });
  });

  it.each([
    ["a stopped job", job({ cancellation: { requestedAt: REQUESTED_AT } })],
    [
      "a newer request",
      job({ executionPauseRequestedAt: "2026-01-02T00:00:00.000Z" }),
    ],
    ["another pause target", job({ isPaused: false })],
  ])("keeps the state for %s", (label, entry) => {
    const original = state(entry);

    const result = applyExecutionState(original, message());

    expect(result.state).toBe(original);
    expect(result.reply.type).toBe("heartbeat");
  });

  it.each([
    ["unknown job", state(job({ jobId: SESSION_ID })), message()],
    ["job without a plan", state(job({ plan: undefined })), message()],
    ["another attempt", state(job()), message({ attemptId: SESSION_ID })],
    ["missing capability", state(job(), false), message()],
  ])("rejects %s", (label, original, incoming) => {
    expect(() => applyExecutionState(original, incoming)).toThrow(
      "Runner execution control binding mismatch",
    );
  });
});
