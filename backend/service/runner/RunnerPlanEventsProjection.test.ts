import { beforeEach, describe, expect, it, vi } from "vitest";

import { applyRunnerPlanEvent } from "./RunnerPlanEvents";

const mocks = vi.hoisted(() => ({
  checkpoint: vi.fn(),
  settle: vi.fn(),
  markBlocks: vi.fn(),
}));

vi.mock("@/definition/AgentPlanExecution", () => ({
  planStepExecutionSchema: { parse: (entry: unknown) => entry },
}));
vi.mock("@/backend/service/agents/AgentPlanOutput", () => ({
  sanitizePlanOutput: (output: string) => output.replaceAll("SECRET", "[x]"),
}));
vi.mock("@/backend/service/agents/AgentPlanRemoteResult", () => ({
  recordRemoteAgentResult: (
    snapshot: unknown,
    execution: unknown,
    step: unknown,
  ) => step,
}));
vi.mock("@/backend/service/agents/AgentPlanScriptResult", () => ({
  assessPlanScriptResult: () => ({ error: "assessed" }),
}));
vi.mock("@/backend/service/agents/AgentPlanWorkContext", () => ({
  planWorkStep: (basis: Record<string, unknown>, stepId: string) => {
    if (basis.gatedStep === stepId) return { completionGate: true };
    return basis.ungatedStep === stepId ? {} : undefined;
  },
}));
vi.mock("@/backend/service/agents/AgentPlanRunState", () => ({
  settleDetachedRun: mocks.settle,
}));
vi.mock("@/backend/service/agents/AgentPlanDetachedBlocks", () => ({
  markDetachedCloseoutBlocks: mocks.markBlocks,
}));
vi.mock("@/backend/service/agents/AgentPlanAcceptance", () => ({
  explicitPlanBlocker: (output: string) => output.startsWith("BLOCKED"),
}));
vi.mock("@/backend/agents/AgentPlanInput", () => ({
  readPlanNode: (value: unknown) => value ?? { type: "missing" },
}));
vi.mock("./RunnerPlanCheckpoint", () => ({
  runnerPlanCheckpoint: mocks.checkpoint,
}));

type Input = Parameters<typeof applyRunnerPlanEvent>[0];
type Run = Parameters<typeof applyRunnerPlanEvent>[1];
type Plain = Record<string, unknown>;

const CONNECTION = "conn";
const PLAN = {
  runId: "run-1",
  planId: "plan-1",
  planRevision: 2,
  stepId: "s1",
  attemptId: "a1",
};
const EXECUTION = {
  stepId: "s1",
  attemptId: "a1",
  runId: "run-1",
  target: { kind: "remote", connectionId: CONNECTION },
};
const CONFIRMED = {
  closeout: "confirmed",
  exitCode: 0,
  reason: null,
  output: "done",
};

function cast<T>(value: unknown): T {
  return value as T;
}

function makeStep(over: Plain = {}): Plain {
  return {
    id: "s1",
    status: "running",
    execution: EXECUTION,
    output: null,
    ...over,
  };
}

function makeRun(over: Plain = {}, step: Plain = makeStep()): Plain {
  return {
    id: "run-1",
    planId: "plan-1",
    planRevision: 2,
    status: "running",
    steps: [{ id: "other", status: "running" }, step],
    ...over,
  };
}

function makeSnapshot(over: Plain = {}): Plain {
  return {
    execution: { steps: [EXECUTION] },
    remoteSteps: [{ step: { id: "s1", type: "script" } }],
    ...over,
  };
}

function makeJob(over: Plain = {}): Plain {
  return {
    jobId: "job-1",
    sessionId: "sess-1",
    status: "running",
    plan: PLAN,
    ...over,
  };
}

function apply(
  scenario: {
    readonly job?: Plain;
    readonly result?: Plain;
    readonly hasEvent?: boolean;
    readonly run?: Plain;
    readonly step?: Plain;
    readonly snapshot?: unknown;
    readonly isDetached?: boolean;
  } = {},
): ReturnType<typeof applyRunnerPlanEvent> {
  const event =
    scenario.result || scenario.hasEvent
      ? { type: "event", result: scenario.result }
      : undefined;
  const input: Plain = {
    connectionId: CONNECTION,
    job: makeJob(scenario.job),
    isDetached: scenario.isDetached,
    ...(event ? { event } : {}),
  };
  return applyRunnerPlanEvent(
    cast<Input>(input),
    cast<Run>(scenario.run ?? makeRun({}, scenario.step ?? makeStep())),
    scenario.snapshot ?? makeSnapshot(),
  );
}

function stepOf(applied: ReturnType<typeof applyRunnerPlanEvent>): Plain {
  return cast<Plain>(applied.run.steps.find((entry) => entry.id === "s1"));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.checkpoint.mockReturnValue({ checkpoint: true });
  mocks.markBlocks.mockImplementation((run: unknown) => run);
  mocks.settle.mockImplementation((run: Plain) => ({ ...run, settled: true }));
});

