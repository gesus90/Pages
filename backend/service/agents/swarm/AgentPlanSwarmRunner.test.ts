import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";
import { logCaughtError } from "@/backend/logging/Logger";
import { PLAN_SWARM_TASK_BINDING } from "@/definition/AgentPlanSwarm";

import { AgentPlanSwarmRunner, swarmTodoAttempt } from "./AgentPlanSwarmRunner";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type * as SwarmDefinition from "@/definition/AgentPlanSwarm";
import type { AgentPlanSwarm } from "@/definition/AgentPlanSwarm";
import type {
  AgentPlanSwarmRunnerDependencies,
  PlanSwarmRequest,
} from "./AgentPlanSwarmRunner";

interface RunnerState {
  issues: readonly string[] | null;
  coordinators: unknown[][];
  loops: unknown[][];
  sessions: unknown[][];
  memories: unknown[][];
  probes: unknown[][];
  loopRun: (() => Promise<unknown>) | null;
  open: ((request: unknown) => Promise<unknown>) | null;
}

const state = vi.hoisted((): RunnerState => ({
  issues: null,
  coordinators: [],
  loops: [],
  sessions: [],
  memories: [],
  probes: [],
  loopRun: null,
  open: null,
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/definition/AgentPlanSwarm", async (importOriginal) => {
  const original = await importOriginal<typeof SwarmDefinition>();
  return {
    ...original,
    planSwarmIssues: (
      ...parameters: Parameters<typeof original.planSwarmIssues>
    ) => state.issues ?? original.planSwarmIssues(...parameters),
  };
});
vi.mock("./SwarmCoordinator", () => ({
  SwarmCoordinator: vi.fn(function coordinator(...parameters: unknown[]) {
    state.coordinators.push(parameters);
    return {
      renewLeases: vi.fn(),
      view: vi.fn(() => "lanes"),
      shutdown: vi.fn(() => Promise.resolve()),
    };
  }),
}));
vi.mock("./SwarmMainLoop", () => ({
  SwarmMainLoop: vi.fn(function mainLoop(...parameters: unknown[]) {
    state.loops.push(parameters);
    return {
      run: () => state.loopRun?.() ?? Promise.resolve({ status: "completed" }),
    };
  }),
}));
vi.mock("./SwarmSessions", () => ({
  SwarmSessions: vi.fn(function sessions(...parameters: unknown[]) {
    state.sessions.push(parameters);
    return { open: (request: unknown) => state.open?.(request) };
  }),
}));
vi.mock("./SwarmGitProbe", () => ({
  SwarmGitProbe: vi.fn(function probe(...parameters: unknown[]) {
    state.probes.push(parameters);
    return {};
  }),
}));
vi.mock("./SwarmMemory", () => ({
  SwarmMemory: vi.fn(function memory(...parameters: unknown[]) {
    state.memories.push(parameters);
    return {};
  }),
}));

const MODEL = {
  connectionId: "c",
  provider: "codex",
  model: "m",
  reasoningEffort: null,
};
const EMPTY_WORKER = { model: null, access: "read_only" };
const MODEL_WORKER = { model: MODEL, access: "read_only" };

/** Narrows a hand-built double to the type the code under test expects. */
function asDouble<T>(double: object): T {
  return double as T;
}

function workersOf(
  same: object,
  instruction?: string,
): AgentPlanSwarm["workers"] {
  return asDouble({
    count: 1,
    mode: "same",
    same,
    individual: [],
    instruction,
  });
}

function swarmNode(extra: object = {}): AgentPlanSwarm {
  const node = {
    id: "node",
    type: "swarm",
    x: 0,
    y: 0,
    task: { source: "text", text: "do it" },
    main: MODEL_WORKER,
    workers: workersOf(MODEL_WORKER),
    timeoutMinutes: 10,
    bindings: {},
    ...extra,
  };
  return asDouble(node);
}

function runOf(extra: object = {}): AgentPlanRun {
  return asDouble({ id: "run", planId: "plan", userId: "user", ...extra });
}

interface SetupOptions {
  readonly node?: AgentPlanSwarm;
  readonly run?: AgentPlanRun;
  readonly nodes?: readonly object[];
  readonly signal?: AbortSignal;
  readonly withMemories?: boolean;
}

function memoriesDouble(): Record<string, ReturnType<typeof vi.fn>> {
  return {
    configure: vi.fn().mockResolvedValue(undefined),
    adopt: vi.fn().mockResolvedValue(undefined),
    state: vi.fn().mockResolvedValue({ revision: 4 }),
  };
}

type Mock = ReturnType<typeof vi.fn>;

interface SetupResult {
  readonly boards: { find: Mock; save: Mock; saveTodos: Mock };
  readonly unregister: Mock;
  readonly memories: Record<string, Mock>;
  readonly dependencies: {
    tasks: { snapshot: Mock };
    workspaces: { resolve: Mock };
  };
  readonly request: { save: Mock; authorize: Mock };
  readonly runner: AgentPlanSwarmRunner;
  readonly run: () => Promise<unknown>;
}

function setup(options: SetupOptions = {}): SetupResult {
  const boards = {
    find: vi.fn().mockResolvedValue(null),
    save: vi.fn().mockResolvedValue(undefined),
    saveTodos: vi.fn().mockResolvedValue(undefined),
  };
  const unregister = vi.fn();
  const memories = memoriesDouble();
  const dependencies = {
    tasks: { snapshot: vi.fn().mockResolvedValue({ markdown: "ticket text" }) },
    workspaces: { resolve: vi.fn().mockResolvedValue({ path: "/work" }) },
    boards,
    registry: { register: vi.fn(() => unregister) },
    memories: options.withMemories === false ? undefined : memories,
  };
  const plan = {
    projectId: "project",
    workspaceId: "workspace",
    nodes: options.nodes ?? [],
  };
  const request = {
    run: options.run ?? runOf(),
    snapshot: { plan },
    node: options.node ?? swarmNode(),
    signal: options.signal ?? new AbortController().signal,
    authorize: vi.fn().mockResolvedValue(undefined),
    save: vi.fn().mockResolvedValue(undefined),
  };
  const runner = new AgentPlanSwarmRunner(
    asDouble<AgentPlanSwarmRunnerDependencies>(dependencies),
  );
  return {
    boards,
    unregister,
    memories,
    dependencies,
    request,
    runner,
    run: () => runner.run(asDouble<PlanSwarmRequest>(request)),
  };
}

function resetState(): void {
  state.issues = null;
  state.coordinators.length = 0;
  state.loops.length = 0;
  state.sessions.length = 0;
  state.memories.length = 0;
  state.probes.length = 0;
  state.loopRun = null;
  state.open = null;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetState();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("AgentPlanSwarmRunner run", () => {
  it("names the todo attempt of a node", () => {
    expect(swarmTodoAttempt("r", "n")).toBe("swarm:r:n");
  });

  it("fails with the first issue of the node", async () => {
    const context = setup();
    state.issues = ["swarm_task_missing"];
    await expect(context.run()).resolves.toEqual({
      status: "failed",
      error: "swarm_task_missing",
      output: null,
    });
  });

  it("runs a text task in the workspace directory", async () => {
    const context = setup({ node: swarmNode({ directory: "sub" }) });
    expect(await context.run()).toEqual({ status: "completed" });
    expect(state.probes).toEqual([["/work/sub"]]);
    expect(context.unregister).toHaveBeenCalled();
    expect(context.request.save).toHaveBeenCalledTimes(2);
    expect(context.boards.find).toHaveBeenCalledWith("run", "node");
    expect(state.loops[0]?.[2]).toMatchObject({
      isResumed: false,
      memory: null,
      task: "do it",
    });
  });

  it("uses the workspace itself without a directory", async () => {
    await setup().run();
    expect(state.probes).toEqual([["/work"]]);
  });

  it("fails when the directory leaves the workspace", async () => {
    const context = setup({ node: swarmNode({ directory: "x" }) });
    context.dependencies.workspaces.resolve.mockResolvedValue({
      path: "/work/",
    });
    expect(await context.run()).toMatchObject({
      status: "failed",
      error: "plan_step_failed",
    });
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("logs a failed final save and still unregisters", async () => {
    const context = setup();
    context.request.save
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("save"));
    await context.run();
    expect(logCaughtError).toHaveBeenCalled();
    expect(context.unregister).toHaveBeenCalled();
  });

  it("renews the leases while the main loop runs", async () => {
    vi.useFakeTimers();
    let finish: () => void = () => undefined;
    state.loopRun = () =>
      new Promise((resolve) => {
        finish = () => resolve({ status: "completed" });
      });
    const pending = setup().run();
    await vi.advanceTimersByTimeAsync(60_000);
    finish();
    expect(await pending).toEqual({ status: "completed" });
  });
});

describe("AgentPlanSwarmRunner failures", () => {
  it("reports a timeout of the node", async () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    const context = setup();
    context.request.authorize.mockRejectedValue(new Error("late"));
    expect(await context.run()).toEqual({
      status: "failed",
      error: "swarm_timeout",
      output: null,
    });
  });

  it("confirms a cancellation by error", async () => {
    const context = setup();
    context.request.authorize.mockRejectedValue(new AgentPlanCancelledError());
    expect(await context.run()).toEqual({
      status: "cancelled",
      cancellation: "confirmed",
      output: null,
    });
  });

  it("confirms a cancellation by signal", async () => {
    const controller = new AbortController();
    controller.abort();
    const context = setup({ signal: controller.signal });
    context.request.authorize.mockRejectedValue(new Error("x"));
    expect(await context.run()).toMatchObject({ status: "cancelled" });
  });
});

describe("AgentPlanSwarmRunner task", () => {
  const ticketBinding = { kind: "source", nodeId: "t" };

  it("reads the ticket bound as the task", async () => {
    const context = setup({
      node: swarmNode({
        task: { source: "ticket" },
        bindings: { [PLAN_SWARM_TASK_BINDING]: ticketBinding },
      }),
      nodes: [{ id: "t", type: "task", taskId: "42" }],
    });
    await context.run();
    expect(context.dependencies.tasks.snapshot).toHaveBeenCalledWith(
      "user",
      "project",
      "42",
    );
    expect(state.loops[0]?.[2]).toMatchObject({ task: "ticket text" });
  });

  it.each([
    { label: "no binding", bindings: {}, nodes: [] },
    {
      label: "a binding of another kind",
      bindings: { [PLAN_SWARM_TASK_BINDING]: { kind: "literal", value: "x" } },
      nodes: [],
    },
    {
      label: "a source that is no task",
      bindings: { [PLAN_SWARM_TASK_BINDING]: ticketBinding },
      nodes: [{ id: "t", type: "agent" }],
    },
  ])("fails for a ticket task with $label", async ({ bindings, nodes }) => {
    const context = setup({
      node: swarmNode({ task: { source: "ticket" }, bindings }),
      nodes,
    });
    expect(await context.run()).toMatchObject({ status: "failed" });
  });
});

describe("AgentPlanSwarmRunner stored board", () => {
  it("continues the board of the run a resume continues", async () => {
    const context = setup({
      run: runOf({ origin: { kind: "resume", runId: "old" } }),
    });
    context.boards.find
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ version: 1 });
    await context.run();
    expect(context.boards.find).toHaveBeenCalledWith("old", "node");
    expect(state.loops[0]?.[2]).toMatchObject({ isResumed: true });
  });

  it("keeps an own board", async () => {
    const context = setup();
    context.boards.find.mockResolvedValue({ version: 1 });
    await context.run();
    expect(context.boards.find).toHaveBeenCalledTimes(1);
  });

  it("ignores a run origin of another kind", async () => {
    const context = setup({ run: runOf({ origin: { kind: "retry" } }) });
    await context.run();
    expect(context.boards.find).toHaveBeenCalledTimes(1);
  });
});

