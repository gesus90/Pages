import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { createNodeRun } from "./AgentPlanNodeRun";
import { runPlanNodeAttempts } from "./AgentPlanStepAttempts";
import {
  reattachRunnerStep,
  restoreRunnerSessions,
} from "./AgentPlanRunnerSessions";
import { AgentPlanRunnerDetachedError } from "./AgentPlanRunnerDetach";
import { restoreLocalStepSessions } from "./AgentPlanLocalSessions";
import { planTurnTimeout } from "./AgentPlanTimeout";
import { planPauseGate } from "./AgentPlanPauseGate";
import {
  closePlanSessionGroups,
  retirePlanStepGroup,
} from "./AgentPlanStepSessionCloseout";
import { createPlanSessionObserver } from "./AgentPlanSessionObserver";
import { forgetScriptRunPause } from "./AgentPlanScriptPause";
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

describe("AgentPlanStepRunner restore and closeout", () => {
  it("restores runner and local sessions", async () => {
    const { runner } = runnerOf();
    const save = vi.fn();
    vi.mocked(restoreRunnerSessions).mockImplementation(
      async (first, second, options) => {
        options.observer(nodeOf() as never);
      },
    );
    vi.mocked(restoreLocalStepSessions).mockImplementation(
      async (first, second, options) => {
        options.observer(nodeOf() as never);
        options.offer(nodeOf() as never, "key", double({}));
      },
    );

    await runner.restore(double({}), double({}), save);
    await runner.restore(double({}), double({}), save, {
      instruction: vi.fn() as never,
    });

    expect(restoreLocalStepSessions).toHaveBeenCalledWith(
      {},
      {},
      expect.objectContaining({ save }),
    );
  });

  it("forgets the shared inputs of a run", async () => {
    const { runner, dependencies } = runnerOf();
    const grouped = (id: string, group = "g"): TestNode =>
      nodeOf({
        run: { id, planId: "plan", userId: "u", steps: [] },
        step: { step: { id: "s" }, groupId: group },
      });
    await runWith(runner, grouped("run"));
    await runWith(runner, grouped("run", "other"));
    await runWith(runner, grouped("run2"));
    expect(dependencies.start.prepareGroup).toHaveBeenCalledTimes(3);

    runner.revise("run");
    await runWith(runner, grouped("run"));
    await runWith(runner, grouped("run2"));

    expect(dependencies.start.prepareGroup).toHaveBeenCalledTimes(4);
  });
});

describe("AgentPlanStepRunner saving", () => {
  it("saves what the closeout and the observer report", async () => {
    const { runner } = runnerOf();
    const node = nodeOf({ record: { id: 1 }, retry: { attempts: 1 } });
    vi.mocked(closePlanSessionGroups).mockImplementation(async (target) => {
      await target.complete(double(node), double({ closeout: "confirmed" }));
      return [];
    });
    vi.mocked(createPlanSessionObserver).mockImplementation((subject, save) => {
      void save(double({ endedAt: "t" }));
      return double({});
    });
    vi.mocked(reattachRunnerStep).mockImplementation((subject, options) => {
      options.observer(subject);
      return Promise.resolve({});
    });

    await runner.closeGroups("run");
    await runWith(runner, node);

    expect(node.control.save).toHaveBeenCalledWith(
      expect.objectContaining({ closeout: "confirmed" }),
    );
    expect(node.control.save).toHaveBeenCalledWith(
      expect.objectContaining({ endedAt: "t", retry: { attempts: 1 } }),
    );
  });

  it("saves nothing for a node without a record", async () => {
    const { runner } = runnerOf();
    const node = nodeOf();
    vi.mocked(createPlanSessionObserver).mockImplementation((subject, save) => {
      void save(double({ endedAt: "t" }));
      return double({});
    });
    vi.mocked(reattachRunnerStep).mockImplementation((subject, options) => {
      options.observer(subject);
      return Promise.resolve({});
    });

    await runWith(runner, node);

    expect(node.control.save).not.toHaveBeenCalled();
  });

  it("closes the groups of a run", async () => {
    const { runner } = runnerOf();

    await runner.closeGroups("run", "group");

    expect(closePlanSessionGroups).toHaveBeenCalledWith(
      expect.objectContaining({
        groups: expect.any(Object) as object,
      }) as object,
      "run",
      "group",
    );
  });

  it("finishes a run and forgets its pause", async () => {
    const { runner, dependencies } = runnerOf();

    await runner.finishPlanRun("run", "succeeded");
    expect(dependencies.access.revoke).not.toHaveBeenCalled();
    await runner.finishPlanRun("run", "cancelled");

    expect(dependencies.access.revoke).toHaveBeenCalledWith("run", null);
    expect(dependencies.execution.finishPlanRun).toHaveBeenCalledWith(
      "run",
      "cancelled",
    );
    expect(forgetScriptRunPause).toHaveBeenCalledTimes(2);
  });

  it("forgets the pause even when the execution cannot finish", async () => {
    const { runner, dependencies } = runnerOf();
    dependencies.execution.finishPlanRun.mockRejectedValue(new Error("x"));

    await expect(runner.finishPlanRun("run", "failed")).rejects.toThrow("x");
    expect(forgetScriptRunPause).toHaveBeenCalledWith("run");

    const bare = runnerOf({ execution: { run: vi.fn() } });
    await expect(
      bare.runner.finishPlanRun("run", "failed"),
    ).resolves.toBeUndefined();
  });
});

