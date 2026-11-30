import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";
import { LOCAL_RUNNER_CONNECTION_ID } from "@/backend/service/runner/LocalRunnerIdentity";
import { recoverManagedRunnerRun } from "@/backend/service/runner/RunnerManagedRecovery";

import { isOriginalRemoteJob } from "./AgentPlanRemoteCancellation";
import {
  recoverRunnerRunInBatch,
  runRemoteCleanupPass,
} from "./AgentPlanRemoteCleanupPass";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { Mock } from "vitest";

/** Stands in for a collaborator of any type in a test. */
function double(value: object): never {
  return value as never;
}

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/service/runner/RunnerManagedRecovery", () => ({
  recoverManagedRunnerRun: vi.fn(),
}));
vi.mock("./AgentPlanRemoteCancellation", () => ({
  isOriginalRemoteJob: vi.fn(),
}));

function runOf(overrides: object = {}): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    status: "failed",
    steps: [],
    ...overrides,
  } as unknown as AgentPlanRun;
}

interface Runners {
  readonly progress: Mock;
  readonly cancel: Mock;
}

function runnersOf(jobs: Record<string, object> = {}): Runners {
  return {
    progress: vi.fn(
      async (connectionId: string, runId: string, attemptId: string) =>
        jobs[`${connectionId}:${attemptId}`],
    ),
    cancel: vi.fn(async () => {}),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(recoverManagedRunnerRun).mockImplementation(async (run) => run);
  vi.mocked(isOriginalRemoteJob).mockImplementation(
    (run, step, job): job is NonNullable<typeof job> => job !== undefined,
  );
});

describe("recoverRunnerRunInBatch", () => {
  it("returns an active run without any read", async () => {
    const run = runOf({ status: "running" });
    const runners = runnersOf();

    expect(await recoverRunnerRunInBatch(run, runners)).toBe(run);
    expect(recoverManagedRunnerRun).not.toHaveBeenCalled();
    expect(runners.progress).not.toHaveBeenCalled();
  });

  it("recovers a run without attempts", async () => {
    const run = runOf();
    const planProgress = vi.fn();

    await recoverRunnerRunInBatch(run, { ...runnersOf(), planProgress });

    expect(planProgress).not.toHaveBeenCalled();
    expect(recoverManagedRunnerRun).toHaveBeenCalledWith(
      run,
      expect.anything(),
    );
  });

  it("reads the attempts in one batch and answers the recovery from it", async () => {
    const run = runOf({
      runnerJobs: [
        { connectionId: "c", attemptId: "a", jobId: "j" },
        { connectionId: "c", attemptId: "a", jobId: "j" },
      ],
    });
    const job = { jobId: "j" };
    const runners = {
      ...runnersOf(),
      planProgress: vi.fn(async () => new Map([["c:a", job]])),
    };
    vi.mocked(recoverManagedRunnerRun).mockImplementation(
      async (current, source) => {
        expect(await source.progress("c", "run", "a")).toBe(job);
        await source.progress("c", "other", "a");
        await source.progress("c", "run", "unread");
        return current;
      },
    );

    await recoverRunnerRunInBatch(run, runners as never);

    expect(runners.planProgress).toHaveBeenCalledWith("run", [
      { connectionId: "c", attemptId: "a" },
    ]);
    expect(runners.progress).toHaveBeenCalledTimes(2);
  });

  it("falls back to one read per attempt", async () => {
    const run = runOf({
      runnerJobs: [
        { connectionId: "c", attemptId: "a" },
        { connectionId: "c", attemptId: "b" },
      ],
    });
    const runners = runnersOf({ "c:a": { jobId: "j" } });
    vi.mocked(recoverManagedRunnerRun).mockImplementation(
      async (current, source) => {
        expect(await source.progress("c", "run", "a")).toEqual({ jobId: "j" });
        expect(await source.progress("c", "run", "b")).toBeUndefined();
        return current;
      },
    );

    await recoverRunnerRunInBatch(run, runners);

    expect(runners.progress).toHaveBeenCalledTimes(2);
  });
});

describe("runRemoteCleanupPass attempts", () => {
  it("reads every attempt a run names", async () => {
    const reference = { connectionId: "c1", attemptId: "a1", jobId: "j1" };
    const run = runOf({
      steps: [
        { id: "1", session: { runnerJob: reference } },
        { id: "2", script: { runnerJob: { ...reference, attemptId: "a2" } } },
        {
          id: "3",
          script: { runnerOwned: true, attemptId: "s3" },
          execution: {
            target: { kind: "remote", connectionId: "c2" },
            attemptId: "e3",
          },
        },
        { id: "4", script: { runnerOwned: true, attemptId: "s4" } },
        { id: "5", execution: { target: { kind: "local" }, attemptId: "e5" } },
        { id: "6", script: { runnerOwned: true, runnerJob: reference } },
        { id: "7" },
      ],
    });
    const runners = runnersOf();
    const runs = { find: vi.fn(async () => null), update: vi.fn() };

    await runRemoteCleanupPass(run, { runners, runs });

    const asked = runners.progress.mock.calls.map(
      (call) => `${call[0]}:${call[2]}`,
    );
    expect([...new Set(asked)].sort()).toEqual(
      [
        "c1:a1",
        "c1:a2",
        "c2:s3",
        "c2:e3",
        `${LOCAL_RUNNER_CONNECTION_ID}:s4`,
      ].sort(),
    );
  });
});