describe("AgentPlanSwarmRunner memory", () => {
  const enabled = { enabled: true, workersPublish: true, keepAfterEnd: true };

  it("runs without memory when none is configured", async () => {
    await setup({ withMemories: false }).run();
    expect(state.memories).toHaveLength(0);
  });

  it("runs without memory when it is switched off", async () => {
    const context = setup({
      node: swarmNode({ memory: { ...enabled, enabled: false } }),
    });
    await context.run();
    expect(context.memories.configure).not.toHaveBeenCalled();
  });

  it("starts the memory of a swarm and adopts it on resume", async () => {
    const context = setup({
      node: swarmNode({ memory: { ...enabled, keepAfterEnd: false } }),
      run: runOf({ origin: { kind: "resume", runId: "old" } }),
    });
    await context.run();
    expect(context.memories.adopt).toHaveBeenCalledWith("old", "run", "node");
    expect(context.memories.configure).toHaveBeenCalledWith(
      { runId: "run", nodeId: "node" },
      true,
    );
    expect(state.sessions[0]?.[1]).toMatchObject({ hasMemory: true });
    expect(state.loops[0]?.[2]).not.toMatchObject({ memory: null });
  });

  it("runs on when the memory database fails", async () => {
    const context = setup({
      node: swarmNode({ memory: enabled }),
      run: runOf({ origin: { kind: "retry" } }),
    });
    context.memories.configure.mockRejectedValue(new Error("db"));
    expect(await context.run()).toEqual({ status: "completed" });
    expect(logCaughtError).toHaveBeenCalled();
    expect(context.memories.adopt).not.toHaveBeenCalled();
  });
});

