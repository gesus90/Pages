import { createHash } from "node:crypto";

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

describe("applyRunnerPlanEvent identity checks", () => {
  it("rejects a job whose binding does not match the run", () => {
    expect(() => apply({ job: { plan: undefined } })).toThrow(
      "Runner plan identity mismatch",
    );
    for (const plan of [
      { ...PLAN, runId: "x" },
      { ...PLAN, planId: "x" },
      { ...PLAN, planRevision: 9 },
    ])
      expect(() => apply({ job: { plan } })).toThrow(
        "Runner plan identity mismatch",
      );
  });

  it("rejects a snapshot without step executions", () => {
    expect(() => apply({ snapshot: {} })).toThrow(
      "Runner snapshot identity missing",
    );
    expect(() => apply({ snapshot: "text" })).toThrow(
      "Runner snapshot identity missing",
    );
  });

  it("acknowledges facts of a step the snapshot or run does not know", () => {
    const unknownExecution = makeSnapshot({ execution: { steps: [] } });
    expect(apply({ snapshot: unknownExecution }).isSettled).toBe(true);
    const unknownStep = makeRun({ steps: [] });
    expect(apply({ run: unknownStep }).isSettled).toBe(true);
    const otherAttempt = makeSnapshot({
      execution: { steps: [{ ...EXECUTION, attemptId: "a2" }] },
    });
    expect(apply({ snapshot: otherAttempt }).isSettled).toBe(true);
  });

  it("rejects an attempt that differs from the pinned execution", () => {
    const mismatches: Plain[] = [
      { ...EXECUTION, target: { kind: "local" } },
      { ...EXECUTION, target: { kind: "remote", connectionId: "other" } },
      { ...EXECUTION, runId: "other" },
      { ...EXECUTION, extra: true },
    ];
    for (const execution of mismatches)
      expect(() =>
        apply({
          snapshot: makeSnapshot({ execution: { steps: [execution] } }),
        }),
      ).toThrow("Runner attempt mismatch");
  });
});

describe("applyRunnerPlanEvent admission", () => {
  it("keeps settled work unchanged", () => {
    expect(apply({ run: makeRun({ status: "succeeded" }) }).isSettled).toBe(
      true,
    );
    expect(
      apply({
        run: makeRun({ status: "failed" }, makeStep({ status: "failed" })),
      }).isSettled,
    ).toBe(true);
    expect(apply({ step: makeStep({ status: "succeeded" }) }).isSettled).toBe(
      true,
    );
  });

  it("still takes progress of a running step after the run ended, and of a waiting step", () => {
    const ended = apply({
      run: makeRun({ status: "failed" }),
      job: { status: "running" },
    });
    expect(ended.isSettled).toBeUndefined();
    expect(
      stepOf(apply({ step: makeStep({ status: "waiting" }) })).status,
    ).toBe("running");
  });

  it("leaves a queued job without effect", () => {
    const run = makeRun();
    const applied = applyRunnerPlanEvent(
      cast<Input>({
        connectionId: CONNECTION,
        job: makeJob({ status: "queued" }),
        event: { type: "event" },
      }),
      cast<Run>(run),
      makeSnapshot(),
    );
    expect(applied.run).toBe(run);
  });
});

describe("applyRunnerPlanEvent completion evidence", () => {
  const queued = (over: Plain, hasEvent: boolean, result?: Plain): void => {
    apply({ job: { status: "queued", ...over }, hasEvent, result });
  };

  it("requires an unlaunched event for a queued job", () => {
    const message = "Runner queue status requires an unlaunched event";
    expect(() => queued({}, false)).toThrow(message);
    expect(() => queued({}, true, CONFIRMED)).toThrow(message);
    expect(() => queued({ launch: { id: "l" } }, true)).toThrow(message);
  });

  it("requires a result for a finished job", () => {
    for (const status of ["completed", "failed"])
      expect(() => apply({ job: { status }, hasEvent: true })).toThrow(
        "Runner completion evidence required",
      );
  });

  it("requires confirmed cleanup and a successful exit", () => {
    const completed = { status: "completed" };
    expect(() =>
      apply({ job: completed, result: { ...CONFIRMED, closeout: "failed" } }),
    ).toThrow("Runner completion requires confirmed cleanup");
    const withExecution = {
      status: "completed",
      execution: { program: { kind: "script" } },
    };
    for (const result of [
      { ...CONFIRMED, exitCode: 1 },
      { ...CONFIRMED, reason: "exit" },
    ])
      expect(() => apply({ job: withExecution, result })).toThrow(
        "Runner successful exit evidence required",
      );
    expect(
      stepOf(apply({ job: withExecution, result: CONFIRMED })).status,
    ).toBe("succeeded");
  });
});

describe("applyRunnerPlanEvent native terminal evidence", () => {
  const digest = createHash("sha256").update("done").digest("hex");
  const terminal = {
    status: "completed",
    sessionId: "native",
    provider: "codex",
    answerDigest: digest,
  };
  const job = {
    status: "completed",
    outputJournalVersion: 2,
    execution: {
      resultPayloadVersion: 1,
      program: { kind: "cli", route: { tool: "codex" } },
    },
  };

  it("rejects every deviation from the pinned terminal receipt", () => {
    const deviations: Plain[] = [
      {},
      { terminal: { ...terminal, status: "failed" } },
      { terminal: { ...terminal, sessionId: null } },
      { terminal: { ...terminal, provider: "claude" } },
      { terminal: { ...terminal, answerDigest: "0" } },
    ];
    for (const deviation of deviations)
      expect(() =>
        apply({ job, result: { ...CONFIRMED, ...deviation } }),
      ).toThrow("Runner native terminal evidence required");
  });

  it("accepts a matching receipt and an output-less result", () => {
    const withTerminal = { ...CONFIRMED, terminal };
    expect(apply({ job, result: withTerminal }).run).toBeDefined();
    const emptyDigest = createHash("sha256").update("").digest("hex");
    const silent = {
      ...CONFIRMED,
      output: undefined,
      terminal: { ...terminal, answerDigest: emptyDigest },
    };
    expect(apply({ job, result: silent }).run).toBeDefined();
  });

  it("does not check other jobs", () => {
    const script = { ...job, execution: { program: { kind: "script" } } };
    expect(apply({ job: script, result: CONFIRMED }).run).toBeDefined();
    const legacy = { ...job, outputJournalVersion: undefined };
    expect(apply({ job: legacy, result: CONFIRMED }).run).toBeDefined();
  });
});
