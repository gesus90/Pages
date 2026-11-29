import { createHash } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanRunnerDetachedError } from "@/backend/service/agents/AgentPlanRunnerDetach";

import { RunnerManagedJobs } from "./RunnerManagedJobs";

import type { ManagedRunnerTransport } from "./RunnerManagedJobs";
import type { RunnerExecution } from "@/definition/RunnerExecution";
import type {
  RunnerJob,
  RunnerJobResult,
  RunnerPlanBinding,
} from "@/definition/RunnerProtocol";

vi.mock("node:timers/promises", () => ({
  // Advances the faked clock instead of sleeping, yielding to other tasks.
  setTimeout: async (milliseconds: number): Promise<void> => {
    vi.setSystemTime(Date.now() + milliseconds);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  },
}));

type Mock = ReturnType<typeof vi.fn<(...args: never[]) => unknown>>;

interface Doubles {
  readonly jobs: RunnerManagedJobs;
  readonly enqueue: Mock;
  readonly progress: Mock;
  readonly cancel: Mock;
  readonly pauseExecution: Mock;
  readonly findRun: Mock;
}

const binding = {
  planId: "p",
  runId: "run-1",
  stepId: "s",
  attemptId: "a1",
  planRevision: 1,
} as unknown as RunnerPlanBinding;

function command(
  program: Record<string, unknown> = { kind: "script" },
): RunnerExecution {
  return { program } as unknown as RunnerExecution;
}

function runnerJob(overrides: Record<string, unknown> = {}): RunnerJob {
  return {
    jobId: "job-1",
    sessionId: "s",
    status: "running",
    plan: binding,
    execution: command(),
    ...overrides,
  } as unknown as RunnerJob;
}

function setup(): Doubles {
  const enqueue = vi.fn().mockResolvedValue(runnerJob());
  const progress = vi.fn().mockResolvedValue(undefined);
  const cancel = vi.fn().mockResolvedValue(undefined);
  const pauseExecution = vi.fn().mockResolvedValue(undefined);
  const findRun = vi.fn().mockResolvedValue({ status: "running" });
  const transport = {
    enqueue,
    progress,
    cancel,
    pauseExecution,
  } as unknown as ManagedRunnerTransport;
  return {
    jobs: new RunnerManagedJobs(transport, { find: findRun }),
    enqueue,
    progress,
    cancel,
    pauseExecution,
    findRun,
  };
}

function input(
  overrides: Record<string, unknown> = {},
  signal: AbortSignal = new AbortController().signal,
): Parameters<RunnerManagedJobs["run"]>[0] {
  return {
    userId: "u1",
    connectionId: "c1",
    binding,
    command: command(),
    signal,
    ...overrides,
  };
}

