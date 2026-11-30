import { beforeEach, describe, expect, it, vi } from "vitest";

import { createNodeRun } from "./AgentPlanNodeRun";
import { reattachRunnerStep } from "./AgentPlanRunnerSessions";
import { planTurnTimeout } from "./AgentPlanTimeout";
import { planPauseGate } from "./AgentPlanPauseGate";
import { runPlanTodoTurns } from "./AgentPlanTodoContinuation";
import { buildSessionContract } from "./AgentPlanSessionContract";
import { buildPlanSessionInput } from "./AgentPlanSessionPrompt";
import {
  planAcceptanceOutcome,
  planNodeFailureResult,
} from "./AgentPlanStepFailure";
import { closePlanStepSession } from "./AgentPlanStepSessionCloseout";
import { planSessionCloseoutFailure } from "./AgentPlanSessionCloseout";
import { retainPlanSession } from "./AgentPlanRetainedSessions";
import {
  isConfirmedPlanCancellation,
  recordUsesMcp,
} from "./AgentPlanSessionRecords";
import {
  offerGroupInstructions,
  offerTurnInput,
} from "./AgentPlanGroupInstructions";
import { openEventTurn } from "./branching/AgentPlanEventSession";
import { restoreLocalStepSessions } from "./AgentPlanLocalSessions";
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
    claimStart?: () => void;
  };
  hasStarted?: boolean;
  todoReturns?: number;
  record?: object;
  retry?: object;
  sessionGroup?: string;
}

