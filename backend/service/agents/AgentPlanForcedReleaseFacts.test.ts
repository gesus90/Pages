import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  readForcedReleaseFacts,
  runnerAttempts,
} from "./AgentPlanForcedReleaseFacts";
import { probeRunnerJobHost } from "./AgentPlanRunnerHostProbe";
import {
  remoteExecution,
  runOf,
  scriptRun,
  sessionRecord,
  stepResult,
} from "./recovery/AgentPlanRecoveryTestFixture";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { RunnerJob } from "@/definition/RunnerProtocol";
import type { ForcedReleaseRunners } from "./AgentPlanForcedReleaseFacts";

vi.mock("./AgentPlanRunnerHostProbe", () => ({
  probeRunnerJobHost: vi.fn(),
}));

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

const CLAIM = {
  stepId: "step",
  connectionId: "connection",
  attemptId: "attempt",
  jobId: "job",
  closeout: "pending",
} as const;

function claimedRun(jobId: string | null = "job"): AgentPlanRun {
  return {
    ...runOf(),
    runnerJobs: [double({ ...CLAIM, jobId })],
  };
}

function runnersOf(
  job: Partial<RunnerJob> | undefined,
  state: "connected" | "disconnected" = "connected",
): ForcedReleaseRunners {
  return {
    contact: () => double({ state }),
    progress: async () => job as RunnerJob | undefined,
  };
}

beforeEach(() => {
  vi.mocked(probeRunnerJobHost).mockResolvedValue({
    process: "ended",
    scope: "ended",
  });
});

describe("runnerAttempts", () => {
  it("names every open attempt once with its step", () => {
    const reference = {
      connectionId: "connection",
      attemptId: "attempt",
      jobId: "job",
    };
    const execution = remoteExecution();
    const run = {
      ...claimedRun(),
      steps: [
        stepResult({
          id: "claimed",
          session: sessionRecord({
            closeout: "pending",
            runnerJob: reference,
          }),
        }),
        stepResult({
          id: "script",
          script: scriptRun({
            closeout: "pending",
            runnerJob: { ...reference, attemptId: "second" },
          }),
        }),
        stepResult({ id: "remote", status: "failed", execution }),
        stepResult({
          id: "dispatched",
          status: "failed",
          execution: { ...execution, attemptId: "other" },
          remote: double({ jobId: "remote-job", closeout: "pending" }),
        }),
        stepResult({
          id: "local",
          remote: double({ jobId: "x", closeout: "pending" }),
        }),
        stepResult({ id: "idle" }),
      ],
    };
    expect(
      runnerAttempts(run).map((entry) => [entry.stepId, entry.jobId]),
    ).toEqual([
      ["step", "job"],
      ["script", "job"],
      ["remote", null],
      ["dispatched", "remote-job"],
    ]);
  });

  it("finds none in a run without runners", () => {
    expect(runnerAttempts(runOf())).toEqual([]);
  });
});

describe("readForcedReleaseFacts", () => {
  it("reports what a connected runner and the host see", async () => {
    const job = double({
      jobId: "job",
      status: "completed",
      outcome: { closeout: "failed" },
      cancellation: { closeout: "confirmed" },
    });
    expect(await readForcedReleaseFacts(claimedRun(), runnersOf(job))).toEqual([
      {
        stepId: "step",
        attemptId: "attempt",
        jobId: "job",
        isReachable: true,
        jobStatus: "completed",
        runnerCloseout: "confirmed",
        isStatusClear: true,
        process: "ended",
        scope: "ended",
      },
    ]);
  });

  it("claims no status for an unreachable runner", async () => {
    const [fact] = await readForcedReleaseFacts(
      claimedRun(),
      runnersOf({ jobId: "job", status: "running" }, "disconnected"),
    );
    expect(fact).toMatchObject({
      isReachable: false,
      jobStatus: null,
      runnerCloseout: null,
      isStatusClear: true,
    });
  });

  it("takes the job identifier of the journal when no claim names one", async () => {
    const execution = remoteExecution();
    const run = runOf({
      steps: [stepResult({ status: "failed", execution })],
    });
    const [fact] = await readForcedReleaseFacts(
      run,
      runnersOf({ jobId: "journal", status: "running" }),
    );
    expect(fact).toMatchObject({ jobId: "journal", isStatusClear: true });
    const [missing] = await readForcedReleaseFacts(run, runnersOf(undefined));
    expect(missing).toMatchObject({
      jobId: null,
      jobStatus: null,
      runnerCloseout: "none",
      isStatusClear: false,
    });
  });

  it.each<readonly [string, Partial<RunnerJob>, boolean, string]>([
    ["another job", { jobId: "other", status: "lost" }, false, "none"],
    ["a lost job", { jobId: "job", status: "lost" }, true, "none"],
    [
      "a failed job without a result",
      { jobId: "job", status: "failed" },
      false,
      "none",
    ],
    [
      "a completed job without a result",
      { jobId: "job", status: "completed" },
      false,
      "none",
    ],
    [
      "a paused ended job",
      { jobId: "job", status: "interrupted", isPaused: true },
      false,
      "none",
    ],
    [
      "a running job with a result",
      { jobId: "job", status: "running", outcome: double({}) },
      false,
      "none",
    ],
    [
      "a cancelled job with a pending closeout",
      {
        jobId: "job",
        status: "failed",
        cancellation: double({ closeout: "pending" }),
      },
      true,
      "pending",
    ],
  ])("judges %s", async (name, job, isClear, closeout) => {
    const [fact] = await readForcedReleaseFacts(claimedRun(), runnersOf(job));
    expect(fact).toMatchObject({
      isStatusClear: isClear,
      runnerCloseout: closeout,
    });
  });
});