describe("applyRunnerPlanEvent queue pause", () => {
  const pausedJob = { status: "interrupted", pauseRequestedAt: "2026-01-01" };
  const pausedResult = {
    closeout: "confirmed",
    failureCode: "plan_paused_before_launch",
  };

  it("pauses a step that never launched", () => {
    const step = stepOf(apply({ job: pausedJob, result: pausedResult }));

    expect(step).toMatchObject({
      status: "paused",
      cancellation: "not_started",
      error: null,
      remote: { status: "interrupted", closeout: "confirmed" },
    });
  });

  it("cancels in every other combination", () => {
    const variants: Plain[] = [
      { job: { ...pausedJob, pauseRequestedAt: undefined } },
      { job: { ...pausedJob, launch: { id: "l" } } },
      { job: { status: "failed" } },
      { result: { ...pausedResult, failureCode: "other" } },
      { result: { ...pausedResult, closeout: "failed" } },
    ];
    for (const variant of variants) {
      const job = { ...pausedJob, ...cast<Plain>(variant.job) };
      const result = cast<Plain | undefined>(variant.result) ?? pausedResult;
      expect(stepOf(apply({ job, result })).status).not.toBe("paused");
    }
    expect(stepOf(apply({ job: pausedJob })).status).toBe("cancelled");
  });
});

describe("applyRunnerPlanEvent step status and output", () => {
  it("maps job states to step states", () => {
    expect(stepOf(apply({ job: { status: "running" } })).status).toBe(
      "running",
    );
    expect(stepOf(apply({ job: { status: "lost" } })).status).toBe("failed");
    expect(
      stepOf(apply({ job: { status: "failed" }, result: CONFIRMED })).status,
    ).toBe("failed");
    expect(stepOf(apply({ job: { status: "interrupted" } })).status).toBe(
      "cancelled",
    );
  });

  it("picks the output from the result, the previous step or nothing", () => {
    const completed = { status: "completed" };
    expect(stepOf(apply({ job: completed, result: CONFIRMED })).output).toBe(
      "done",
    );
    expect(stepOf(apply({ step: makeStep({ output: "kept" }) })).output).toBe(
      "kept",
    );
    expect(stepOf(apply()).output).toBeNull();
    const silent = {
      status: "completed",
      execution: { hasOutput: false, program: { kind: "model" } },
    };
    expect(stepOf(apply({ job: silent, result: CONFIRMED })).output).toBeNull();
  });

  it("fails a script whose result had to be filtered", () => {
    const job = {
      status: "completed",
      execution: { program: { kind: "script" } },
    };
    const step = stepOf(
      apply({ job, result: { ...CONFIRMED, output: "a SECRET b" } }),
    );

    expect(step).toMatchObject({
      status: "failed",
      error: "plan_script_result_sensitive",
      output: "a [x] b",
    });
  });

  it("turns an explicit blocker of a model into a failed acceptance", () => {
    const model = { program: { kind: "model" } };
    const blocked = stepOf(
      apply({
        job: { status: "completed", execution: model },
        result: { ...CONFIRMED, output: "BLOCKED by x" },
      }),
    );
    expect(blocked).toMatchObject({
      status: "failed",
      error: "plan_acceptance_failed",
    });
    const running = stepOf(
      apply({
        job: { execution: model },
        result: { ...CONFIRMED, output: "BLOCKED" },
      }),
    );
    expect(running).toMatchObject({
      status: "running",
      error: "plan_acceptance_failed",
    });
    const fine = stepOf(
      apply({
        job: { status: "completed", execution: model },
        result: CONFIRMED,
      }),
    );
    expect(fine).toMatchObject({ status: "succeeded", error: null });
  });
});