interface CoordinatorPorts {
  readonly launcher: {
    readonly open: (
      id: string,
      first: object,
      events: { todos: (todos: unknown[]) => void },
    ) => Promise<unknown>;
  };
  readonly save: (board: { view: unknown }) => Promise<void>;
  readonly now: () => number;
}

interface StartedResult extends SetupResult {
  readonly config: object;
  readonly ports: CoordinatorPorts;
}

async function started(options: SetupOptions = {}): Promise<StartedResult> {
  const context = setup(options);
  await context.run();
  const [config, ports] = asDouble<[object, CoordinatorPorts]>(
    state.coordinators[0] ?? [],
  );
  return { ...context, config, ports };
}

describe("AgentPlanSwarmRunner coordinator", () => {
  it("describes the models and the instruction", async () => {
    const { config } = await started({
      node: swarmNode({ workers: workersOf(MODEL_WORKER, "be quick") }),
    });
    expect(config).toMatchObject({
      main: { provider: "codex", model: "m" },
      workers: [{ provider: "codex", model: "m", access: "read_only" }],
      instruction: "be quick",
      stored: null,
    });
  });

  it("falls back to empty names without models", async () => {
    state.issues = [];
    const { config } = await started({
      node: swarmNode({ main: EMPTY_WORKER, workers: workersOf(EMPTY_WORKER) }),
    });
    expect(config).toMatchObject({
      main: { provider: "", model: "" },
      workers: [{ provider: "", model: "" }],
      instruction: null,
    });
  });

  it("saves the board and the run view", async () => {
    const { ports, boards, request } = await started();
    await ports.save({ view: "view" });
    expect(boards.save).toHaveBeenCalledWith("run", "node", { view: "view" });
    expect(request.save).toHaveBeenCalledWith("view");
    expect(typeof ports.now()).toBe("number");
  });

  it("stores the todos of the main model and logs a failure", async () => {
    const { boards } = await started();
    const loopContext = asDouble<{
      todos: (todos: unknown[]) => Promise<void>;
    }>(state.loops[0]?.[2] ?? {});
    await loopContext.todos([]);
    expect(boards.saveTodos).toHaveBeenCalledWith(
      expect.objectContaining({
        workerId: "main",
        attemptId: "swarm:run:node",
      }),
    );
    boards.saveTodos.mockRejectedValue(new Error("db"));
    await loopContext.todos([]);
    expect(logCaughtError).toHaveBeenCalled();
  });
});