describe("runRemoteCleanupPass jobs", () => {
  const open = { connectionId: "c", attemptId: "a", jobId: "j" };

  it("keeps the stored claims over the given ones", async () => {
    const run = runOf({ runnerJobs: [{ ...open, closeout: "confirmed" }] });
    const runs = {
      find: vi.fn(async () =>
        double({ runnerJobs: [{ ...open, closeout: "pending" }] }),
      ),
      update: vi.fn(),
    };
    const runners = runnersOf({ "c:a": { jobId: "j" } });

    await runRemoteCleanupPass(run, { runners, runs });

    expect(runners.cancel).toHaveBeenCalledWith("c", "j");
  });

  it("skips jobs that are confirmed by their closeout facts", async () => {
    const run = runOf({
      runnerJobs: [
        { ...open, closeout: "confirmed" },
        { ...open, jobId: "outcome", attemptId: "o", closeout: "pending" },
        { ...open, jobId: "cancelled", attemptId: "k", closeout: "pending" },
        { ...open, jobId: "unconfirmed", attemptId: "u", closeout: "pending" },
        { ...open, jobId: "other", attemptId: "x", closeout: "pending" },
        { ...open, jobId: "missing", attemptId: "m", closeout: "pending" },
      ],
    });
    const runners = runnersOf({
      "c:o": { jobId: "outcome", outcome: { closeout: "confirmed" } },
      "c:k": { jobId: "cancelled", cancellation: { closeout: "confirmed" } },
      "c:u": { jobId: "unconfirmed", outcome: { closeout: "failed" } },
      "c:x": { jobId: "different", outcome: { closeout: "confirmed" } },
    });
    const runs = { find: vi.fn(async () => run), update: vi.fn() };

    await runRemoteCleanupPass(run, { runners, runs });

    expect(runners.cancel.mock.calls.map((call) => call[1]).sort()).toEqual([
      "missing",
      "other",
      "unconfirmed",
    ]);
  });
});

describe("runRemoteCleanupPass open jobs", () => {
  const open = { connectionId: "c", attemptId: "a", jobId: "j" };

  it("stops each open job once and reads it again", async () => {
    const run = runOf({
      steps: [
        { id: "1", session: { runnerJob: open, closeout: "pending" } },
        { id: "2", session: { runnerJob: open, closeout: "pending" } },
      ],
    });
    const runners = runnersOf({ "c:a": { jobId: "j" } });
    const runs = { find: vi.fn(async () => run), update: vi.fn() };

    await runRemoteCleanupPass(run, { runners, runs });

    expect(runners.cancel).toHaveBeenCalledTimes(1);
    expect(runners.progress).toHaveBeenCalledTimes(2);
    expect(recoverManagedRunnerRun).toHaveBeenCalledTimes(2);
  });

  it("ignores a reference that is confirmed or confirmed by a claim", async () => {
    const run = runOf({
      runnerJobs: [{ ...open, closeout: "confirmed" }],
      steps: [
        { id: "1", session: { runnerJob: open, closeout: "confirmed" } },
        { id: "2", session: { runnerJob: open, closeout: "pending" } },
      ],
    });
    const runners = runnersOf();
    const runs = { find: vi.fn(async () => run), update: vi.fn() };

    await runRemoteCleanupPass(run, { runners, runs });

    expect(runners.cancel).not.toHaveBeenCalled();
  });

  it("stops the original job of an unconfirmed remote attempt", async () => {
    const step = {
      id: "s",
      remote: { closeout: "pending" },
      execution: {
        target: { kind: "remote", connectionId: "c" },
        attemptId: "a",
      },
    };
    const confirmed = {
      id: "t",
      remote: { closeout: "confirmed" },
      execution: {
        target: { kind: "remote", connectionId: "c" },
        attemptId: "a",
      },
    };
    const run = runOf({ steps: [step, confirmed, { id: "u" }] });
    const runners = runnersOf({ "c:a": { jobId: "original" } });
    const runs = { find: vi.fn(async () => run), update: vi.fn() };

    await runRemoteCleanupPass(run, { runners, runs });
    expect(runners.cancel).toHaveBeenCalledWith("c", "original");

    runners.cancel.mockClear();
    vi.mocked(isOriginalRemoteJob).mockReturnValue(false);
    await runRemoteCleanupPass(run, { runners, runs });
    expect(runners.cancel).not.toHaveBeenCalled();
  });

  it("logs a stop that does not reach the runner", async () => {
    const run = runOf({ runnerJobs: [{ ...open, closeout: "pending" }] });
    const error = new Error("offline");
    const runners = runnersOf();
    runners.cancel.mockRejectedValue(error);
    const runs = { find: vi.fn(async () => run), update: vi.fn() };

    await runRemoteCleanupPass(run, { runners, runs });

    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentPlanRemoteCleanupPass",
      error,
    );
  });
});

describe("runRemoteCleanupPass result", () => {
  it("stores a changed run and returns the jobs it found", async () => {
    const run = runOf({
      runnerJobs: [
        {
          connectionId: "c",
          attemptId: "a",
          jobId: "j",
          closeout: "confirmed",
        },
      ],
    });
    const changed = double({ ...run, status: "done" });
    vi.mocked(recoverManagedRunnerRun).mockResolvedValue(changed);
    const runners = runnersOf({ "c:a": { jobId: "j" } });
    const runs = { find: vi.fn(async () => run), update: vi.fn() };

    const view = await runRemoteCleanupPass(run, { runners, runs });

    expect(runs.update).toHaveBeenCalledWith(changed);
    expect(view.run).toBe(changed);
    expect([...view.jobs.keys()]).toEqual(["c:a"]);
  });

  it("does not store an unchanged run", async () => {
    const run = runOf();
    const runs = { find: vi.fn(async () => run), update: vi.fn() };

    const view = await runRemoteCleanupPass(run, {
      runners: runnersOf(),
      runs,
    });

    expect(runs.update).not.toHaveBeenCalled();
    expect(view.jobs.size).toBe(0);
  });
});