describe("applyRunnerPlanEvent failure codes", () => {
  const script = { program: { kind: "script" } };
  const failed = (result: Plain, execution?: Plain): unknown =>
    stepOf(
      apply({
        job: { status: "failed", execution },
        result: { closeout: "failed", ...result },
      }),
    ).error;

  it("names lost and interrupted jobs", () => {
    expect(stepOf(apply({ job: { status: "lost" } })).error).toBe(
      "plan_runner_lost",
    );
    expect(stepOf(apply({ job: { status: "interrupted" } })).error).toBe(
      "plan_interrupted",
    );
    const cancelled = apply({
      job: { status: "interrupted", execution: script },
      result: { reason: "cancelled" },
    });
    expect(stepOf(cancelled).error).toBe("plan_script_cancelled");
    const timeout = apply({
      job: { status: "interrupted", execution: script },
      result: { reason: "timeout" },
    });
    expect(stepOf(timeout).error).toBe("plan_interrupted");
    expect(stepOf(apply()).error).toBeNull();
  });

  it("prefers resource errors, then provider codes, then runner reasons", () => {
    expect(failed({ resourceError: "plan_resource_exhausted" })).toBe(
      "plan_resource_exhausted",
    );
    expect(failed({ failureCode: "plan_model_unavailable" })).toBe(
      "plan_model_unavailable",
    );
    const reasons = {
      storage: "plan_runner_storage_failed",
      protocol: "plan_runner_incomplete",
      event_limit: "plan_runner_event_limit",
      result_limit: "plan_runner_result_limit",
      exit: "plan_runner_failed",
    };
    for (const [reason, code] of Object.entries(reasons))
      expect(failed({ reason })).toBe(code);
  });

  it("classifies script failures", () => {
    expect(failed({ reason: "timeout" }, script)).toBe("plan_script_timeout");
    expect(failed({ reason: "spawn" }, script)).toBe("plan_script_spawn");
    expect(failed({ reason: "output_limit" }, script)).toBe(
      "plan_script_output_limit",
    );
    expect(failed({ reason: "exit" }, script)).toBe("plan_script_exit");
    expect(failed({ reason: "exit", signal: "SIGKILL" }, script)).toBe(
      "plan_script_signal",
    );
    expect(failed({ reason: "credentials" }, script)).toBe(
      "plan_runner_failed",
    );
    expect(failed({}, script)).toBe("plan_runner_failed");
  });
});

describe("applyRunnerPlanEvent remote progress", () => {
  it("records launch facts and timing", () => {
    const job = {
      launch: { id: "launch-1" },
      liveHistoryVersion: 1,
      outputJournalVersion: 2,
    };

    const step = stepOf(apply({ job }));

    expect(step.remote).toMatchObject({
      jobId: "job-1",
      sessionId: "sess-1",
      status: "running",
      launchId: "launch-1",
      liveHistoryVersion: 1,
      outputJournalVersion: 2,
      endedAt: null,
      closeout: "pending",
      exitCode: null,
      signal: null,
      reason: null,
      stderr: "",
    });
    expect(cast<Plain>(step.remote).startedAt).toEqual(expect.any(String));
    expect(cast<Plain>(step.remote)).not.toHaveProperty("stdout");
    expect(cast<Plain>(step.remote)).not.toHaveProperty("stderrIsFiltered");
  });

  it("keeps an earlier start and ignores jobs that have not started", () => {
    const kept = stepOf(
      apply({
        job: { launch: { id: "l" } },
        step: makeStep({ remote: { startedAt: "earlier" } }),
      }),
    );
    expect(cast<Plain>(kept.remote).startedAt).toBe("earlier");
    const accepted = stepOf(
      apply({ job: { status: "accepted", launch: { id: "l" } } }),
    );
    expect(cast<Plain>(accepted.remote).startedAt).toBeNull();
    expect(cast<Plain>(stepOf(apply()).remote).startedAt).toBeNull();
  });

  it("copies the runner evidence and filtered streams", () => {
    const evidence = {
      terminal: { sessionId: "t" },
      continuation: { version: 1 },
      storageError: "ENOSPC",
    };
    const job = {
      status: "failed",
      execution: { program: { kind: "script" } },
    };
    const result = {
      ...evidence,
      closeout: "failed",
      output: "out SECRET",
      stderr: "err SECRET",
      exitCode: 3,
      signal: "SIGTERM",
      reason: "exit",
      assetFailure: { code: "asset" },
    };

    const step = stepOf(apply({ job, result }));

    expect(step.remote).toMatchObject({
      ...evidence,
      stdout: "out [x]",
      stdoutIsFiltered: true,
      stderr: "err [x]",
      stderrIsFiltered: true,
      exitCode: 3,
      signal: "SIGTERM",
      reason: "exit",
      closeout: "failed",
    });
    expect(step.assetFailure).toEqual({ code: "asset" });
    const plain = stepOf(
      apply({
        job,
        result: { closeout: "failed", output: null, stderr: "ok" },
      }),
    );
    expect(cast<Plain>(plain.remote)).not.toHaveProperty("stdout");
    expect(cast<Plain>(plain.remote).stderrIsFiltered).toBe(false);
    const previous = stepOf(
      apply({ step: makeStep({ assetFailure: { code: "old" } }) }),
    );
    expect(previous.assetFailure).toEqual({ code: "old" });
  });

  it("distinguishes requested and confirmed cancellation", () => {
    const requested = stepOf(apply({ job: { status: "interrupted" } }));
    expect(requested.cancellation).toBe("requested");
    const confirmed = stepOf(
      apply({
        job: { status: "interrupted" },
        result: { closeout: "confirmed" },
      }),
    );
    expect(confirmed.cancellation).toBe("confirmed");
  });
});

