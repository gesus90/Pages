import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";
import { logCaughtError } from "@/backend/logging/Logger";

import { SWARM_MAIN_REMINDERS, SwarmMainLoop } from "./SwarmMainLoop";

import type { AgentPlanSwarm } from "@/definition/AgentPlanSwarm";
import type { SwarmCoordinator, SwarmFinish } from "./SwarmCoordinator";
import type { SwarmMemory } from "./SwarmMemory";
import type { SwarmTurn } from "./SwarmPorts";
import type { SwarmOpenedSession, SwarmSessionRequest } from "./SwarmSessions";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./SwarmPrompts", () => ({
  swarmToolNamer: vi.fn(() => (name: string) => name),
  swarmMainPrompt: vi.fn((input: { memory: string | null }) =>
    JSON.stringify(["prompt", input.memory]),
  ),
  swarmMainReminder: vi.fn(
    (view: unknown, toolName: unknown, memory: string) => `reminder:${memory}`,
  ),
}));

const MODEL = {
  connectionId: "c",
  provider: "codex",
  model: "m",
  reasoningEffort: null,
} as const;
const COMPLETED: SwarmTurn = { output: "", failure: null, errorCode: null };

function node(withModel = true): AgentPlanSwarm {
  return {
    main: {
      model: withModel ? MODEL : null,
      access: "read_only",
      instruction: null,
    },
  } as unknown as AgentPlanSwarm;
}

interface Fixture {
  readonly loop: SwarmMainLoop;
  readonly open: ReturnType<typeof vi.fn>;
  readonly next: Mock<
    (prompt: string, signal: AbortSignal) => Promise<SwarmTurn>
  >;
  readonly close: ReturnType<typeof vi.fn>;
  readonly spies: Record<string, ReturnType<typeof vi.fn>> & {
    readonly waitForChange: Mock<() => Promise<void>>;
  };
  readonly todos: ReturnType<typeof vi.fn>;
  readonly controller: AbortController;
}

function fixture(options: {
  readonly turn: Promise<SwarmTurn>;
  readonly finished?: Promise<SwarmFinish>;
  readonly withModel?: boolean;
  readonly memory?: SwarmMemory | null;
}): Fixture {
  const close = vi.fn().mockResolvedValue(undefined);
  const next = vi
    .fn<(prompt: string, signal: AbortSignal) => Promise<SwarmTurn>>()
    .mockResolvedValue(COMPLETED);
  const opened = {
    attempt: { attemptId: "a" },
    turn: options.turn,
    next,
    close,
  } as unknown as SwarmOpenedSession;
  const open = vi.fn().mockResolvedValue(opened);
  const spies = {
    view: vi.fn().mockReturnValue({}),
    showMainTodos: vi.fn(),
    showMainActivity: vi.fn(),
    showMainSession: vi.fn(),
    endMainSession: vi.fn(),
    waitForChange: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  };
  const coordinator = {
    ...spies,
    finished: options.finished ?? new Promise<SwarmFinish>(() => undefined),
  } as unknown as SwarmCoordinator;
  const todos = vi.fn().mockResolvedValue(undefined);
  const controller = new AbortController();
  const loop = new SwarmMainLoop(
    coordinator,
    { open },
    {
      node: node(options.withModel),
      task: "task",
      isResumed: false,
      signal: controller.signal,
      todos,
      memory: options.memory,
    },
  );
  return { loop, open, next, close, spies, todos, controller };
}

function later(turn: Promise<SwarmTurn>): Promise<SwarmTurn> {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      turn.then(resolve, reject);
    }, 5);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("SwarmMainLoop", () => {
  it("fails without a main model", async () => {
    const { loop, open } = fixture({
      turn: Promise.resolve(COMPLETED),
      withModel: false,
    });
    expect(await loop.run()).toEqual({
      status: "failed",
      error: "swarm_main_model_missing",
      output: null,
    });
    expect(open).not.toHaveBeenCalled();
  });

  it("returns the summary of a succeeded finish and closes the session", async () => {
    const memory = { turnBlock: vi.fn().mockResolvedValue("block") };
    const { loop, close, spies, open, todos } = fixture({
      turn: later(Promise.resolve(COMPLETED)),
      finished: Promise.resolve({ status: "succeeded", summary: "done" }),
      memory: memory as unknown as SwarmMemory,
    });
    expect(await loop.run()).toEqual({
      status: "succeeded",
      output: "done",
      error: null,
    });
    expect(memory.turnBlock).toHaveBeenCalledWith("main", {
      withSnapshot: true,
    });
    const request = open.mock.calls[0]?.[0] as SwarmSessionRequest;
    expect(request.prompt).toContain("block");
    request.todos([
      { id: "1", text: "step", status: "active", updatedAt: "t" },
    ]);
    request.todos([]);
    expect(spies.showMainActivity).toHaveBeenNthCalledWith(1, "step");
    expect(spies.showMainActivity).toHaveBeenNthCalledWith(2, null);
    expect(todos).toHaveBeenCalledTimes(2);
    expect(spies.showMainSession).toHaveBeenCalledWith({ attemptId: "a" });
    expect(close).toHaveBeenCalled();
    expect(spies.endMainSession).toHaveBeenCalled();
  });
});

