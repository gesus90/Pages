import { beforeEach, describe, expect, it, vi } from "vitest";

import { isOriginalRemoteJob } from "@/backend/service/agents/AgentPlanRemoteCancellation";
import { settleDetachedRun } from "@/backend/service/agents/AgentPlanRunState";

import {
  RUNNER_STOP_DEADLINE_MILLISECONDS,
  runnerStoppedRun,
} from "./RunnerStopState";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { RunnerJob } from "@/definition/RunnerProtocol";

vi.mock("@/backend/service/agents/AgentPlanRemoteCancellation", () => ({
  isOriginalRemoteJob: vi.fn(),
}));
vi.mock("@/backend/service/agents/AgentPlanRunState", () => ({
  settleDetachedRun: vi.fn((run: AgentPlanRun) => ({ ...run, settled: true })),
}));

type Fields = Record<string, unknown>;

function step(fields: Fields = {}): Fields {
  return {
    id: "step",
    status: "running",
    error: null,
    execution: { target: { kind: "remote", connectionId: "c" } },
    ...fields,
  };
}

function runWith(fields: Fields = {}, stepFields: Fields = {}): AgentPlanRun {
  return {
    status: "stopping",
    stopRequested: true,
    steps: [step(stepFields), { id: "unrelated", status: "running" }],
    ...fields,
  } as unknown as AgentPlanRun;
}

function jobWith(fields: Fields = {}): RunnerJob {
  return {
    jobId: "job",
    sessionId: "session",
    status: "failed",
    plan: { stepId: "step" },
    cancellation: {
      closeout: "confirmed",
      requestedAt: "r",
      completedAt: "d",
    },
    ...fields,
  } as unknown as RunnerJob;
}

function stoppedStepOf(run: AgentPlanRun): Fields {
  return run.steps[0] as unknown as Fields;
}

beforeEach(() => {
  vi.mocked(isOriginalRemoteJob).mockReset().mockReturnValue(true);
});

describe("runnerStoppedRun eligibility", () => {
  it("exposes the stop deadline", () => {
    expect(RUNNER_STOP_DEADLINE_MILLISECONDS).toBe(60_000);
  });

  it.each([
    ["a job without a plan", runWith(), jobWith({ plan: undefined })],
    [
      "a job without a cancellation",
      runWith(),
      jobWith({ cancellation: undefined }),
    ],
    ["a succeeded run", runWith({ status: "succeeded" }), jobWith()],
    [
      "an active run nobody stopped",
      runWith({ status: "running", stopRequested: false }),
      jobWith(),
    ],
    ["an unknown step", runWith(), jobWith({ plan: { stepId: "missing" } })],
    [
      "a local step",
      runWith({}, { execution: { target: { kind: "local" } } }),
      jobWith(),
    ],
    [
      "a step without execution",
      runWith({}, { execution: undefined }),
      jobWith(),
    ],
    [
      "another connection",
      runWith(
        {},
        { execution: { target: { kind: "remote", connectionId: "x" } } },
      ),
      jobWith(),
    ],
    ["a succeeded step", runWith({}, { status: "succeeded" }), jobWith()],
  ])("returns the run unchanged for %s", (label, run, job) => {
    expect(runnerStoppedRun(run, job, false, "c")).toBe(run);
  });

  it("returns the run unchanged for another attempt", () => {
    vi.mocked(isOriginalRemoteJob).mockReturnValue(false);
    const run = runWith();
    expect(runnerStoppedRun(run, jobWith(), false, "c")).toBe(run);
  });

  it("applies to a stopped run that is no longer active", () => {
    const run = runWith({ status: "failed", stopRequested: false });
    expect(runnerStoppedRun(run, jobWith(), false, "c")).not.toBe(run);
  });
});

