import { describe, expect, it, vi } from "vitest";

import {
  isOriginalRemoteJob,
  pauseQueuedRemoteRun,
} from "./AgentPlanRemoteCancellation";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

const run = stubOf({ id: "run-1", planId: "plan-1" });

function stepOf(remote?: object): never {
  return stubOf({
    id: "step-1",
    remote,
    execution: {
      planId: "plan-1",
      runId: "run-1",
      stepId: "step-1",
      attemptId: "attempt-1",
      planRevision: 3,
      target: { kind: "remote", connectionId: "conn-1" },
    },
  });
}

const jobPlan = {
  planId: "plan-1",
  runId: "run-1",
  stepId: "step-1",
  attemptId: "attempt-1",
  planRevision: 3,
};

function jobOf(overrides: object = {}): never {
  return stubOf({
    jobId: "job-1",
    sessionId: "session-1",
    status: "queued",
    plan: jobPlan,
    ...overrides,
  });
}

describe("isOriginalRemoteJob", () => {
  it("accepts a job that matches the journal", () => {
    expect(isOriginalRemoteJob(run, stepOf(), jobOf())).toBe(true);
    expect(
      isOriginalRemoteJob(
        run,
        stepOf({ jobId: "job-1", sessionId: "session-1" }),
        jobOf(),
      ),
    ).toBe(true);
  });

  it("refuses missing job, binding or remote target", () => {
    expect(isOriginalRemoteJob(run, stepOf(), undefined)).toBe(false);
    expect(isOriginalRemoteJob(run, stepOf(), jobOf({ plan: undefined }))).toBe(
      false,
    );
    expect(isOriginalRemoteJob(run, stubOf({ id: "step-1" }), jobOf())).toBe(
      false,
    );
  });

  it("refuses a different recorded job or attempt", () => {
    expect(
      isOriginalRemoteJob(
        run,
        stepOf({ jobId: "other", sessionId: "session-1" }),
        jobOf(),
      ),
    ).toBe(false);
    expect(
      isOriginalRemoteJob(
        run,
        stepOf({ jobId: "job-1", sessionId: "other" }),
        jobOf(),
      ),
    ).toBe(false);
    expect(
      isOriginalRemoteJob(
        run,
        stepOf(),
        jobOf({ plan: { ...jobPlan, attemptId: "x" } }),
      ),
    ).toBe(false);
  });
});

describe("pauseQueuedRemoteRun", () => {
  it("pauses queued original jobs and skips others", async () => {
    const pauseQueued = vi.fn();
    const progress = vi
      .fn()
      .mockResolvedValueOnce(jobOf({ status: "running" }));
    progress.mockResolvedValueOnce(jobOf());
    const runners = stubOf({ progress, pauseQueued });
    await pauseQueuedRemoteRun(
      runOf([{ id: "local" }, stepOf(), stepOf()]),
      runners,
    );
    expect(pauseQueued).toHaveBeenCalledTimes(1);
    expect(pauseQueued).toHaveBeenCalledWith("conn-1", "job-1");
  });

  it("requires an updated runner for queue pauses", async () => {
    const runners = stubOf({ progress: vi.fn().mockResolvedValue(jobOf()) });
    await expect(
      pauseQueuedRemoteRun(runOf([stepOf()]), runners),
    ).rejects.toThrow();
  });
});

function runOf(steps: object[]): never {
  return stubOf({ id: "run-1", planId: "plan-1", steps });
}