describe("applyRunnerPlanEvent result consumers", () => {
  const cliJob = (over: Plain = {}): Plain => ({
    status: "completed",
    execution: {
      resultPayloadVersion: 1,
      program: { kind: "cli", route: { tool: "codex" } },
      ...over,
    },
  });

  it("requires an updated runner for an unversioned CLI payload", () => {
    const step = stepOf(
      apply({
        job: cliJob({ resultPayloadVersion: undefined }),
        result: CONFIRMED,
      }),
    );

    expect(step).toMatchObject({
      status: "failed",
      error: "plan_runner_payload_update_required",
    });
  });

  it("defers acceptance of a CLI result until the contract is assessed", () => {
    const session = { contract: { id: "c" }, resultCode: 0 };
    const assessable = stepOf(
      apply({ job: cliJob(), result: CONFIRMED, step: makeStep({ session }) }),
    );
    expect(assessable).toMatchObject({
      status: "running",
      error: null,
      session: { resultCode: null },
    });
    const detached = stepOf(
      apply({
        job: cliJob(),
        result: CONFIRMED,
        step: makeStep({ session }),
        isDetached: true,
      }),
    );
    expect(detached).toMatchObject({
      status: "failed",
      error: "plan_acceptance_interrupted",
      session: { resultCode: -1 },
    });
  });

  it("fails a CLI result without a contract", () => {
    const withSession = stepOf(
      apply({
        job: cliJob(),
        result: CONFIRMED,
        step: makeStep({ session: { contract: null } }),
      }),
    );
    expect(withSession).toMatchObject({
      status: "failed",
      error: "plan_acceptance_contract_unavailable",
      session: { resultCode: -1 },
    });
    const bare = stepOf(apply({ job: cliJob(), result: CONFIRMED }));
    expect(bare).toMatchObject({
      status: "failed",
      error: "plan_acceptance_contract_unavailable",
    });
    expect(bare).not.toHaveProperty("session");
    const undefinedContract = stepOf(
      apply({
        job: cliJob(),
        result: CONFIRMED,
        step: makeStep({ session: {} }),
      }),
    );
    expect(undefinedContract.status).toBe("failed");
  });
});

describe("applyRunnerPlanEvent gates, checkpoints and detached runs", () => {
  const completed = { status: "completed" };

  it("holds a gated success until the work check", () => {
    const gated = makeSnapshot({ gatedStep: "s1" });
    const session = { resultCode: 0 };
    const waiting = stepOf(
      apply({
        job: completed,
        result: CONFIRMED,
        snapshot: gated,
        step: makeStep({ session }),
      }),
    );
    expect(waiting).toMatchObject({
      status: "running",
      error: null,
      session: { resultCode: null },
    });
    const detached = stepOf(
      apply({
        job: completed,
        result: CONFIRMED,
        snapshot: gated,
        isDetached: true,
        step: makeStep({ session }),
      }),
    );
    expect(detached).toMatchObject({
      status: "failed",
      error: "plan_work_gate_unavailable",
      session: { resultCode: -1 },
    });
    const bare = stepOf(
      apply({ job: completed, result: CONFIRMED, snapshot: gated }),
    );
    expect(bare.status).toBe("running");
  });

  it("passes ungated successes and records a checkpoint", () => {
    for (const snapshot of [
      makeSnapshot(),
      makeSnapshot({ ungatedStep: "s1" }),
    ]) {
      const applied = apply({ job: completed, result: CONFIRMED, snapshot });
      expect(stepOf(applied).status).toBe("succeeded");
      expect(applied.checkpoint).toEqual({ checkpoint: true });
    }
    expect(mocks.checkpoint).toHaveBeenCalledTimes(2);
    expect(apply().checkpoint).toBeUndefined();
  });

  it("settles a detached run and leaves an owned run to its engine", () => {
    const detached = apply({ isDetached: true });
    expect(detached.run).toMatchObject({ settled: true });
    expect(mocks.markBlocks).toHaveBeenCalledOnce();
    mocks.settle.mockClear();
    expect(apply().run).not.toHaveProperty("settled");
    expect(mocks.settle).not.toHaveBeenCalled();
  });

  it("assesses a succeeded remote script against its pinned node", () => {
    const job = { ...completed, execution: { program: { kind: "script" } } };

    const step = stepOf(apply({ job, result: CONFIRMED }));

    expect(step.error).toBe("assessed");
  });

  it("rejects a succeeded script without a pinned node", () => {
    const job = { ...completed, execution: { program: { kind: "script" } } };
    for (const remoteSteps of [[], "none"])
      expect(() =>
        apply({
          job,
          result: CONFIRMED,
          snapshot: makeSnapshot({ remoteSteps }),
        }),
      ).toThrow("Remote script node missing");
  });
});
