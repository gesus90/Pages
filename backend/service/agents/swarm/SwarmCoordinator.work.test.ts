import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { SwarmBoard } from "./SwarmBoard";
import { SwarmCoordinator } from "./SwarmCoordinator";
import { SwarmStartError } from "./SwarmPorts";

import type {
  SwarmOpenedWorker,
  SwarmTurn,
  SwarmWorkerSession,
} from "./SwarmPorts";
import type { SwarmMemory } from "./SwarmMemory";
import type { SwarmWorkspaceState } from "./SwarmWorkspaceState";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const WORKER = {
  provider: "opencode",
  model: "helper",
  access: "read_only",
} as const;

const clock = { now: 5_000 };

const DONE: SwarmTurn = { output: "fine", failure: null, errorCode: null };

function stateOf(
  entries: Record<string, string> = {},
  head = "h",
): SwarmWorkspaceState {
  return { head, index: "i", entries: new Map(Object.entries(entries)) };
}

interface Parts {
  readonly coordinator: SwarmCoordinator;
  readonly controller: AbortController;
  readonly open: Mock;
  readonly snapshot: Mock;
  readonly run: ReturnType<typeof vi.fn>;
  readonly close: ReturnType<typeof vi.fn>;
  readonly firstTurn: { resolve: (turn: SwarmTurn) => void };
  readonly turnBlock: ReturnType<typeof vi.fn>;
}

function build(withMemory = false, leaseMs = 1000): Parts {
  clock.now = 5_000;
  const controller = new AbortController();
  const close = vi.fn().mockResolvedValue(undefined);
  const run = vi.fn().mockResolvedValue(DONE);
  const firstTurn = deferred<SwarmTurn>();
  const session: SwarmWorkerSession = { run, close };
  const open = vi.fn(
    (
      ...args: [string, unknown, { readonly todos: (todos: []) => void }]
    ): Promise<SwarmOpenedWorker> => {
      args[2].todos([]);
      return Promise.resolve({ session, turn: firstTurn.promise });
    },
  );
  const snapshot = vi.fn().mockResolvedValue(stateOf());
  const turnBlock = vi.fn().mockResolvedValue("memory block");
  const coordinator = new SwarmCoordinator(
    {
      main: { provider: "claude_code", model: "main" },
      workers: [WORKER, WORKER],
      instruction: "global",
      stored: null,
      signal: controller.signal,
      memory: withMemory
        ? { store: memoryStore(turnBlock), revision: 0, workersPublish: true }
        : null,
    },
    {
      launcher: { open },
      probe: { snapshot },
      save: vi.fn().mockResolvedValue(undefined),
      now: () => clock.now,
      leaseMs,
    },
  );
  return {
    coordinator,
    controller,
    open,
    snapshot,
    run,
    close,
    firstTurn,
    turnBlock,
  };
}

/** A memory store double that only answers the turn block. */
function memoryStore(turnBlock: unknown): SwarmMemory {
  const double: unknown = { turnBlock };
  return double as SwarmMemory;
}

function assign(
  p: Parts,
  scope: readonly string[] = [],
  workerId: string | null = null,
  taskId: string | null = null,
): ReturnType<SwarmCoordinator["assign"]> {
  return p.coordinator.assign({ instruction: "do", workerId, scope, taskId });
}