function sha(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function outcome(overrides: Record<string, unknown> = {}): RunnerJobResult {
  return {
    output: "answer",
    exitCode: 1,
    closeout: "confirmed",
    ...overrides,
  } as unknown as RunnerJobResult;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("RunnerManagedJobs run", () => {
  it("refuses to start with an aborted signal", async () => {
    const doubles = setup();
    const controller = new AbortController();
    controller.abort(new Error("stopped"));

    await expect(
      doubles.jobs.run(input({}, controller.signal)),
    ).rejects.toThrow("stopped");
    expect(doubles.enqueue).not.toHaveBeenCalled();
  });

  it("returns the outcome with its history length", async () => {
    const doubles = setup();
    const dispatched = vi.fn().mockResolvedValue(undefined);
    const progressed = vi.fn();
    doubles.progress.mockResolvedValue(
      runnerJob({ outcome: outcome(), historyLength: 7 }),
    );

    const result = await doubles.jobs.run(input({ dispatched, progressed }));

    expect(result).toMatchObject({ output: "answer", historyLength: 7 });
    expect(dispatched).toHaveBeenCalledWith(runnerJob());
    expect(progressed).toHaveBeenCalledTimes(1);
  });

  it("falls back to the history cursor and then to zero", async () => {
    const doubles = setup();
    doubles.progress.mockResolvedValueOnce(
      runnerJob({ outcome: outcome(), historyCursor: 3 }),
    );
    expect(await doubles.jobs.run(input())).toMatchObject({
      historyLength: 3,
    });

    doubles.progress.mockResolvedValueOnce(runnerJob({ outcome: outcome() }));
    expect(await doubles.jobs.run(input())).toMatchObject({
      historyLength: 0,
    });
  });

  it("waits for the history length of a live recording attempt", async () => {
    const doubles = setup();
    doubles.progress.mockResolvedValue(
      runnerJob({ outcome: outcome(), liveHistoryVersion: 1 }),
    );
    const recording = input({
      binding: { ...binding, recordingAttemptId: "rec" },
    });

    await expect(doubles.jobs.run(recording)).rejects.toMatchObject({
      code: "plan_runner_incomplete",
    });
  });

  it("accepts live history that reports a length", async () => {
    const doubles = setup();
    doubles.progress.mockResolvedValue(
      runnerJob({
        outcome: outcome(),
        liveHistoryVersion: 1,
        historyLength: 2,
      }),
    );
    const recording = input({
      binding: { ...binding, recordingAttemptId: "rec" },
    });

    expect(await doubles.jobs.run(recording)).toMatchObject({
      historyLength: 2,
    });
  });
});

describe("RunnerManagedJobs run observation", () => {
  it("accepts live history without a recording attempt or version", async () => {
    const doubles = setup();
    doubles.progress.mockResolvedValueOnce(
      runnerJob({ outcome: outcome(), liveHistoryVersion: 1 }),
    );
    expect(await doubles.jobs.run(input())).toMatchObject({
      historyLength: 0,
    });

    doubles.progress.mockResolvedValueOnce(runnerJob({ outcome: outcome() }));
    const recording = input({
      binding: { ...binding, recordingAttemptId: "rec" },
    });
    expect(await doubles.jobs.run(recording)).toMatchObject({
      historyLength: 0,
    });
  });

  it("removes the claim when dispatch fails", async () => {
    const doubles = setup();
    const dispatched = vi.fn().mockRejectedValue(new Error("lost"));

    await expect(doubles.jobs.run(input({ dispatched }))).rejects.toThrow(
      "lost",
    );
    await doubles.jobs.setRunPaused("run-1", true);
    expect(doubles.pauseExecution).not.toHaveBeenCalled();
  });

  it("cancels once after an abort and reports the cancellation", async () => {
    const doubles = setup();
    const controller = new AbortController();
    doubles.enqueue.mockImplementation(async () => {
      controller.abort(new Error("stop"));
      return runnerJob();
    });
    doubles.progress
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(runnerJob({ cancellation: {} }))
      .mockResolvedValueOnce(
        runnerJob({
          cancellation: { completedAt: "2026-01-01T00:00:00Z" },
        }),
      )
      .mockResolvedValueOnce(
        runnerJob({
          cancellation: {
            completedAt: "2026-01-01T00:00:00Z",
            closeout: "confirmed",
          },
        }),
      );

    const result = await doubles.jobs.run(input({}, controller.signal));

    expect(result).toEqual({
      output: null,
      exitCode: null,
      signal: null,
      reason: "cancelled",
      closeout: "confirmed",
    });
    expect(doubles.cancel).toHaveBeenCalledTimes(1);
    expect(doubles.cancel).toHaveBeenCalledWith("c1", "job-1");
  });
});

describe("RunnerManagedJobs run control", () => {
  it("rethrows a detach request without cancelling", async () => {
    const doubles = setup();
    const controller = new AbortController();
    controller.signal.addEventListener("abort", () => undefined);
    doubles.enqueue.mockImplementation(async () => {
      controller.abort(new AgentPlanRunnerDetachedError("detach"));
      return runnerJob();
    });

    await expect(
      doubles.jobs.run(input({}, controller.signal)),
    ).rejects.toBeInstanceOf(AgentPlanRunnerDetachedError);
    expect(doubles.cancel).not.toHaveBeenCalled();
  });

  it("reports a lost worker and unfinished jobs", async () => {
    const doubles = setup();
    doubles.progress.mockResolvedValueOnce(runnerJob({ status: "lost" }));
    await expect(doubles.jobs.run(input())).rejects.toMatchObject({
      code: "plan_runner_lost",
    });

    for (const status of ["failed", "interrupted", "completed"]) {
      doubles.progress.mockResolvedValueOnce(runnerJob({ status }));
      await expect(doubles.jobs.run(input())).rejects.toMatchObject({
        code: "plan_runner_incomplete",
      });
    }
  });

  it("fails when the run vanished", async () => {
    const doubles = setup();
    doubles.findRun.mockResolvedValue(null);

    await expect(doubles.jobs.run(input())).rejects.toMatchObject({
      code: "plan_run_unavailable",
    });
  });

  it("freezes and thaws the worker with the run state", async () => {
    const doubles = setup();
    doubles.progress
      .mockResolvedValueOnce(runnerJob())
      .mockResolvedValueOnce(runnerJob())
      .mockResolvedValueOnce(runnerJob())
      .mockResolvedValueOnce(runnerJob({ outcome: outcome() }));
    doubles.findRun
      .mockResolvedValueOnce({ status: "pausing" })
      .mockResolvedValueOnce({ status: "paused" })
      .mockResolvedValueOnce({ status: "running" });

    await doubles.jobs.run(input());

    expect(doubles.pauseExecution.mock.calls).toEqual([
      ["c1", "job-1", true],
      ["c1", "job-1", false],
    ]);
  });

  it("does not freeze an aborted run", async () => {
    const doubles = setup();
    const controller = new AbortController();
    controller.signal.addEventListener("abort", () => undefined);
    doubles.enqueue.mockImplementation(async () => {
      controller.abort(new Error("stop"));
      return runnerJob();
    });
    doubles.progress
      .mockResolvedValueOnce(runnerJob())
      .mockResolvedValueOnce(runnerJob({ outcome: outcome() }));
    doubles.findRun.mockResolvedValue({ status: "paused" });

    await doubles.jobs.run(input({}, controller.signal));

    expect(doubles.pauseExecution).not.toHaveBeenCalled();
  });
});

describe("RunnerManagedJobs outcome checks", () => {
  const cli = command({ kind: "cli", route: { tool: "codex" } });
  const terminal = {
    status: "completed",
    sessionId: "native",
    provider: "codex",
    answerDigest: sha("answer"),
  };

  async function run(
    result: Record<string, unknown>,
    program: RunnerExecution = cli,
  ): Promise<RunnerJobResult> {
    const doubles = setup();
    doubles.progress.mockResolvedValue(runnerJob({ outcome: outcome(result) }));
    return doubles.jobs.run(input({ command: program }));
  }

  it("skips the receipt check unless a CLI turn succeeded cleanly", async () => {
    await expect(run({ exitCode: 1 })).resolves.toBeDefined();
    await expect(
      run({ exitCode: 0, reason: "cancelled" }),
    ).resolves.toBeDefined();
    await expect(
      run({ exitCode: 0, closeout: "pending" }),
    ).resolves.toBeDefined();
    await expect(run({ exitCode: 0 }, command())).resolves.toBeDefined();
  });

  it("accepts a matching terminal receipt", async () => {
    await expect(run({ exitCode: 0, terminal })).resolves.toMatchObject({
      output: "answer",
    });
  });

  it("digests a missing answer as empty text", async () => {
    await expect(
      run({
        exitCode: 0,
        output: null,
        terminal: { ...terminal, answerDigest: sha("") },
      }),
    ).resolves.toBeDefined();
  });

  it("rejects missing or mismatching terminal receipts", async () => {
    const bad = [
      undefined,
      { ...terminal, status: "failed" },
      { ...terminal, sessionId: null },
      { ...terminal, provider: "claude" },
      { ...terminal, answerDigest: sha("other") },
    ];

    for (const receipt of bad)
      await expect(
        run({ exitCode: 0, terminal: receipt }),
      ).rejects.toMatchObject({ code: "plan_runner_incomplete" });
  });
});

describe("RunnerManagedJobs reattach", () => {
  const reference = { connectionId: "c1", attemptId: "a1", jobId: "job-1" };

  it("observes a persisted claim without enqueueing", async () => {
    const doubles = setup();
    doubles.progress.mockResolvedValue(runnerJob({ outcome: outcome() }));

    const result = await doubles.jobs.reattach(
      reference,
      "run-1",
      new AbortController().signal,
    );

    expect(result).toMatchObject({ output: "answer" });
    expect(doubles.progress).toHaveBeenCalledWith("c1", "run-1", "a1");
    expect(doubles.enqueue).not.toHaveBeenCalled();
  });

  it("rejects a missing or different claim", async () => {
    const doubles = setup();
    const signal = new AbortController().signal;
    const unusable = [
      undefined,
      runnerJob({ plan: undefined }),
      runnerJob({ execution: undefined }),
      runnerJob({ jobId: "other" }),
    ];

    for (const job of unusable) {
      doubles.progress.mockResolvedValueOnce(job);
      await expect(
        doubles.jobs.reattach(reference, "run-1", signal),
      ).rejects.toMatchObject({ code: "plan_context_changed" });
    }
  });

  it("releases the claim when observation fails", async () => {
    const doubles = setup();
    doubles.progress.mockResolvedValueOnce(runnerJob());
    doubles.progress.mockResolvedValueOnce(runnerJob({ status: "lost" }));

    await expect(
      doubles.jobs.reattach(reference, "run-1", new AbortController().signal),
    ).rejects.toMatchObject({ code: "plan_runner_lost" });
    await doubles.jobs.setRunPaused("run-1", true);
    expect(doubles.pauseExecution).not.toHaveBeenCalled();
  });
});

const frozen = {
  executionControl: { state: "frozen", isPaused: true, requestedAt: "t" },
  executionPauseRequestedAt: "t",
};

async function pauseDuringRun(
  reply: (call: number) => RunnerJob | undefined,
  isPaused = true,
): Promise<Doubles> {
  const doubles = setup();
  let calls = 0;
  let isFinished = false;
  doubles.progress.mockImplementation(async () => {
    calls += 1;
    if (isFinished) return runnerJob({ outcome: outcome() });
    return reply(calls);
  });
  const running = doubles.jobs.run(input());
  await vi.waitFor(() => {
    expect(calls).toBeGreaterThan(0);
  });
  try {
    await doubles.jobs.setRunPaused("run-1", isPaused);
  } finally {
    isFinished = true;
    await running;
  }
  return doubles;
}

describe("RunnerManagedJobs setRunPaused", () => {
  it("ignores claims of other runs", async () => {
    const doubles = setup();
    doubles.enqueue.mockResolvedValue(
      runnerJob({ plan: { ...binding, runId: "other" } }),
    );
    let isFinished = false;
    doubles.progress.mockImplementation(async () =>
      isFinished ? runnerJob({ outcome: outcome() }) : runnerJob(),
    );
    const running = doubles.jobs.run(input());
    await vi.waitFor(() => {
      expect(doubles.progress).toHaveBeenCalled();
    });

    await doubles.jobs.setRunPaused("run-1", true);
    isFinished = true;
    await running;

    expect(doubles.pauseExecution).not.toHaveBeenCalled();
  });

  it("returns once the freeze is acknowledged", async () => {
    const doubles = await pauseDuringRun((call) =>
      call < 3 ? runnerJob() : runnerJob(frozen),
    );

    expect(doubles.pauseExecution).toHaveBeenCalledWith("c1", "job-1", true);
  });

  it("accepts a terminated worker as acknowledged", async () => {
    await expect(
      pauseDuringRun(() =>
        runnerJob({
          ...frozen,
          executionControl: {
            state: "terminated",
            isPaused: true,
            requestedAt: "t",
          },
        }),
      ),
    ).resolves.toBeDefined();
  });

  it("returns when the worker already finished", async () => {
    const doubles = setup();
    let isFinished = false;
    let shouldFinishNext = false;
    doubles.pauseExecution.mockImplementation(async () => {
      shouldFinishNext = true;
    });
    doubles.progress.mockImplementation(async () => {
      if (isFinished) return runnerJob({ outcome: outcome() });
      if (!shouldFinishNext) return runnerJob();
      shouldFinishNext = false;
      return runnerJob({ status: "completed" });
    });
    const running = doubles.jobs.run(input());
    await vi.waitFor(() => {
      expect(doubles.progress).toHaveBeenCalled();
    });

    await expect(
      doubles.jobs.setRunPaused("run-1", true),
    ).resolves.toBeUndefined();
    isFinished = true;
    await running;
  });
});

describe("RunnerManagedJobs setRunPaused acknowledgement", () => {
  it("waits for the thaw of a resumed run", async () => {
    await expect(
      pauseDuringRun(
        () =>
          runnerJob({
            executionPauseRequestedAt: "t",
            executionControl: {
              state: "thawed",
              isPaused: false,
              requestedAt: "t",
            },
          }),
        false,
      ),
    ).resolves.toBeDefined();
  });

  it("fails when the control reports an error", async () => {
    for (const state of ["failed", "unavailable"])
      await expect(
        pauseDuringRun(() =>
          runnerJob({ executionControl: { state, requestedAt: "t" } }),
        ),
      ).rejects.toMatchObject({ code: "plan_runner_control_update_required" });
  });

  it("fails after the deadline without acknowledgement", async () => {
    await expect(
      pauseDuringRun((call) => (call % 2 ? undefined : runnerJob())),
    ).rejects.toMatchObject({ code: "plan_runner_control_update_required" });
  });

  it("rejects an acknowledgement for another request or state", async () => {
    const mismatches = [
      { ...frozen, executionPauseRequestedAt: "other" },
      {
        ...frozen,
        executionControl: {
          state: "frozen",
          isPaused: false,
          requestedAt: "t",
        },
      },
      {
        ...frozen,
        executionControl: { state: "thawed", isPaused: true, requestedAt: "t" },
      },
    ];

    for (const mismatch of mismatches)
      await expect(
        pauseDuringRun(() => runnerJob(mismatch)),
      ).rejects.toMatchObject({ code: "plan_runner_control_update_required" });
  });

  it("requires the plan binding of the claim", async () => {
    const doubles = setup();
    const job = runnerJob();
    doubles.enqueue.mockResolvedValue(job);
    doubles.pauseExecution.mockImplementation(async () => {
      Object.assign(job, { plan: undefined });
    });
    let isFinished = false;
    doubles.progress.mockImplementation(async () =>
      isFinished ? runnerJob({ outcome: outcome() }) : runnerJob(),
    );
    const running = doubles.jobs.run(input());
    await vi.waitFor(() => {
      expect(doubles.progress).toHaveBeenCalled();
    });

    await expect(
      doubles.jobs.setRunPaused("run-1", true),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
    isFinished = true;
    await running;
  });
});
