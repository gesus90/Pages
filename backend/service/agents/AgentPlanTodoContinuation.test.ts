import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderPlanAssignment } from "./AgentPlanContract";
import { withTurn } from "./AgentPlanSessionRecords";
import { runPlanTodoTurns } from "./AgentPlanTodoContinuation";
import { controlledPlanSessionTurn } from "./AgentPlanTurnControl";
import { sessionStart } from "./sessions/AgentSessionAttempts";

import type { PlanSession } from "@/backend/agents/AgentPlanExecution";
import type { NodeRun } from "./AgentPlanStepContext";

vi.mock("./AgentPlanSessionRecords", () => ({ withTurn: vi.fn() }));
vi.mock("./AgentPlanTurnControl", () => ({
  controlledPlanSessionTurn: vi.fn(),
}));
vi.mock("./AgentPlanContract", () => ({ renderPlanAssignment: vi.fn() }));
vi.mock("./sessions/AgentSessionAttempts", () => ({ sessionStart: vi.fn() }));

const todos = [
  { id: "a", text: "A" },
  { id: "b", text: "B" },
];

interface Assessment {
  output: string;
  assessed: {
    contract: { todos: { id: string; text: string }[] };
    acceptance: {
      issues: string[];
      todos: { id: string; status: string }[];
    };
  };
}

type Input = Parameters<typeof runPlanTodoTurns>[0];

function assessment(
  parts: { open?: string[]; issues?: string[] } = {},
): Assessment {
  const open = parts.open ?? [];
  return {
    output: "out",
    assessed: {
      contract: { todos },
      acceptance: {
        issues: parts.issues ?? [],
        todos: todos.map((todo) => ({
          id: todo.id,
          status: open.includes(todo.id) ? "open" : "done",
        })),
      },
    },
  };
}

function nodeOf(parts: object = {}): NodeRun {
  return {
    run: { id: "run" },
    snapshot: {},
    step: { provider: "claude_code", step: { id: "s1" } },
    record: { runner: "r", instanceId: "i", todoReturns: undefined },
    control: {
      signal: new AbortController().signal,
      waitUntilResumed: vi.fn().mockResolvedValue(undefined),
    },
    ...parts,
  } as unknown as NodeRun;
}

const firstTurn = { failure: null, permissionDenials: 0 };

interface Setup {
  readonly next: ReturnType<typeof vi.fn>;
  readonly dependencies: Parameters<typeof runPlanTodoTurns>[1];
  readonly assess: ReturnType<typeof vi.fn>;
  readonly save: ReturnType<typeof vi.fn>;
}

function setup(parts: { sessions?: boolean; durable?: boolean } = {}): Setup {
  const next = vi
    .fn()
    .mockResolvedValue({ failure: null, permissionDenials: 0 });
  const assess = vi.fn();
  const save = vi.fn().mockResolvedValue(undefined);
  const dependencies = {
    reports: { assess, open: vi.fn().mockResolvedValue(undefined) },
    start: {
      prepare: vi.fn().mockResolvedValue({
        input: { agent: { connection: { provider: "p" } }, directory: "/d" },
      }),
    },
    sessions:
      parts.sessions === false
        ? undefined
        : {
            settle: vi.fn().mockResolvedValue(undefined),
            listen: vi.fn().mockReturnValue("journal"),
          },
    hasDurableLocalSessions: parts.durable,
    observer: {},
    save,
    close: vi.fn(),
  } as unknown as Setup["dependencies"];
  return { next, dependencies, assess, save };
}

function inputOf(next: Setup["next"], node: NodeRun, usesMcp = true): Input {
  return {
    node,
    session: {
      turn: Promise.resolve(firstTurn),
      next,
    } as unknown as PlanSession,
    terms: {
      contract: { todos },
      reach: "read",
      instruction: "instr",
    } as unknown as never,
    usesMcp,
  };
}

interface SentInput {
  readonly prompt: string;
  readonly recording?: unknown;
  readonly journal?: unknown;
  readonly acceptanceInstruction?: unknown;
  readonly resourceContext: {
    readonly sessionScopeId: string;
    readonly stepId: string;
  };
}

function sentInput(next: Setup["next"]): SentInput {
  return next.mock.calls[0]?.[0] as SentInput;
}