describe("SwarmMainLoop turns", () => {
  it("reports a failed finish even when the turn was lost", async () => {
    const { loop } = fixture({
      turn: new Promise<SwarmTurn>((resolve, reject) => {
        setTimeout(() => {
          reject(new Error("lost"));
        }, 5);
      }),
      finished: Promise.resolve({ status: "failed", summary: "bad" }),
    });
    expect(await loop.run()).toEqual({
      status: "failed",
      output: "bad",
      error: "swarm_failed",
    });
  });

  it("logs a rejected turn and fails the node as lost", async () => {
    const { loop } = fixture({ turn: Promise.reject(new Error("lost")) });
    expect(await loop.run()).toEqual({
      status: "failed",
      error: "swarm_main_lost",
      output: null,
    });
    expect(logCaughtError).toHaveBeenCalledWith(
      "SwarmMainLoop",
      expect.any(Error),
    );
  });

  it.each([
    [{ output: "", failure: "failed", errorCode: "code" }, "code"],
    [{ output: "", failure: "timeout", errorCode: null }, "swarm_timeout"],
    [{ output: "", failure: "cancelled", errorCode: null }, "swarm_main_lost"],
  ] as const)("maps the failed turn %j to %s", async (turn, error) => {
    const { loop } = fixture({ turn: Promise.resolve(turn) });
    expect(await loop.run()).toEqual({ status: "failed", error, output: null });
  });

  it("throws when the run was cancelled", async () => {
    const { loop, controller, close } = fixture({
      turn: Promise.resolve(COMPLETED),
    });
    controller.abort();
    await expect(loop.run()).rejects.toBeInstanceOf(AgentPlanCancelledError);
    expect(close).toHaveBeenCalled();
  });
});

describe("SwarmMainLoop reminders", () => {
  it("wakes the main model with the board until it finishes", async () => {
    let finish: (value: SwarmFinish) => void = () => undefined;
    const finished = new Promise<SwarmFinish>((resolve) => {
      finish = resolve;
    });
    const memory = { turnBlock: vi.fn().mockResolvedValue("m") };
    const { loop, next, spies } = fixture({
      turn: Promise.resolve(COMPLETED),
      finished,
      memory: memory as unknown as SwarmMemory,
    });
    next.mockImplementation(() => {
      finish({ status: "succeeded", summary: "late" });
      return Promise.resolve(COMPLETED);
    });
    expect(await loop.run()).toMatchObject({
      status: "succeeded",
      output: "late",
    });
    expect(spies.waitForChange).toHaveBeenCalledTimes(2);
    expect(next).toHaveBeenCalledWith("reminder:m", expect.any(AbortSignal));
    expect(memory.turnBlock).toHaveBeenCalledWith("main", {
      withSnapshot: false,
    });
  });

  it("wakes without memory with an empty block", async () => {
    const { loop, next } = fixture({
      turn: Promise.resolve(COMPLETED),
      memory: null,
    });
    next.mockResolvedValueOnce(COMPLETED).mockResolvedValue({
      output: "",
      failure: "timeout",
      errorCode: null,
    });
    expect(await loop.run()).toMatchObject({ error: "swarm_timeout" });
    expect(next).toHaveBeenCalledWith("reminder:", expect.any(AbortSignal));
  });

  it("stops after the reminder limit", async () => {
    const { loop, next } = fixture({ turn: Promise.resolve(COMPLETED) });
    expect(await loop.run()).toEqual({
      status: "failed",
      error: "swarm_main_unfinished",
      output: null,
    });
    expect(next).toHaveBeenCalledTimes(SWARM_MAIN_REMINDERS);
  });

  it("picks up a finish that arrived while waiting", async () => {
    let finish: (value: SwarmFinish) => void = () => undefined;
    const finished = new Promise<SwarmFinish>((resolve) => {
      finish = resolve;
    });
    const { loop, spies, next } = fixture({
      turn: Promise.resolve(COMPLETED),
      finished,
    });
    spies.waitForChange.mockImplementation(() => {
      finish({ status: "succeeded", summary: "waited" });
      return Promise.resolve();
    });
    expect(await loop.run()).toMatchObject({ output: "waited" });
    expect(next).not.toHaveBeenCalled();
  });
});
