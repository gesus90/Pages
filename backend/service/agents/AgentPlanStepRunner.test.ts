import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanPausedError } from "@/backend/error/AgentPlanPausedError";
import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";
import { logCaughtError } from "@/backend/logging/Logger";

import { createNodeRun } from "./AgentPlanNodeRun";
import { runPlanNodeAttempts } from "./AgentPlanStepAttempts";
import { reattachRunnerStep } from "./AgentPlanRunnerSessions";
import { AgentPlanRunnerDetachedError } from "./AgentPlanRunnerDetach";
import { reattachLocalStep } from "./AgentPlanLocalSessions";
import { planTurnTimeout } from "./AgentPlanTimeout";
import { planPauseGate } from "./AgentPlanPauseGate";
import { withGroupIterationInputs } from "./AgentPlanGroupParameters";
import { cleanupFinishedStepTemporaryDirectory } from "./AgentPlanTemporaryCleanup";
import { failPlanStepNode } from "./AgentPlanStepSessionCloseout";
import { createPlanSessionObserver } from "./AgentPlanSessionObserver";
import { waitForTurn } from "./AgentPlanTurn";
import { AgentPlanStepRunner } from "./AgentPlanStepRunner";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { Mock } from "vitest";

/** Stands in for a collaborator of any type in a test. */
function double(value: object): never {
  return value as never;
}

const groupMocks = vi.hoisted(() => ({
  reserve: vi.fn(),
  instanceId: vi.fn(),
  mcp: vi.fn(),
  turn: vi.fn(),
  open: vi.fn(async () => {}),
  reportArguments: [] as unknown[][],
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentPlanRunnerSessions", () => ({
  reattachRunnerStep: vi.fn(() => null),
  restoreRunnerSessions: vi.fn(async () => {}),
}));
vi.mock("./AgentPlanTimeout", () => ({ planTurnTimeout: vi.fn() }));
vi.mock("./AgentPlanTurnControl", () => ({
  planStepProgress: vi.fn(() => "progress"),
}));
vi.mock("./AgentPlanPauseGate", () => ({ planPauseGate: vi.fn() }));
vi.mock("./AgentPlanGroupParameters", () => ({
  withGroupIterationInputs: vi.fn((step: object, node: object) => ({
    ...step,
    ...node,
    merged: true,
  })),
}));
vi.mock("./AgentPlanTemporaryCleanup", () => ({
  cleanupFinishedStepTemporaryDirectory: vi.fn(async () => {}),
}));
vi.mock("./AgentPlanSessionCloseout", () => ({
  finishStartedPlanSession: vi.fn((second: unknown, finish: () => unknown) =>
    finish(),
  ),
  planSessionCloseoutFailure: vi.fn(() => null),
}));
vi.mock("./AgentPlanRetainedSessions", () => ({
  retainPlanSession: vi.fn(() => false),
}));
vi.mock("./AgentPlanStepFailure", () => ({
  apiBusinessResult: vi.fn(() => ({ status: "succeeded", output: "answer" })),
  planAcceptanceOutcome: vi.fn(() => ({ failure: null })),
  planNodeFailureResult: vi.fn(async () => ({ status: "failed" })),
}));
vi.mock("./AgentPlanLocalSessions", () => ({
  reattachLocalStep: vi.fn(() => null),
  restoreLocalStepSessions: vi.fn(async () => {}),
}));
vi.mock("./AgentPlanSessionObserver", () => ({
  createPlanSessionObserver: vi.fn(() => ({ observer: true })),
}));
vi.mock("./AgentPlanStepDispatch", () => ({
  guardPlanStepStart: vi.fn((subject: unknown, prepared: unknown) => prepared),
}));
vi.mock("./AgentPlanStepSessionCloseout", () => ({
  closePlanSessionGroups: vi.fn(async () => {}),
  closePlanStepSession: vi.fn(async () => ({
    closed: { closeout: "confirmed" },
  })),
  failPlanStepNode: vi.fn(async () => ({ status: "failed", error: "x" })),
  retirePlanStepGroup: vi.fn(async () => {}),
}));
vi.mock("./AgentPlanTurn", () => ({ waitForTurn: vi.fn(async () => {}) }));
vi.mock("./AgentPlanGroupInstructions", () => ({
  offerGroupInstructions: vi.fn(),
  offerTurnInput: vi.fn(),
}));
vi.mock("./AgentPlanSharedSessionLink", () => ({
  planSharedSessionLink: vi.fn(() => ({ linked: true })),
}));
vi.mock("./AgentPlanNodeRun", () => ({ createNodeRun: vi.fn() }));
vi.mock("./branching/AgentPlanEventSession", () => ({
  openEventTurn: vi.fn(async () => {}),
}));
vi.mock("./AgentPlanGroupSessions", () => ({
  AgentPlanGroupSessions: class {
    public reserve = groupMocks.reserve;
    public instanceId = groupMocks.instanceId;
    public mcp = groupMocks.mcp;
    public turn = groupMocks.turn;
  },
}));
vi.mock("./AgentPlanTurnReports", () => ({
  AgentPlanTurnReports: class {
    public open = groupMocks.open;
    public constructor(...args: unknown[]) {
      groupMocks.reportArguments.push(args);
    }
  },
}));
vi.mock("./AgentPlanScriptPause", () => ({ forgetScriptRunPause: vi.fn() }));
vi.mock("./AgentPlanTodoContinuation", () => ({ runPlanTodoTurns: vi.fn() }));
vi.mock("./AgentPlanSessionContract", () => ({
  buildSessionContract: vi.fn(),
  initializeSessionTodos: vi.fn(
    async (subject: unknown, contract: unknown) => contract,
  ),
}));
vi.mock("./AgentPlanSessionPrompt", () => ({
  buildPlanSessionInput: vi.fn(),
  planRequestPrompt: vi.fn(() => "prompt"),
  planRetryGroupResume: vi.fn(() => "resume"),
}));
vi.mock("./AgentPlanStepAttempts", () => ({
  runPlanNodeAttempts: vi.fn(
    async (subject: unknown, options: { execute: () => unknown }) =>
      options.execute(),
  ),
}));
vi.mock("./AgentPlanSessionRecords", () => ({
  createSessionRecord: vi.fn((input: object) => ({ ...input, created: true })),
  initialStepAttemptId: vi.fn(() => undefined),
  closedSessionChanges: vi.fn(() => ({ closed: true })),
  isConfirmedPlanCancellation: vi.fn(() => false),
  recordUsesMcp: vi.fn(() => true),
}));
vi.mock("./stack/AgentPlanStackInputs", () => ({
  planStackNodeInput: vi.fn(async (node: { step: unknown }) => node.step),
}));

