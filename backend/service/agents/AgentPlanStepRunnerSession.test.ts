import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";

import { createNodeRun } from "./AgentPlanNodeRun";
import { planTurnTimeout } from "./AgentPlanTimeout";
import { planPauseGate } from "./AgentPlanPauseGate";
import { failPlanStepNode } from "./AgentPlanStepSessionCloseout";
import { runPlanTodoTurns } from "./AgentPlanTodoContinuation";
import {
  buildSessionContract,
  initializeSessionTodos,
} from "./AgentPlanSessionContract";
import { buildPlanSessionInput } from "./AgentPlanSessionPrompt";
import { apiBusinessResult } from "./AgentPlanStepFailure";
import {
  createSessionRecord,
  initialStepAttemptId,
} from "./AgentPlanSessionRecords";
import {} from "./AgentPlanGroupInstructions";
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

describe("AgentPlanStepRunner request", () => {
  it("runs a request of a provider without a session", async () => {
    const { runner, dependencies } = runnerOf();
    const node = nodeOf();
    vi.mocked(apiBusinessResult).mockReturnValue(
      double({ status: "failed", output: "bad" }),
    );

    const result = await runWith(runner, node);

    expect(result).toMatchObject({ status: "failed", session: node.record });
    expect(createSessionRecord).toHaveBeenCalledWith(
      expect.objectContaining({ isRequest: true, contract: null }),
    );
    expect(dependencies.archive.input).toHaveBeenCalledWith(
      "run",
      "s",
      "prompt",
    );
    expect(node.control.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ resultCode: -1 }),
    );
  });

  it("stores a successful result with the code 0", async () => {
    const { runner } = runnerOf();
    const node = nodeOf();
    vi.mocked(apiBusinessResult).mockReturnValue(
      double({ status: "succeeded", output: "ok" }),
    );

    await runWith(runner, node);

    expect(node.control.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ resultCode: 0 }),
    );
  });

  it("reports the dispatched job and uses the initial attempt", async () => {
    const { runner, dependencies } = runnerOf();
    vi.mocked(initialStepAttemptId).mockReturnValue("initial");
    dependencies.execution.run.mockImplementation(
      async (
        input: object,
        signal: AbortSignal,
        options: { dispatched: (job: string) => Promise<void> },
      ) => {
        await options.dispatched("job-1");
        return "answer";
      },
    );
    const node = nodeOf();

    await runWith(runner, node);

    expect(dependencies.execution.run).toHaveBeenCalledWith(
      expect.objectContaining({
        resourceContext: { planId: "plan", runId: "run", stepId: "s" },
      }),
      expect.anything(),
      expect.objectContaining({ attemptId: "initial" }),
    );
    expect(node.control.save).toHaveBeenCalledWith(
      expect.objectContaining({ runnerJob: "job-1" }),
    );
  });
});

describe("AgentPlanStepRunner request attempts", () => {
  it("continues the open request of an earlier start once", async () => {
    const { runner, dependencies } = runnerOf();
    const open = {
      id: "s",
      status: "running",
      session: {
        endedAt: null,
        attemptId: "attempt",
        instanceId: "instance",
        runnerJob: "job",
      },
    };
    const node = nodeOf({
      run: { id: "run", planId: "plan", userId: "user", steps: [open] },
    });

    await runWith(runner, node);
    await runWith(runner, node);

    const calls = vi.mocked(createSessionRecord).mock.calls;
    expect(calls[0]?.[0]).toMatchObject({
      attemptId: "attempt",
      instanceId: "instance",
    });
    expect(calls[1]?.[0].attemptId).not.toBe("attempt");
    expect(dependencies.execution.run).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ runnerJob: "job" }),
    );
  });

  it("starts fresh when the earlier request ended or was not running", async () => {
    const { runner } = runnerOf();
    for (const existing of [
      { id: "s", status: "running", session: { endedAt: "t" } },
      { id: "s", status: "failed", session: { endedAt: null } },
      { id: "s", status: "running" },
      { id: "other", status: "running", session: { endedAt: null } },
    ]) {
      const node = nodeOf({
        run: { id: "run", planId: "plan", userId: "user", steps: [existing] },
      });
      await runWith(runner, node);
    }

    const attempts = vi
      .mocked(createSessionRecord)
      .mock.calls.map((call) => call[0].attemptId);
    expect(new Set(attempts).size).toBe(4);
  });

  it("works without an archive and stops after an abort", async () => {
    const { runner, dependencies } = runnerOf({ archive: undefined });
    await runWith(runner, nodeOf());
    expect(dependencies.execution.run).toHaveBeenCalled();

    const controller = new AbortController();
    vi.mocked(planTurnTimeout).mockImplementation(() => {
      controller.abort();
      return { signal: controller.signal, dispose: vi.fn() };
    });
    await runWith(runner, nodeOf());
    expect(failPlanStepNode).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.any(AgentPlanCancelledError),
    );
  });

  it("sends a model command of an ACP provider as a request", async () => {
    const prepared = {
      ...acpPrepared,
      input: {
        ...acpPrepared.input,
        runnerCommand: { program: { kind: "model" } },
      },
    };
    const { runner, dependencies } = acpHarness(prepared);

    await runWith(runner, nodeOf());

    expect(dependencies.execution.run).toHaveBeenCalled();
    expect(dependencies.execution.open).not.toHaveBeenCalled();
  });
});

