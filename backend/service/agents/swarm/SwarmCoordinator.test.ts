import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { SwarmCoordinator } from "./SwarmCoordinator";
import { SwarmStartError } from "./SwarmPorts";

import type { SwarmCoordinatorInput } from "./SwarmCoordinator";
import type {
  SwarmOpenedWorker,
  SwarmStoredBoard,
  SwarmTurn,
  SwarmWorkerSession,
} from "./SwarmPorts";
import type { SwarmMemory } from "./SwarmMemory";
import type { SwarmWorkspaceState } from "./SwarmWorkspaceState";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const WORKER = {
  provider: "claude_code",
  model: "helper",
  access: "read_only",
} as const;

interface Harness {
  readonly coordinator: SwarmCoordinator;
  readonly controller: AbortController;
  readonly open: ReturnType<typeof vi.fn>;
  readonly save: ReturnType<typeof vi.fn>;
  readonly snapshot: ReturnType<typeof vi.fn>;
  readonly clock: { now: number };
  readonly turns: ((turn: SwarmTurn) => void)[];
  readonly closes: ReturnType<typeof vi.fn>[];
}

function stateOf(entries: Record<string, string> = {}): SwarmWorkspaceState {
  return { head: "h", index: "i", entries: new Map(Object.entries(entries)) };
}

function harness(overrides: Partial<SwarmCoordinatorInput> = {}): Harness {
  const controller = new AbortController();
  const clock = { now: 1_000_000 };
  const turns: ((turn: SwarmTurn) => void)[] = [];
  const closes: ReturnType<typeof vi.fn>[] = [];
  const open = vi.fn(
    (): Promise<SwarmOpenedWorker> =>
      new Promise((resolve) => {
        const close = vi.fn().mockResolvedValue(undefined);
        closes.push(close);
        const session: SwarmWorkerSession = {
          run: () =>
            new Promise<SwarmTurn>((done) => {
              turns.push(done);
            }),
          close,
        };
        resolve({
          session,
          attempt: {
            attemptId: "a",
            instanceId: "i",
            connectionId: "c",
            reasoningEffort: null,
            directory: "/d",
            startedAt: "t",
            endedAt: null,
          },
          turn: new Promise<SwarmTurn>((done) => {
            turns.push(done);
          }),
        });
      }),
  );
  const save = vi
    .fn<(board: SwarmStoredBoard) => Promise<void>>()
    .mockResolvedValue(undefined);
  const snapshot = vi.fn().mockResolvedValue(stateOf());
  const coordinator = new SwarmCoordinator(
    {
      main: { provider: "claude_code", model: "main" },
      workers: [WORKER, WORKER],
      instruction: null,
      stored: null,
      signal: controller.signal,
      ...overrides,
    },
    {
      launcher: { open },
      probe: { snapshot },
      save,
      now: () => clock.now,
      leaseMs: 1000,
    },
  );
  return {
    coordinator,
    controller,
    open,
    save,
    snapshot,
    clock,
    turns,
    closes,
  };
}

/** A memory store double that only answers the turn block. */
function memoryStore(): SwarmMemory {
  const double: unknown = { turnBlock: vi.fn() };
  return double as SwarmMemory;
}

function assignOf(
  instruction: string,
  scope: readonly string[] = [],
  workerId: string | null = null,
  taskId: string | null = null,
): {
  instruction: string;
  workerId: string | null;
  scope: readonly string[];
  taskId: string | null;
} {
  return { instruction, workerId, scope, taskId };
}