async function passTurn(
  ...args: Parameters<typeof controlledPlanSessionTurn>
): Promise<Awaited<ReturnType<typeof controlledPlanSessionTurn>>> {
  return args[1].turn;
}

beforeEach(() => {
  vi.mocked(controlledPlanSessionTurn).mockReset();
  vi.mocked(controlledPlanSessionTurn).mockImplementation(passTurn);
  vi.mocked(withTurn)
    .mockReset()
    .mockImplementation((record) => record);
  vi.mocked(renderPlanAssignment).mockReset().mockReturnValue("ASSIGNMENT");
  vi.mocked(sessionStart)
    .mockReset()
    .mockReturnValue("start" as never);
});

describe("runPlanTodoTurns", () => {
  it("returns null when a controlled turn ended the step", async () => {
    const { next, dependencies } = setup();
    vi.mocked(controlledPlanSessionTurn).mockResolvedValue(null);
    expect(
      await runPlanTodoTurns(inputOf(next, nodeOf()), dependencies),
    ).toBeNull();
  });

  it("returns the first assessment when no assessment exists or nothing is open", async () => {
    const { next, dependencies, assess, save } = setup();
    assess.mockResolvedValueOnce({ output: "x", assessed: null });
    const node = nodeOf({ record: null });
    const first = await runPlanTodoTurns(inputOf(next, node), dependencies);
    expect(first).toMatchObject({ output: "x", turn: firstTurn });
    expect(save).toHaveBeenCalledWith({ acceptance: null });
    expect(withTurn).not.toHaveBeenCalled();
    assess.mockResolvedValueOnce(assessment());
    const second = await runPlanTodoTurns(
      inputOf(next, nodeOf()),
      dependencies,
    );
    expect(second?.output).toBe("out");
    expect(withTurn).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
  });

  it("marks a cancelled Codex turn and does not continue after a stop", async () => {
    const { next, dependencies, assess } = setup({ sessions: false });
    assess.mockResolvedValue(assessment({ open: ["a"] }));
    const controller = new AbortController();
    controller.abort();
    const node = nodeOf({
      step: { provider: "codex_cli", step: { id: "s1" } },
      control: { signal: controller.signal },
    });
    const result = await runPlanTodoTurns(inputOf(next, node), dependencies);
    expect(result?.turn.failure).toBe("cancelled");
    expect(next).not.toHaveBeenCalled();
    const finished = nodeOf({
      step: { provider: "codex_cli", step: { id: "s1" } },
      control: { signal: controller.signal },
    });
    vi.mocked(controlledPlanSessionTurn).mockResolvedValue({
      failure: "x",
      permissionDenials: 0,
    } as unknown as never);
    const kept = await runPlanTodoTurns(inputOf(next, finished), dependencies);
    expect(kept?.turn.failure).toBe("x");
  });

  it.each([
    ["a permission denial", { permissionDenials: 1 }, []],
    ["a business block", {}, ["business_blocked"]],
    ["a missing report", {}, ["report_missing"]],
  ])("does not continue after %s", async (label, turn, issues) => {
    const { next, dependencies, assess } = setup();
    assess.mockResolvedValue(assessment({ open: ["a"], issues }));
    vi.mocked(controlledPlanSessionTurn).mockResolvedValue({
      failure: null,
      permissionDenials: 0,
      ...turn,
    } as unknown as never);
    await runPlanTodoTurns(inputOf(next, nodeOf()), dependencies);
    expect(next).not.toHaveBeenCalled();
  });
});