describe("AgentPlanStepRunner session", () => {
  it("opens a session with the access of its ticket scope", async () => {
    const { runner, dependencies } = acpHarness();
    dependencies.execution.open.mockResolvedValue(fakeSession());
    const node = nodeOf({
      control: { ...nodeOf().control, claimStart: vi.fn() },
    });

    const result = await runWith(runner, node);

    expect(result).toMatchObject({ status: "succeeded", output: "out" });
    expect(dependencies.access.grant).toHaveBeenCalledWith({
      userId: "user",
      runId: "run",
      stepId: "s",
      instanceId: expect.any(String) as string,
      tickets: [],
      lifetimeMs: 120_000,
      reach: "tickets",
      canSetStatus: false,
    });
    expect(createSessionRecord).toHaveBeenCalledWith(
      expect.objectContaining({ usesMcp: false }),
    );
    expect(initializeSessionTodos).toHaveBeenCalled();
    expect(groupMocks.open).toHaveBeenCalledWith(
      node,
      expect.anything(),
      expect.objectContaining({ reach: "tickets" }),
    );
    expect(node.control.claimStart).toHaveBeenCalled();
    expect(dependencies.execution.open).toHaveBeenCalled();
  });

  it("gives the session builder its pin, progress and journal", async () => {
    const listen = vi.fn(() => "journal");
    const { runner, dependencies } = acpHarness(acpPrepared, {
      sessions: { listen },
    });
    dependencies.execution.open.mockResolvedValue(fakeSession());
    vi.mocked(buildPlanSessionInput).mockImplementation(
      async (node, prepared, terms, hooks) => {
        await hooks.pin("prompt");
        expect(hooks.progress?.()).toBe("progress");
        expect(hooks.journal("id")).toBe("journal");
        return double({ input: true });
      },
    );

    await runWith(runner, nodeOf());

    expect(listen).toHaveBeenCalledWith(expect.anything(), "id");
  });

  it("skips the journal when local sessions are durable", async () => {
    const { runner, dependencies } = acpHarness(acpPrepared, {
      sessions: { listen: vi.fn() },
    });
    Object.assign(dependencies.execution, { hasDurableLocalSessions: true });
    dependencies.execution.open.mockResolvedValue(fakeSession());
    vi.mocked(buildPlanSessionInput).mockImplementation(
      async (node, prepared, terms, hooks) => {
        expect(hooks.journal("id")).toBeUndefined();
        return double({ input: true });
      },
    );

    await runWith(runner, nodeOf());

    expect(buildPlanSessionInput).toHaveBeenCalled();
  });

  it("marks a session that uses tickets or the full reach as using MCP", async () => {
    for (const terms of [
      { reach: "full", contract: { tickets: [] } },
      { reach: "tickets", contract: { tickets: ["t"] } },
    ]) {
      vi.mocked(buildSessionContract).mockResolvedValue(
        double({ ...terms, instruction: "i" }),
      );
      const { runner, dependencies } = acpHarness();
      dependencies.execution.open.mockResolvedValue(fakeSession());
      await runWith(runner, nodeOf());
    }

    const flags = vi
      .mocked(createSessionRecord)
      .mock.calls.map((call) => (call[0] as { usesMcp: boolean }).usesMcp);
    expect(flags).toEqual([true, true]);
  });
});

describe("AgentPlanStepRunner session access", () => {
  it("lets a todo step set the status and a codex session live unlimited", async () => {
    const prepared = {
      ...acpPrepared,
      input: {
        ...acpPrepared.input,
        agent: { connection: { provider: "codex_cli" } },
      },
    };
    const { runner, dependencies } = acpHarness(prepared);
    dependencies.execution.open.mockResolvedValue(fakeSession());

    await runWith(
      runner,
      nodeOf({ step: { step: { id: "s", completion: "todos" } } }),
    );

    expect(dependencies.access.grant).toHaveBeenCalledWith(
      expect.objectContaining({ lifetimeMs: 0, canSetStatus: true }),
    );
  });

  it("refuses a session without a directory", async () => {
    const prepared = {
      ...acpPrepared,
      input: { ...acpPrepared.input, directory: null },
    };
    const { runner } = acpHarness(prepared);

    await runWith(runner, nodeOf());

    expect(failPlanStepNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      new AgentError("plan_directory_required"),
    );
  });
});