describe("AgentPlanStepRunner pausing and failing", () => {
  function pause(
    node: TestNode,
    retained?: string,
  ): { result: Promise<Partial<AgentPlanStepResult>>; dependencies: Doubles } {
    const { runner, dependencies } = runnerOf();
    groupMocks.instanceId.mockReturnValue(retained);
    vi.mocked(runPlanNodeAttempts).mockImplementation(
      async (subject, options) => options.paused(),
    );
    return { result: runWith(runner, node), dependencies };
  }

  it("revokes the access of a paused node that holds a record", async () => {
    const { result, dependencies } = pause(nodeOf({ record: { id: 1 } }));

    expect(await result).toEqual({
      status: "paused",
      session: null,
      error: null,
    });
    expect(dependencies.access.revoke).toHaveBeenCalledWith("run", "s");
  });

  it("keeps the retry record and the access of a retained group", async () => {
    groupMocks.reserve.mockReturnValue({ ready: "r", release: vi.fn() });
    const { result, dependencies } = pause(
      nodeOf({ record: { id: 1 }, retry: { r: 1 }, sessionGroup: "g" }),
      "instance",
    );

    expect(await result).toMatchObject({ session: { id: 1 } });
    expect(dependencies.access.revoke).not.toHaveBeenCalled();
  });

  it("revokes the group access of a group without a retained session", async () => {
    groupMocks.reserve.mockReturnValue({ ready: "r", release: vi.fn() });
    const { result, dependencies } = pause(
      nodeOf({ record: { id: 1 }, sessionGroup: "g" }),
    );
    await result;

    expect(dependencies.access.revoke).toHaveBeenCalledWith("run", "g");
  });

  it("does not revoke without a record", async () => {
    const { result, dependencies } = pause(nodeOf());
    await result;

    expect(dependencies.access.revoke).not.toHaveBeenCalled();
  });

  it("closes an unstarted runner record before it fails", async () => {
    const { runner } = runnerOf();
    const node = nodeOf({ record: { runnerOwned: true, startedAt: null } });
    vi.mocked(runPlanNodeAttempts).mockImplementation(
      async (subject, options) => options.failure(new Error("x")),
    );

    await runWith(runner, node);

    expect(node.control.save).toHaveBeenCalledWith(
      expect.objectContaining({ closeout: "not_needed" }),
    );
  });

  it("leaves a started or dispatched record alone and rethrows a detach", async () => {
    const { runner } = runnerOf();
    for (const record of [
      { runnerOwned: false, startedAt: null },
      { runnerOwned: true, runnerJob: { jobId: "j" }, startedAt: null },
      { runnerOwned: true, startedAt: "t" },
      undefined,
    ]) {
      const node = nodeOf({ record });
      vi.mocked(runPlanNodeAttempts).mockImplementation(
        async (subject, options) => options.failure(new Error("x")),
      );
      await runWith(runner, node);
      expect(node.control.save).not.toHaveBeenCalled();
    }

    const reason = new AgentPlanRunnerDetachedError();
    const detached = nodeOf({
      control: { ...nodeOf().control, signal: abortedWith(reason) },
    });
    await expect(runWith(runner, detached)).rejects.toBe(reason);
  });
});

describe("AgentPlanStepRunner group retirement", () => {
  it("retires a group session in the background and logs a failure", async () => {
    const { runner } = runnerOf();
    groupMocks.reserve.mockReturnValue({ ready: "r", release: vi.fn() });
    const error = new Error("retire");
    vi.mocked(retirePlanStepGroup).mockRejectedValueOnce(error);
    vi.mocked(createPlanSessionObserver).mockReturnValue(
      double({ base: true }),
    );
    vi.mocked(reattachRunnerStep).mockImplementation((node, deps) => {
      const observer = deps.observer(node) as unknown as {
        retired: (closed: object, reason: string) => void;
      };
      observer.retired({}, "reason");
      return Promise.resolve({});
    });

    await runWith(runner, nodeOf({ sessionGroup: "g", record: {} }));
    await new Promise((resolve) => setImmediate(resolve));

    expect(retirePlanStepGroup).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ sessionGroup: "g" }),
      {},
      "reason",
    );
    expect(logCaughtError).toHaveBeenCalledWith("AgentPlanStepRunner", error);
  });
});