async function running(h: Harness, taskId: string): Promise<void> {
  await vi.waitFor(() => {
    expect(h.coordinator.result(taskId)).toMatchObject({ status: "running" });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("SwarmCoordinator view", () => {
  it("shows the initial board without memory", () => {
    const h = harness();
    const view = h.coordinator.view();
    expect(view).toMatchObject({ outcome: "running", summary: null });
    expect(view.workers).toHaveLength(2);
    expect(view).not.toHaveProperty("memory");
    expect(h.coordinator.memory()).toBeNull();
    expect(h.coordinator.version()).toBe(0);
    expect(h.coordinator.hasActiveTasks()).toBe(false);
  });

  it("resumes the stored board and shows the memory revision", () => {
    const first = harness();
    first.coordinator.showMainActivity("x");
    const stored = first.coordinator.stored();
    const store = memoryStore();
    const h = harness({
      stored,
      memory: { store, revision: 4, workersPublish: true },
    });
    expect(h.coordinator.view().memory).toEqual({ revision: 4 });
    expect(h.coordinator.memory()).toBe(store);
  });
});

describe("SwarmCoordinator memory changes", () => {
  const store = memoryStore();

  function withMemory(): Harness {
    return harness({ memory: { store, revision: 2, workersPublish: false } });
  }

  it("wakes the board for a blocker", () => {
    const h = withMemory();
    h.coordinator.memoryChanged({ publishedKind: "blocker", revision: 5 });
    expect(h.coordinator.view().memory).toEqual({ revision: 5 });
    expect(h.coordinator.version()).toBe(1);
  });

  it("only stores a newer revision of another kind", async () => {
    const h = withMemory();
    h.coordinator.memoryChanged({ publishedKind: "finding", revision: 3 });
    expect(h.coordinator.version()).toBe(0);
    await h.coordinator.flushed();
    expect(h.save).toHaveBeenCalledTimes(1);
  });

  it("ignores an older or unknown revision", () => {
    const h = withMemory();
    h.coordinator.memoryChanged({ publishedKind: null, revision: 1 });
    h.coordinator.memoryChanged({ publishedKind: null, revision: null });
    expect(h.save).not.toHaveBeenCalled();
    expect(h.coordinator.view().memory).toEqual({ revision: 2 });
  });
});

describe("SwarmCoordinator assign", () => {
  it("refuses invalid input", () => {
    const h = harness();
    expect(h.coordinator.assign(assignOf("a", ["../x"]))).toMatchObject({
      code: "swarm_scope_invalid",
    });
    expect(h.coordinator.assign(assignOf("  "))).toMatchObject({
      code: "swarm_instruction_missing",
    });
    expect(h.coordinator.assign(assignOf("a", [], "H9"))).toMatchObject({
      code: "swarm_worker_unknown",
    });
  });

  it("assigns a task, starts the helper and returns the result", async () => {
    const h = harness();
    const outcome = h.coordinator.assign(assignOf("work", ["src"]));
    expect(outcome.status).toBe("assigned");
    await running(h, "T1");
    expect(h.coordinator.hasActiveTasks()).toBe(true);
    expect(h.coordinator.isWorkerActive("H1")).toBe(true);
    expect(h.coordinator.result("T9")).toMatchObject({
      code: "swarm_task_unknown",
    });
  });

  it("refuses after the node finished", () => {
    const h = harness();
    expect(
      h.coordinator.finish({ status: "succeeded", summary: "ok" }),
    ).toEqual({
      status: "finished",
    });
    expect(
      h.coordinator.finish({ status: "failed", summary: "no" }),
    ).toMatchObject({
      code: "swarm_finished",
    });
    expect(h.coordinator.assign(assignOf("a"))).toMatchObject({
      code: "swarm_finished",
    });
    expect(h.coordinator.view()).toMatchObject({
      outcome: "succeeded",
      summary: "ok",
    });
  });

  it("resolves finished with the final summary", async () => {
    const h = harness();
    h.coordinator.finish({ status: "failed", summary: "bad" });
    await expect(h.coordinator.finished).resolves.toEqual({
      status: "failed",
      summary: "bad",
    });
  });
});

describe("SwarmCoordinator cancel", () => {
  it("refuses an unknown task", () => {
    expect(harness().coordinator.cancel("T1")).toMatchObject({
      code: "swarm_task_unknown",
    });
  });

  it("cancels a queued task nobody picked up", () => {
    const h = harness();
    h.controller.abort();
    h.coordinator.assign(assignOf("a"));
    expect(h.coordinator.cancel("T1")).toEqual({ status: "cancelled" });
    expect(h.coordinator.result("T1")).toMatchObject({ status: "cancelled" });
  });

  it("refuses a finished task as inactive", () => {
    const h = harness();
    h.controller.abort();
    h.coordinator.assign(assignOf("a"));
    h.coordinator.cancel("T1");
    expect(h.coordinator.cancel("T1")).toMatchObject({
      code: "swarm_task_inactive",
    });
  });

  it("aborts a running task", async () => {
    const h = harness();
    h.coordinator.assign(assignOf("a"));
    await running(h, "T1");
    expect(h.coordinator.cancel("T1")).toEqual({ status: "cancelled" });
    h.turns[0]?.({ output: "", failure: "cancelled", errorCode: null });
    await vi.waitFor(() => {
      expect(h.coordinator.result("T1")).toMatchObject({
        status: "cancelled",
      });
    });
  });
});

describe("SwarmCoordinator locks", () => {
  it("refuses an inactive helper", () => {
    const h = harness();
    expect(h.coordinator.lock("H1", "a.ts")).toMatchObject({
      code: "swarm_worker_inactive",
    });
    expect(h.coordinator.unlock("H1", "a.ts")).toMatchObject({
      code: "swarm_worker_inactive",
    });
    expect(h.coordinator.isWorkerActive("H9")).toBe(false);
  });

  it("locks, reports a held lock and unlocks", async () => {
    const h = harness();
    h.coordinator.assign(assignOf("a", ["one"]));
    h.coordinator.assign(assignOf("b", ["two"]));
    await running(h, "T1");
    await running(h, "T2");
    expect(h.coordinator.lock("H1", "..")).toMatchObject({
      code: "swarm_path_invalid",
    });
    expect(h.coordinator.lock("H1", "")).toMatchObject({
      code: "swarm_path_invalid",
    });
    expect(h.coordinator.lock("H1", "one/a.ts")).toMatchObject({
      status: "locked",
    });
    expect(h.coordinator.lock("H2", "one/a.ts")).toEqual({
      status: "taken",
      path: "one/a.ts",
      owner: "H1",
    });
    expect(h.coordinator.lock("H2", "x.ts")).toMatchObject({
      status: "locked",
    });
    expect(h.coordinator.listLocks()).toHaveLength(2);
    expect(h.coordinator.unlock("H1", "one/a.ts")).toEqual({
      status: "unlocked",
    });
    expect(h.coordinator.unlock("H1", "one/a.ts")).toEqual({
      status: "not_held",
    });
    expect(h.coordinator.unlock("H1", "..")).toEqual({ status: "not_held" });
  });

  it("names the owner of an area that covers everything", async () => {
    const h = harness();
    h.coordinator.assign(assignOf("a", [""]));
    h.coordinator.assign(assignOf("b", [], "H2"));
    await running(h, "T1");
    await running(h, "T2");
    expect(h.coordinator.lock("H2", "any.ts")).toEqual({
      status: "taken",
      path: "any.ts",
      owner: "H1",
    });
  });

  it("renews leases and expires the stale ones", async () => {
    const h = harness();
    h.coordinator.assign(assignOf("a"));
    await running(h, "T1");
    h.coordinator.lock("H1", "a.ts");
    h.clock.now += 900;
    h.coordinator.renewLeases();
    h.clock.now += 900;
    h.coordinator.renewLeases();
    expect(h.coordinator.listLocks()).toHaveLength(1);
    const version = h.coordinator.version();
    h.coordinator.cancel("T1");
    h.turns[0]?.({ output: "", failure: "cancelled", errorCode: null });
    await vi.waitFor(() => {
      expect(h.coordinator.hasActiveTasks()).toBe(false);
    });
    h.coordinator.lock("H1", "b.ts");
    expect(version).toBeGreaterThan(0);
  });
});

describe("SwarmCoordinator waiting and main lane", () => {
  it("returns at once without time or after the end", async () => {
    const h = harness();
    await h.coordinator.waitForChange(0, h.controller.signal);
    h.coordinator.finish({ status: "succeeded", summary: "s" });
    await h.coordinator.waitForChange(1000, h.controller.signal);
  });

  it("wakes on a change", async () => {
    const h = harness();
    const waiting = h.coordinator.waitForChange(60_000, h.controller.signal);
    h.coordinator.showMainActivity("a".repeat(300));
    await waiting;
    expect(h.coordinator.view().main.activity).toHaveLength(200);
    h.coordinator.showMainActivity(null);
    expect(h.coordinator.view().main.activity).toBeNull();
  });

  it("wakes on a timeout and on an abort", async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      const timed = h.coordinator.waitForChange(10, h.controller.signal);
      await vi.advanceTimersByTimeAsync(10);
      await timed;
      const aborted = h.coordinator.waitForChange(60_000, h.controller.signal);
      h.controller.abort();
      await aborted;
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows todos and the main session", () => {
    const h = harness();
    h.coordinator.showMainTodos([
      { id: "t1", text: "x", status: "open", updatedAt: "now" },
    ]);
    expect(h.coordinator.view().main.todos).toHaveLength(1);
    h.coordinator.endMainSession();
    const session = {
      attemptId: "a",
      instanceId: "i",
      connectionId: "c",
      reasoningEffort: null,
      directory: "/d",
      startedAt: "t",
      endedAt: null,
    };
    h.coordinator.showMainSession(session);
    h.coordinator.endMainSession();
    expect(h.coordinator.view().main.session?.endedAt).toBe(
      new Date(1_000_000).toISOString(),
    );
    const version = h.coordinator.version();
    h.coordinator.endMainSession();
    expect(h.coordinator.version()).toBe(version);
  });
});

describe("SwarmCoordinator persistence", () => {
  it("logs a failing save and keeps saving", async () => {
    const h = harness();
    h.save.mockRejectedValueOnce(new Error("disk"));
    h.coordinator.showMainActivity("a");
    h.coordinator.showMainActivity("b");
    await h.coordinator.flushed();
    expect(logCaughtError).toHaveBeenCalledTimes(1);
    expect(h.save).toHaveBeenCalledTimes(2);
  });

  it("keeps the start error reason of an unstarted helper", async () => {
    const h = harness();
    h.open.mockRejectedValueOnce(new SwarmStartError("acp_worker_limit"));
    h.coordinator.assign(assignOf("a"));
    await vi.waitFor(() => {
      expect(h.coordinator.result("T1")).toMatchObject({ status: "failed" });
    });
    expect(h.coordinator.view().workers[0]).toMatchObject({
      status: "not_started",
      reason: "acp_worker_limit",
    });
  });
});