interface TestNode {
  run: object;
  snapshot: { runnerProtocolVersion: number; steps: object[] };
  step: { step: { id: string; completion?: string }; groupId?: string };
  control: {
    signal: AbortSignal;
    save: ReturnType<typeof vi.fn>;
    awaitDispatch?: () => void;
  };
  record?: object;
  retry?: object;
  sessionGroup?: string;
}

const prepared = {
  input: { agent: { connection: { provider: "openai" } }, directory: "dir" },
  options: { timeoutMinutes: 2 },
};

function nodeOf(overrides: Partial<TestNode> = {}): TestNode {
  return {
    run: { id: "run", planId: "plan", userId: "user", steps: [] },
    snapshot: {
      runnerProtocolVersion: 2,
      steps: [{ step: { id: "s" }, snapshot: true }],
    },
    step: { step: { id: "s" } },
    control: {
      signal: new AbortController().signal,
      save: vi.fn(async () => {}),
    },
    ...overrides,
  };
}

type Doubles = Record<string, Record<string, Mock>>;

function dependenciesOf(overrides: object = {}): Doubles {
  return {
    start: {
      prepare: vi.fn(async () => prepared),
      prepareGroup: vi.fn(async () => nodeOf().snapshot),
    },
    execution: {
      run: vi.fn(async () => "answer"),
      open: vi.fn(),
      finishPlanRun: vi.fn(async () => {}),
    },
    tasks: {},
    access: { grant: vi.fn(), revoke: vi.fn(async () => {}) },
    stepReports: {},
    stepProgress: { current: vi.fn() },
    archive: { input: vi.fn(async () => {}) },
    localSessions: {},
    ...overrides,
  };
}

interface Harness {
  readonly dependencies: Doubles;
  readonly runner: AgentPlanStepRunner;
}

function runnerOf(overrides: object = {}): Harness {
  const dependencies = dependenciesOf(overrides);
  return {
    dependencies,
    runner: new AgentPlanStepRunner(dependencies as never),
  };
}

function runWith(
  runner: AgentPlanStepRunner,
  node: TestNode,
): Promise<Partial<AgentPlanStepResult>> {
  vi.mocked(createNodeRun).mockReturnValue(node as never);
  return runner.run(
    node.run as AgentPlanRun,
    double({}),
    double({}),
    node.control as never,
  );
}