describe("runnerStoppedRun evidence", () => {
  it("cancels a running step on confirmed cleanup", () => {
    const result = runnerStoppedRun(runWith(), jobWith(), false, "c");
    expect(stoppedStepOf(result)).toMatchObject({
      status: "cancelled",
      cancellation: "confirmed",
      error: null,
      remote: {
        jobId: "job",
        sessionId: "session",
        status: "failed",
        startedAt: null,
        closeout: "confirmed",
      },
    });
    expect(result.steps[1]).toEqual({ id: "unrelated", status: "running" });
  });

  it("fails a running step on unconfirmed cleanup", () => {
    const result = runnerStoppedRun(
      runWith(),
      jobWith({ cancellation: { closeout: "failed" } }),
      false,
      "c",
    );
    expect(stoppedStepOf(result)).toMatchObject({
      status: "failed",
      cancellation: "requested",
      error: "plan_stop_unconfirmed",
    });
  });

  it("treats a missing closeout as failed", () => {
    const result = runnerStoppedRun(
      runWith(),
      jobWith({ cancellation: { requestedAt: "r" } }),
      false,
      "c",
    );
    expect(stoppedStepOf(result)).toMatchObject({ cancellation: "requested" });
  });

  it("keeps a failed step's own error", () => {
    const result = runnerStoppedRun(
      runWith({}, { status: "failed", error: "own_error" }),
      jobWith(),
      false,
      "c",
    );
    expect(stoppedStepOf(result)).toMatchObject({
      status: "failed",
      error: "own_error",
    });
  });

  it("clears an earlier unconfirmed marker once cleanup is confirmed", () => {
    const result = runnerStoppedRun(
      runWith({}, { status: "failed", error: "plan_stop_unconfirmed" }),
      jobWith(),
      false,
      "c",
    );
    expect(stoppedStepOf(result)).toMatchObject({ error: null });
  });

  it("keeps another error of a non-failed step on confirmed cleanup", () => {
    const result = runnerStoppedRun(
      runWith({}, { status: "cancelled", error: "kept" }),
      jobWith(),
      false,
      "c",
    );
    expect(stoppedStepOf(result)).toMatchObject({
      status: "cancelled",
      error: "kept",
    });
  });
});

describe("runnerStoppedRun session evidence", () => {
  it("keeps the remote start and end and closes the session", () => {
    const result = runnerStoppedRun(
      runWith(
        {},
        {
          remote: { startedAt: "s", endedAt: "e" },
          session: { endedAt: "ended" },
        },
      ),
      jobWith(),
      false,
      "c",
    );
    expect(stoppedStepOf(result)).toMatchObject({
      remote: { startedAt: "s", endedAt: "e" },
      session: { closeout: "confirmed", endedAt: "ended" },
    });
  });

  it("stamps a session without an end", () => {
    const result = runnerStoppedRun(
      runWith({}, { session: {} }),
      jobWith(),
      false,
      "c",
    );
    expect(
      (stoppedStepOf(result).session as { endedAt: string }).endedAt,
    ).toEqual(expect.any(String));
  });

  it("is idempotent for identical evidence", () => {
    const first = runnerStoppedRun(runWith(), jobWith(), false, "c");
    expect(runnerStoppedRun(first, jobWith(), false, "c")).toBe(first);
  });

  it.each([
    [
      "another closeout",
      { closeout: "failed", requestedAt: "r", completedAt: "d" },
    ],
    [
      "another request time",
      { closeout: "confirmed", requestedAt: "x", completedAt: "d" },
    ],
    [
      "another completion time",
      { closeout: "confirmed", requestedAt: "r", completedAt: "x" },
    ],
  ])("updates the evidence for %s", (label, cancellation) => {
    const first = runnerStoppedRun(runWith(), jobWith(), false, "c");
    const next = jobWith({ cancellation });
    expect(runnerStoppedRun(first, next, false, "c")).not.toBe(first);
  });

  it("settles a detached run", () => {
    const result = runnerStoppedRun(runWith(), jobWith(), true, "c");
    expect(settleDetachedRun).toHaveBeenCalled();
    expect(result).toMatchObject({ settled: true });
  });
});