describe("runPlanTodoTurns (continuation)", () => {
  it("does not continue without a continuation of the session", async () => {
    const { next, dependencies, assess } = setup();
    assess.mockResolvedValue(assessment({ open: ["a"] }));
    const input = inputOf(next, nodeOf());
    const result = await runPlanTodoTurns(
      {
        ...input,
        session: { turn: Promise.resolve(firstTurn) } as unknown as never,
      },
      dependencies,
    );
    expect(result?.output).toBe("out");
  });

  it("returns open todos to the session until they are done", async () => {
    const { next, dependencies, assess, save } = setup();
    assess
      .mockResolvedValueOnce(assessment({ open: ["a", "b"] }))
      .mockResolvedValueOnce(assessment());
    const node = nodeOf();
    const result = await runPlanTodoTurns(inputOf(next, node), dependencies);
    expect(result?.output).toBe("out");
    expect(node.todoReturns).toBe(1);
    expect(save).toHaveBeenCalledWith({ todoReturns: 1 });
    const input = sentInput(next);
    expect(input.prompt).toContain("- a: A\n- b: B");
    expect(input.prompt).toContain("ASSIGNMENT");
    expect(input.recording).toBe("start");
    expect(input.journal).toBe("journal");
    expect(input.acceptanceInstruction).toBe("instr");
    expect(input.resourceContext).toMatchObject({
      sessionScopeId: "s1",
      stepId: "s1",
    });
    expect(vi.mocked(renderPlanAssignment).mock.calls[0]?.[0]).toMatchObject({
      isReadOnly: true,
      runnerLabel: "r",
      instanceId: "i",
    });
    expect(dependencies.reports.open).toHaveBeenCalledOnce();
  });
});

describe("runPlanTodoTurns (continuation) (returns)", () => {
  it("works for a node without a record or MCP and with durable sessions", async () => {
    const { next, dependencies, assess } = setup({ durable: true });
    assess
      .mockResolvedValueOnce(assessment({ open: ["a"] }))
      .mockResolvedValueOnce(assessment());
    const node = nodeOf({ record: null, sessionGroup: "grp" });
    const input = inputOf(next, node, false);
    await runPlanTodoTurns(
      { ...input, terms: { ...input.terms, reach: "full" } },
      dependencies,
    );
    const sent = sentInput(next);
    expect(sent.recording).toBeUndefined();
    expect(sent.journal).toBeUndefined();
    expect(sent.resourceContext.sessionScopeId).toBe("grp");
    expect(renderPlanAssignment).toHaveBeenCalledWith(
      expect.objectContaining({
        runnerLabel: "",
        instanceId: "",
        isReadOnly: false,
      }),
    );
    expect(dependencies.reports.open).not.toHaveBeenCalled();
  });

  it("covers a record without durable sessions or a journal service", async () => {
    const { next, dependencies, assess } = setup({ sessions: false });
    assess
      .mockResolvedValueOnce(assessment({ open: ["a"] }))
      .mockResolvedValueOnce(assessment());
    vi.mocked(sessionStart).mockReturnValue(null);
    const prepare = vi.mocked(dependencies.start.prepare);
    prepare.mockResolvedValue({
      input: { agent: { connection: {} } },
    } as unknown as never);
    await runPlanTodoTurns(inputOf(next, nodeOf()), dependencies);
    const sent = sentInput(next);
    expect(sent.journal).toBeUndefined();
    expect(sent.recording).toBeUndefined();
    expect(renderPlanAssignment).toHaveBeenCalledWith(
      expect.objectContaining({ directory: "" }),
    );
  });

  it("stops after three returns and lists the remaining todos", async () => {
    const { next, dependencies, assess, save } = setup();
    assess.mockResolvedValue(assessment({ open: ["a"] }));
    const node = nodeOf({ todoReturns: undefined });
    node.record = { ...node.record, todoReturns: 2 } as unknown as never;
    const result = await runPlanTodoTurns(inputOf(next, node), dependencies);
    expect(next).toHaveBeenCalledOnce();
    expect(result?.output).toContain(
      "Offene TODOs nach drei Rückgaben:\n- a: A",
    );
    expect(result?.assessed?.acceptance.issues).toContain(
      "todo_returns_exhausted",
    );
    expect(save.mock.lastCall?.[0]).toMatchObject({
      acceptance: { issues: ["todo_returns_exhausted"] },
    });
  });

  it("returns an unavailable continuation as an error", async () => {
    const { next, dependencies, assess } = setup();
    assess.mockResolvedValue(assessment({ open: ["a"] }));
    const seen: Promise<unknown>[] = [];
    vi.mocked(controlledPlanSessionTurn)
      .mockImplementationOnce(passTurn)
      .mockImplementationOnce(async (...args) => {
        seen.push(args[1].turn);
        return null;
      });
    const node = nodeOf();
    next.mockRejectedValue(new Error("x"));
    await expect(
      runPlanTodoTurns(inputOf(next, node), dependencies),
    ).resolves.toBeNull();
    await expect(seen[0]).rejects.toThrow("x");
  });
});