async function ends(p: Parts, taskId: string): Promise<void> {
  await vi.waitFor(() => {
    expect(p.coordinator.result(taskId)).not.toMatchObject({
      status: "running",
    });
    expect(p.coordinator.result(taskId)).not.toMatchObject({
      status: "queued",
    });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

/** A promise together with the function that settles it. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  const resolvers: Array<(value: T) => void> = [];
  const promise = new Promise<T>((resolve) => {
    resolvers.push(resolve);
  });
  return {
    promise,
    resolve: (value) => {
      for (const resolve of resolvers) {
        resolve(value);
      }
    },
  };
}

describe("SwarmCoordinator task end", () => {
  it("finishes a task and reuses the helper session", async () => {
    const p = build(true);
    assign(p);
    p.firstTurn.resolve(DONE);
    await ends(p, "T1");
    expect(p.coordinator.result("T1")).toMatchObject({
      status: "done",
      result: "fine",
    });
    expect(p.turnBlock).toHaveBeenCalledWith("H1", { withSnapshot: true });
    assign(p, [], "H1");
    await ends(p, "T2");
    expect(p.run).toHaveBeenCalledTimes(1);
    expect(p.open).toHaveBeenCalledTimes(1);
    expect(p.turnBlock).toHaveBeenLastCalledWith("H1", { withSnapshot: false });
  });

  it.each([
    [
      { output: "", failure: "timeout", errorCode: null },
      "swarm_worker_timeout",
    ],
    [
      { output: "", failure: "failed", errorCode: "x".repeat(300) },
      "x".repeat(200),
    ],
    [{ output: "", failure: "failed", errorCode: null }, "swarm_worker_failed"],
  ] as const)("fails a task for a failed turn", async (turn, error) => {
    const p = build();
    assign(p);
    p.firstTurn.resolve(turn);
    await ends(p, "T1");
    expect(p.coordinator.result("T1")).toMatchObject({
      status: "failed",
      error,
    });
    expect(p.close).toHaveBeenCalledTimes(1);
    expect(p.coordinator.view().workers[0]?.session).toBeUndefined();
  });

  it("fails a task whose turn rejects", async () => {
    const p = build();
    assign(p);
    p.firstTurn.resolve = () => undefined;
    p.open.mockResolvedValueOnce({
      session: { run: p.run, close: p.close },
      turn: Promise.reject(new Error("crash")),
    });
    await ends(p, "T1");
    expect(p.coordinator.result("T1")).toMatchObject({
      status: "failed",
      error: "swarm_worker_failed",
    });
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("reports a violation outside the allowed area once", async () => {
    const p = build();
    p.snapshot
      .mockResolvedValueOnce(stateOf())
      .mockResolvedValueOnce(stateOf({ "other/a.ts": "1" }));
    assign(p, ["src"]);
    p.firstTurn.resolve(DONE);
    await ends(p, "T1");
    expect(p.coordinator.view().violations).toHaveLength(1);
    expect(p.coordinator.view().violations[0]).toMatchObject({
      kind: "outside",
      files: ["other/a.ts"],
    });
  });

  it("reports a head change and skips the check without a snapshot", async () => {
    const p = build();
    p.snapshot
      .mockResolvedValueOnce(stateOf())
      .mockResolvedValueOnce(stateOf({}, "moved"));
    assign(p);
    p.firstTurn.resolve(DONE);
    await ends(p, "T1");
    expect(p.coordinator.view().violations[0]).toMatchObject({ kind: "head" });
  });

  it("logs a failing probe and still ends the task", async () => {
    const p = build();
    p.snapshot.mockRejectedValue(new Error("git"));
    assign(p);
    p.firstTurn.resolve(DONE);
    await ends(p, "T1");
    expect(p.coordinator.result("T1")).toMatchObject({ status: "done" });
    expect(logCaughtError).toHaveBeenCalled();
    expect(p.coordinator.view().violations).toHaveLength(0);
  });

  it("drops the period when only the second snapshot fails", async () => {
    const p = build();
    p.snapshot
      .mockResolvedValueOnce(stateOf())
      .mockRejectedValueOnce(new Error("git"));
    assign(p);
    p.firstTurn.resolve(DONE);
    await ends(p, "T1");
    expect(p.coordinator.result("T1")).toMatchObject({ status: "done" });
  });
});

describe("SwarmCoordinator start failures", () => {
  it("records an unexpected start error as a helper that did not start", async () => {
    const p = build();
    p.open.mockRejectedValueOnce(new Error("spawn"));
    assign(p);
    await ends(p, "T1");
    expect(p.coordinator.view().workers[0]).toMatchObject({
      status: "not_started",
      reason: "swarm_worker_start_failed",
    });
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("cancels the task when the start is aborted", async () => {
    const p = build();
    p.open.mockImplementationOnce(() => {
      p.controller.abort();
      return Promise.reject(new SwarmStartError("late"));
    });
    assign(p);
    await ends(p, "T1");
    expect(p.coordinator.result("T1")).toMatchObject({ status: "cancelled" });
  });

  it("cancels a task whose signal ended before its turn started", async () => {
    const p = build();
    const gate = deferred<SwarmWorkspaceState>();
    p.snapshot.mockReturnValueOnce(gate.promise);
    assign(p);
    p.controller.abort();
    gate.resolve(stateOf());
    await ends(p, "T1");
    expect(p.coordinator.result("T1")).toMatchObject({ status: "cancelled" });
    expect(p.open).not.toHaveBeenCalled();
  });

  it("does not start anything after the signal ended", () => {
    const p = build();
    p.controller.abort();
    assign(p);
    expect(p.coordinator.result("T1")).toMatchObject({ status: "queued" });
    expect(p.open).not.toHaveBeenCalled();
  });
});

describe("SwarmCoordinator dispatch", () => {
  it("keeps a task waiting for a busy requested helper", async () => {
    const p = build();
    assign(p);
    await vi.waitFor(() => {
      expect(p.coordinator.result("T1")).toMatchObject({ status: "running" });
    });
    assign(p, ["b"], "H1");
    expect(p.coordinator.result("T2")).toMatchObject({ status: "queued" });
    p.firstTurn.resolve(DONE);
    await ends(p, "T2");
    expect(p.coordinator.result("T2")).toMatchObject({ status: "done" });
  });

  it("leaves a task queued while every helper is busy", async () => {
    const p = build();
    assign(p, ["a"]);
    assign(p, ["b"]);
    await vi.waitFor(() => {
      expect(p.coordinator.result("T2")).toMatchObject({ status: "running" });
    });
    assign(p, ["c"]);
    expect(p.coordinator.result("T3")).toMatchObject({ status: "queued" });
    p.firstTurn.resolve(DONE);
    await ends(p, "T3");
  });

  it("skips a task that already has a controller", async () => {
    const p = build();
    const gate = deferred<SwarmWorkspaceState>();
    p.snapshot.mockReturnValueOnce(gate.promise);
    assign(p, ["a"]);
    assign(p, ["b"]);
    gate.resolve(stateOf());
    p.firstTurn.resolve(DONE);
    await ends(p, "T1");
    await ends(p, "T2");
  });

  it("starts a requested helper that never started again", async () => {
    const p = build();
    p.open.mockRejectedValueOnce(new SwarmStartError("busy"));
    assign(p, [], "H2");
    await ends(p, "T1");
    assign(p, [], "H2", "T1");
    p.firstTurn.resolve(DONE);
    await ends(p, "T1");
    expect(p.coordinator.result("T1")).toMatchObject({ status: "done" });
  });
});

describe("SwarmCoordinator internals", () => {
  it("logs a task that fails outside its turn", async () => {
    const p = build(true);
    p.turnBlock.mockRejectedValueOnce(new Error("memory"));
    assign(p);
    await vi.waitFor(() => {
      expect(logCaughtError).toHaveBeenCalled();
    });
  });

  it("expires the lease of a helper that is no longer active", async () => {
    const p = build();
    assign(p);
    await vi.waitFor(() => {
      expect(p.coordinator.isWorkerActive("H1")).toBe(true);
    });
    p.coordinator.lock("H1", "a.ts");
    expect(p.coordinator.view().workers[0]?.locks).toEqual(["a.ts"]);
    clock.now += 5000;
    const spy = vi
      .spyOn(SwarmBoard.prototype, "worker")
      .mockReturnValue(undefined);
    try {
      p.coordinator.renewLeases();
    } finally {
      spy.mockRestore();
    }
    expect(p.coordinator.view().workers[0]?.locks).toEqual([]);
  });

  it("refuses a path another helper holds", async () => {
    const p = build();
    assign(p, ["a"]);
    assign(p, ["b"]);
    await vi.waitFor(() => {
      expect(p.coordinator.isWorkerActive("H2")).toBe(true);
    });
    p.coordinator.lock("H1", "x.ts");
    expect(p.coordinator.lock("H2", "x.ts")).toMatchObject({
      status: "taken",
      owner: "H1",
    });
  });

  it("does nothing for a task that left the board", async () => {
    const p = build();
    const spy = vi
      .spyOn(SwarmBoard.prototype, "task")
      .mockReturnValue(undefined);
    try {
      assign(p);
      await vi.waitFor(() => {
        expect(spy).toHaveBeenCalled();
      });
    } finally {
      spy.mockRestore();
    }
    expect(p.open).not.toHaveBeenCalled();
  });

  it("names tools without a known helper", async () => {
    const p = build();
    const spy = vi.spyOn(SwarmBoard.prototype, "worker");
    p.snapshot.mockImplementationOnce(() => {
      spy.mockReturnValue(undefined);
      return Promise.resolve(stateOf());
    });
    try {
      assign(p);
      await vi.waitFor(() => {
        expect(p.open).toHaveBeenCalled();
      });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("SwarmCoordinator shutdown", () => {
  it("ends helpers, cancels waiting tasks and keeps the board", async () => {
    const p = build();
    assign(p, ["a"]);
    assign(p, ["b"]);
    assign(p, ["c"]);
    await vi.waitFor(() => {
      expect(p.coordinator.result("T2")).toMatchObject({ status: "running" });
    });
    p.coordinator.renewLeases();
    p.controller.abort();
    const stopped = p.coordinator.shutdown();
    p.firstTurn.resolve(DONE);
    await stopped;
    expect(p.coordinator.result("T3")).toMatchObject({ status: "cancelled" });
    expect(p.coordinator.result("T1")).toMatchObject({ status: "cancelled" });
    expect(p.close).toHaveBeenCalled();
    expect(p.coordinator.view().workers[0]?.session?.endedAt).not.toBeNull();
    expect(p.coordinator.listLocks()).toHaveLength(0);
  });

  it("closes the session of an idle helper", async () => {
    const p = build();
    assign(p);
    p.firstTurn.resolve(DONE);
    await ends(p, "T1");
    await p.coordinator.shutdown();
    expect(p.close).toHaveBeenCalledTimes(1);
    expect(p.coordinator.view().workers[0]?.session).toBeUndefined();
  });

  it("tolerates a session that already ended", async () => {
    const p = build();
    assign(p);
    p.firstTurn.resolve({ output: "", failure: "failed", errorCode: null });
    await ends(p, "T1");
    await p.coordinator.shutdown();
    expect(p.coordinator.stored().locks).toEqual([]);
  });
});