const plainPrepared = {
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
      prepare: vi.fn(async () => plainPrepared),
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

const acpPrepared = {
  input: {
    agent: { connection: { provider: "claude_code" } },
    directory: "dir",
  },
  options: { timeoutMinutes: 2 },
};

function acpHarness(
  prepared: object = acpPrepared,
  overrides: object = {},
): Harness {
  const harness = runnerOf({
    start: {
      prepare: vi.fn(async () => prepared),
      prepareGroup: vi.fn(async () => nodeOf().snapshot),
    },
    ...overrides,
  });
  harness.dependencies.access.grant.mockResolvedValue("mcp");
  return harness;
}

function fakeSession(): object {
  return { turn: "turn" };
}

beforeEach(() => {
  vi.resetAllMocks();
  groupMocks.reportArguments.length = 0;
  groupMocks.instanceId.mockReturnValue(undefined);
  vi.mocked(planTurnTimeout).mockImplementation((run, delay, signal) => ({
    signal,
    dispose: vi.fn(),
  }));
  vi.mocked(planPauseGate).mockReturnValue(
    double({ wait: vi.fn(async () => {}) }),
  );
  vi.mocked(buildSessionContract).mockResolvedValue(
    double({
      reach: "tickets",
      instruction: "instruction",
      contract: { tickets: [] },
    }),
  );
  vi.mocked(buildPlanSessionInput).mockResolvedValue(double({ input: true }));
  vi.mocked(runPlanTodoTurns).mockResolvedValue(
    double({ assessed: { acceptance: "accepted" }, output: "out", turn: {} }),
  );
});

describe("AgentPlanStepRunner group sessions", () => {
  const grouped = (): TestNode =>
    nodeOf({
      sessionGroup: "group",
      hasStarted: true,
      todoReturns: 2,
      step: { step: { id: "s" }, groupId: "group" },
    });

  it("continues a retained group session through the group queue", async () => {
    const sessions = { listen: vi.fn(), offer: vi.fn() };
    const { runner, dependencies } = acpHarness(acpPrepared, { sessions });
    groupMocks.reserve.mockReturnValue({ ready: "ready", release: vi.fn() });
    groupMocks.instanceId.mockReturnValue("shared");
    groupMocks.mcp.mockReturnValue("shared-mcp");
    groupMocks.turn.mockResolvedValue(fakeSession());

    const gnode = grouped();
    const result = await runWith(runner, gnode);

    expect(result).toMatchObject({ status: "succeeded" });
    expect(dependencies.access.grant).not.toHaveBeenCalled();
    expect(groupMocks.turn).toHaveBeenCalledWith(
      expect.objectContaining({ key: "run/group" }),
      "resume",
    );
    expect(offerGroupInstructions).toHaveBeenCalledWith(
      expect.objectContaining({ key: "run/group", sessions }),
    );
    expect(openEventTurn).toHaveBeenCalled();
  });

  it("grants unlimited access to a new group session and skips reports without MCP", async () => {
    const { runner, dependencies } = acpHarness();
    dependencies.access.grant.mockResolvedValue(null);
    groupMocks.reserve.mockReturnValue({ ready: "ready", release: vi.fn() });
    groupMocks.turn.mockResolvedValue(fakeSession());

    await runWith(runner, grouped());

    expect(dependencies.access.grant).toHaveBeenCalledWith(
      expect.objectContaining({ stepId: "group", lifetimeMs: 0 }),
    );
    expect(groupMocks.open).not.toHaveBeenCalled();
    expect(runPlanTodoTurns).toHaveBeenCalledWith(
      expect.objectContaining({ usesMcp: false }),
      expect.anything(),
    );
  });

  it("offers a turn input of a single node", async () => {
    const sessions = { listen: vi.fn(), offer: vi.fn() };
    const { runner, dependencies } = acpHarness(acpPrepared, { sessions });
    const session = fakeSession();
    dependencies.execution.open.mockResolvedValue(session);

    await runWith(runner, nodeOf());

    expect(offerTurnInput).toHaveBeenCalledWith(
      sessions,
      expect.anything(),
      session,
    );
    expect(offerGroupInstructions).not.toHaveBeenCalled();
  });

  it("offers nothing without a session record service or a running session", async () => {
    const without = acpHarness();
    without.dependencies.execution.open.mockResolvedValue(fakeSession());
    await runWith(without.runner, nodeOf());
    expect(offerTurnInput).not.toHaveBeenCalled();

    const sessions = { listen: vi.fn(), offer: vi.fn() };
    const { runner } = acpHarness(acpPrepared, { sessions });
    vi.mocked(restoreLocalStepSessions).mockImplementation(
      async (run, snapshot, options) => {
        options.offer(double(nodeOf()), "key", double({}));
      },
    );
    await runner.restore(double({}), double({}), vi.fn());
    expect(offerTurnInput).not.toHaveBeenCalled();
  });
});

describe("AgentPlanStepRunner finish", () => {
  async function finishWith(
    harness: Harness,
    node: TestNode = nodeOf(),
  ): Promise<Partial<AgentPlanStepResult>> {
    harness.dependencies.execution.open.mockResolvedValue(fakeSession());
    return runWith(harness.runner, node);
  }

  it("fails a node whose turns were cancelled", async () => {
    vi.mocked(runPlanTodoTurns).mockResolvedValue(null);
    vi.mocked(planNodeFailureResult).mockResolvedValue(
      double({ status: "cancelled" }),
    );

    expect(await finishWith(acpHarness())).toEqual({ status: "cancelled" });
  });

  it("gives the turn loop its save and close hooks", async () => {
    const node = nodeOf();
    vi.mocked(runPlanTodoTurns).mockImplementation(async (input, hooks) => {
      await hooks.save({ closeout: "confirmed" });
      await hooks.close();
      return double({ assessed: undefined, output: "out", turn: {} });
    });
    vi.mocked(closePlanStepSession).mockResolvedValue(double({ closed: {} }));

    await finishWith(acpHarness(), node);

    expect(node.control.save).toHaveBeenCalledWith(
      expect.objectContaining({ closeout: "confirmed" }),
    );
    expect(planAcceptanceOutcome).toHaveBeenCalledWith(expect.anything(), null);
  });

  it("retains an accepted session without closing it", async () => {
    vi.mocked(planAcceptanceOutcome).mockReturnValue(
      double({ failure: null, passed: true }),
    );
    vi.mocked(retainPlanSession).mockReturnValue(true);

    const result = await finishWith(acpHarness());

    expect(result).toMatchObject({
      status: "succeeded",
      output: "out",
      passed: true,
    });
    expect(closePlanStepSession).not.toHaveBeenCalled();
  });

  it("closes a session whose acceptance failed even when it could be retained", async () => {
    vi.mocked(planAcceptanceOutcome).mockReturnValue(
      double({ failure: "plan_acceptance_failed" }),
    );
    vi.mocked(retainPlanSession).mockReturnValue(true);
    vi.mocked(closePlanStepSession).mockResolvedValue(double({ closed: {} }));

    const result = await finishWith(acpHarness());

    expect(result).toMatchObject({
      status: "failed",
      error: "plan_acceptance_failed",
    });
    expect(retainPlanSession).not.toHaveBeenCalled();
  });

  it("reports the failure of the closeout before that of the acceptance", async () => {
    vi.mocked(planAcceptanceOutcome).mockReturnValue(
      double({ failure: "plan_acceptance_failed" }),
    );
    vi.mocked(planSessionCloseoutFailure).mockReturnValue(
      "plan_closeout_failed",
    );
    vi.mocked(closePlanStepSession).mockResolvedValue(double({ closed: {} }));
    const node = nodeOf();

    const result = await finishWith(acpHarness(), node);

    expect(result).toMatchObject({ error: "plan_closeout_failed" });
    expect(node.control.save).toHaveBeenCalledWith(
      expect.objectContaining({ resultCode: -1, closed: true }),
    );
  });

  it("confirms a cancellation and a clean success", async () => {
    vi.mocked(closePlanStepSession).mockResolvedValue(double({ closed: {} }));
    vi.mocked(isConfirmedPlanCancellation).mockReturnValueOnce(true);

    expect(await finishWith(acpHarness())).toMatchObject({
      status: "cancelled",
      cancellation: "confirmed",
      output: "out",
    });
    expect(await finishWith(acpHarness())).toMatchObject({
      status: "succeeded",
      error: null,
    });
  });

  it("finishes a reattached node with its saved MCP use", async () => {
    const { runner } = acpHarness();
    const record = { runnerOwned: true };
    const node = nodeOf({ record });
    vi.mocked(closePlanStepSession).mockResolvedValue(double({ closed: {} }));
    vi.mocked(reattachRunnerStep).mockImplementation(
      (subject, options, finish) =>
        finish(subject, double({ turn: "turn" }), double({})),
    );

    const result = await runWith(runner, node);

    expect(result).toMatchObject({ status: "succeeded" });
    expect(recordUsesMcp).toHaveBeenCalledWith(record);
  });
});