function abortedWith(reason: unknown): AbortSignal {
  const controller = new AbortController();
  controller.abort(reason);
  return controller.signal;
}

beforeEach(() => {
  vi.resetAllMocks();
  groupMocks.reportArguments.length = 0;
  groupMocks.instanceId.mockReturnValue(undefined);
  vi.mocked(planTurnTimeout).mockImplementation((first, second, signal) => ({
    signal,
    dispose: vi.fn(),
  }));
  vi.mocked(planPauseGate).mockReturnValue(
    double({ wait: vi.fn(async () => {}) }),
  );
});

describe("AgentPlanStepRunner construction", () => {
  it("binds the current progress reader of the step progress", () => {
    const { dependencies } = runnerOf();

    const reader = groupMocks.reportArguments[0]?.[2] as {
      current: () => void;
    };
    reader.current();

    expect(dependencies.stepProgress.current).toHaveBeenCalled();
  });

  it("passes no reader without current progress", () => {
    runnerOf({ stepProgress: { find: vi.fn() } });
    runnerOf({ stepProgress: undefined });

    expect(groupMocks.reportArguments.map((args) => args[2])).toEqual([
      undefined,
      undefined,
    ]);
  });
});

describe("AgentPlanStepRunner run", () => {
  it("returns the result of a reattached runner step once", async () => {
    const { runner, dependencies } = runnerOf();
    const node = nodeOf({
      control: { ...nodeOf().control, awaitDispatch: vi.fn() },
    });
    vi.mocked(reattachRunnerStep).mockImplementation(
      (subject, options, finish) => {
        options.observer(double({}));
        void finish(double({}), double({}), double({}));
        return Promise.resolve({ status: "succeeded" }) as never;
      },
    );
    vi.mocked(runPlanNodeAttempts).mockImplementation(
      async (subject, options) => {
        const first = await options.execute(double({}));
        const second = await options.execute(double({}));
        return double({ first, second });
      },
    );

    const result = await runWith(runner, node);

    expect(node.control.awaitDispatch).toHaveBeenCalled();
    expect(result).toMatchObject({ first: { status: "succeeded" } });
    expect(reattachRunnerStep).toHaveBeenCalledTimes(1);
    expect(reattachLocalStep).not.toHaveBeenCalled();
    expect(dependencies.execution.run).toHaveBeenCalledTimes(1);
    expect(createPlanSessionObserver).toHaveBeenCalled();
  });

  it("falls back to a reattached local step", async () => {
    const { runner } = runnerOf();
    vi.mocked(reattachLocalStep).mockImplementation((subject, options) => {
      options.observer(double({}));
      void options.finish(double({}), double({}), double({}));
      return Promise.resolve({ status: "paused" }) as never;
    });

    expect(await runWith(runner, nodeOf())).toEqual({ status: "paused" });
  });

  it("executes the node when nothing can be reattached", async () => {
    const { runner, dependencies } = runnerOf();

    const result = await runWith(runner, nodeOf());

    expect(result).toMatchObject({ status: "succeeded", output: "answer" });
    expect(dependencies.execution.run).toHaveBeenCalled();
    expect(cleanupFinishedStepTemporaryDirectory).toHaveBeenCalled();
  });

  it("hands the attempt callbacks the failure, pause and save paths", async () => {
    const { runner } = runnerOf();
    const node = nodeOf({ record: { instanceId: "i" } });
    vi.mocked(runPlanNodeAttempts).mockImplementation(
      async (subject, options) =>
        double({
          failure: await options.failure(new Error("x")),
          paused: await options.paused(),
          saved: await options.save(double({ closeout: "confirmed" })),
        }),
    );

    const result = (await runWith(runner, node)) as unknown as Record<
      string,
      unknown
    >;

    expect(result.failure).toEqual({ status: "failed", error: "x" });
    expect(result.paused).toMatchObject({ status: "paused" });
    expect(node.control.save).toHaveBeenCalledWith({
      instanceId: "i",
      closeout: "confirmed",
    });
  });

  it("waits for its turn in a session group and releases the place", async () => {
    const { runner } = runnerOf();
    const release = vi.fn();
    groupMocks.reserve.mockReturnValue({ ready: "ready", release });
    const node = nodeOf({ sessionGroup: "group" });

    await runWith(runner, node);

    expect(groupMocks.reserve).toHaveBeenCalledWith("run/group");
    expect(waitForTurn).toHaveBeenCalledWith("ready", node.control.signal);
    expect(release).toHaveBeenCalled();
  });
});