describe("AgentPlanSwarmRunner launcher", () => {
  it("opens a helper session and stores its todos", async () => {
    state.open = (request) => {
      asDouble<{ todos: (todos: unknown[]) => void }>(request as object).todos([
        1,
      ]);
      return Promise.resolve({
        attempt: "attempt",
        next: "next",
        close: "close",
        turn: "turn",
      });
    };
    const { ports, boards } = await started();
    const events = { todos: vi.fn() };
    const opened = await ports.launcher.open("H1", { prompt: "p" }, events);
    expect(opened).toEqual({
      attempt: "attempt",
      session: { run: "next", close: "close" },
      turn: "turn",
    });
    expect(events.todos).toHaveBeenCalledWith([1]);
    expect(boards.saveTodos).toHaveBeenCalledWith(
      expect.objectContaining({ workerId: "H1", stepId: "node" }),
    );
  });

  it("cancels a helper that is not configured", async () => {
    const { ports } = await started();
    await expect(
      ports.launcher.open("H5", {}, { todos: vi.fn() }),
    ).rejects.toBeInstanceOf(AgentPlanCancelledError);
  });

  it("cancels a helper without a model", async () => {
    state.issues = [];
    const { ports } = await started({
      node: swarmNode({ workers: workersOf(EMPTY_WORKER) }),
    });
    await expect(
      ports.launcher.open("H1", {}, { todos: vi.fn() }),
    ).rejects.toBeInstanceOf(AgentPlanCancelledError);
  });
});