describe("AgentPlanStepRunner run failures", () => {
  it("rethrows a detach", async () => {
    const { runner } = runnerOf();
    const reason = new AgentPlanRunnerDetachedError();
    const node = nodeOf({
      control: { ...nodeOf().control, signal: abortedWith(reason) },
    });
    vi.mocked(runPlanNodeAttempts).mockRejectedValue(new Error("x"));

    await expect(runWith(runner, node)).rejects.toBe(reason);
    expect(cleanupFinishedStepTemporaryDirectory).toHaveBeenCalledWith(
      expect.anything(),
      reason,
    );
  });

  it("pauses a step that was paused before it started", async () => {
    const { runner } = runnerOf();
    const node = nodeOf({
      control: {
        ...nodeOf().control,
        signal: abortedWith(new AgentPlanPausedError()),
      },
    });
    const error = new Error("paused");
    vi.mocked(runPlanNodeAttempts).mockRejectedValue(error);

    expect(await runWith(runner, node)).toMatchObject({ status: "paused" });
    expect(logCaughtError).toHaveBeenCalledWith("AgentPlanStepRunner", error);
  });

  it("fails a step whose attempts throw", async () => {
    const { runner } = runnerOf();
    vi.mocked(runPlanNodeAttempts).mockRejectedValue(new Error("x"));

    expect(await runWith(runner, nodeOf())).toEqual({
      status: "failed",
      error: "x",
    });
  });
});

describe("AgentPlanStepRunner execute", () => {
  it("cancels when the signal aborted during preparation", async () => {
    const { runner } = runnerOf();
    vi.mocked(runPlanNodeAttempts).mockImplementation(
      async (subject, options) => options.execute(double({})),
    );
    const node = nodeOf({
      control: { ...nodeOf().control, signal: abortedWith("stop") },
    });

    await runWith(runner, node);

    expect(failPlanStepNode).toHaveBeenCalledWith(
      expect.anything(),
      node,
      expect.any(AgentPlanCancelledError),
    );
  });

  it("uses no turn limit for runner protocol 1 and for codex", async () => {
    const { runner, dependencies } = runnerOf();
    await runWith(
      runner,
      nodeOf({ snapshot: { runnerProtocolVersion: 1, steps: [] } }),
    );
    dependencies.start.prepare.mockResolvedValueOnce(
      double({
        ...prepared,
        input: {
          ...prepared.input,
          agent: { connection: { provider: "codex_cli" } },
        },
      }),
    );
    await runWith(runner, nodeOf());
    await runWith(runner, nodeOf());

    expect(
      vi.mocked(planTurnTimeout).mock.calls.map((call) => call[1]),
    ).toEqual([0, 0, 120_000]);
  });

  it("disposes the timeout when the step fails", async () => {
    const { runner, dependencies } = runnerOf();
    const dispose = vi.fn();
    vi.mocked(planTurnTimeout).mockReturnValue(
      double({ signal: new AbortController().signal, dispose }),
    );
    dependencies.execution.run.mockRejectedValue(new Error("x"));

    await runWith(runner, nodeOf());

    expect(dispose).toHaveBeenCalled();
  });

  it("prepares the shared inputs of a group once per run and group", async () => {
    const { runner, dependencies } = runnerOf();
    const node = (): TestNode =>
      nodeOf({ step: { step: { id: "s" }, groupId: "g" } });

    await runWith(runner, node());
    await runWith(runner, node());

    expect(dependencies.start.prepareGroup).toHaveBeenCalledTimes(1);
    expect(withGroupIterationInputs).toHaveBeenCalledTimes(2);
  });

  it("refuses a group without shared-input support or a missing step", async () => {
    const unsupported = runnerOf({
      start: { prepare: vi.fn(async () => prepared) },
    });
    await runWith(
      unsupported.runner,
      nodeOf({ step: { step: { id: "s" }, groupId: "g" } }),
    );
    expect(failPlanStepNode).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      new AgentError("plan_group_session_unsupported"),
    );

    const { runner } = runnerOf();
    await runWith(
      runner,
      nodeOf({ step: { step: { id: "missing" }, groupId: "g" } }),
    );
    expect(failPlanStepNode).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      new AgentError("plan_binding_invalid"),
    );
  });
});
