import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";
import { PLAN_SWARM_MEMORY_LIMITS } from "@/definition/AgentPlanSwarmMemory";

import { SwarmMemory } from "./SwarmMemory";

import type { AgentPlanSwarmMemoryEntry } from "@/definition/AgentPlanSwarmMemory";
import type { SwarmMemoryStore } from "./SwarmMemory";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const KEY = { runId: "run", nodeId: "node" };
const SNAPSHOT = {
  text: "snap",
  revision: 2,
  version: 1,
  contradictions: [],
  updatedAt: null,
};

function stored(
  overrides: Partial<AgentPlanSwarmMemoryEntry> = {},
): AgentPlanSwarmMemoryEntry {
  return {
    revision: 1,
    eventId: "e",
    author: "H1",
    kind: "finding",
    text: "text",
    isRedacted: false,
    supersededBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

type Mocked = { [Name in keyof SwarmMemoryStore]: ReturnType<typeof vi.fn> };

function setup(workersPublish = true): {
  readonly store: Mocked;
  readonly memory: SwarmMemory;
} {
  const store: Mocked = {
    publish: vi.fn(),
    reject: vi.fn().mockResolvedValue(undefined),
    compact: vi.fn(),
    state: vi.fn().mockResolvedValue({ revision: 9, snapshot: SNAPSHOT }),
    changes: vi.fn().mockResolvedValue([]),
    latest: vi.fn().mockResolvedValue([]),
    readRevision: vi.fn().mockResolvedValue(0),
    markRead: vi.fn().mockResolvedValue(undefined),
  };
  return {
    store,
    memory: new SwarmMemory(store as unknown as SwarmMemoryStore, KEY, {
      workersPublish,
      now: () => 0,
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("SwarmMemory.publish", () => {
  it("stores an entry and keeps a given event id", async () => {
    const { store, memory } = setup();
    store.publish.mockResolvedValue({
      status: "published",
      entry: stored({ isRedacted: true }),
    });
    const answer = await memory.publish("H1", {
      kind: "finding",
      text: "key=abc",
      eventId: "mine",
    });
    expect(answer).toMatchObject({ status: "published", isRedacted: true });
    expect(store.publish.mock.calls[0]?.[0]).toMatchObject({
      eventId: "mine",
      author: "H1",
      createdAt: "1970-01-01T00:00:00.000Z",
    });
    expect(store.publish.mock.calls[0]?.[1]).toEqual({
      node: PLAN_SWARM_MEMORY_LIMITS.nodeEntries,
      author: PLAN_SWARM_MEMORY_LIMITS.workerEntries,
    });
  });

  it("generates an event id and sets no author limit for main", async () => {
    const { store, memory } = setup();
    store.publish.mockResolvedValue({
      status: "duplicate",
      entry: stored(),
    });
    const answer = await memory.publish("main", {
      kind: "decision",
      text: "go",
    });
    expect(answer).toMatchObject({ status: "duplicate" });
    expect(store.publish.mock.calls[0]?.[0].eventId).toMatch(/-/u);
    expect(store.publish.mock.calls[0]?.[1].author).toBeNull();
  });

  it.each([
    ["event_conflict", "swarm_memory_event_conflict"],
    ["node_limit", "swarm_memory_node_full"],
    ["worker_limit", "swarm_memory_worker_full"],
  ])("refuses on %s and keeps the entry", async (status, code) => {
    const { store, memory } = setup();
    store.publish.mockResolvedValue({ status });
    await expect(
      memory.publish("H1", { kind: "finding", text: "x" }),
    ).resolves.toMatchObject({ status: "refused", code });
    expect(store.reject).toHaveBeenCalledWith(
      KEY,
      expect.objectContaining({ reason: code }),
    );
  });

  it("refuses helpers when they may not publish", async () => {
    const { memory } = setup(false);
    await expect(
      memory.publish("H1", { kind: "finding", text: "x" }),
    ).resolves.toMatchObject({ code: "swarm_memory_publish_disabled" });
  });

  it("refuses a helper kind that belongs to main", async () => {
    const { memory } = setup();
    await expect(
      memory.publish("H1", { kind: "decision", text: "x" }),
    ).resolves.toMatchObject({ code: "swarm_memory_kind_forbidden" });
  });

  it("refuses empty text", async () => {
    const { memory } = setup();
    await expect(
      memory.publish("main", { kind: "status", text: "  " }),
    ).resolves.toMatchObject({ code: "swarm_memory_text_missing" });
  });

  it("refuses too long text and stores a truncated rejection", async () => {
    const { store, memory } = setup();
    const long = "ä".repeat(PLAN_SWARM_MEMORY_LIMITS.entryCharacters + 1);
    await expect(
      memory.publish("main", { kind: "status", text: long }),
    ).resolves.toMatchObject({ code: "swarm_memory_entry_too_long" });
    expect(Array.from(store.reject.mock.calls[0]?.[1].text)).toHaveLength(
      PLAN_SWARM_MEMORY_LIMITS.entryCharacters,
    );
  });

  it("still refuses when keeping the rejection fails", async () => {
    const { store, memory } = setup();
    store.reject.mockRejectedValue(new Error("down"));
    await expect(
      memory.publish("main", { kind: "status", text: "" }),
    ).resolves.toMatchObject({ status: "refused" });
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("reports an unreachable database", async () => {
    const { store, memory } = setup();
    store.publish.mockRejectedValue(new Error("down"));
    await expect(
      memory.publish("main", { kind: "status", text: "x" }),
    ).resolves.toMatchObject({ code: "swarm_memory_unavailable" });
  });
});

describe("SwarmMemory.read", () => {
  it("shows the newest current entries oldest first and marks read", async () => {
    const { store, memory } = setup();
    store.latest.mockResolvedValue([
      stored({ revision: 4 }),
      stored({ revision: 3, supersededBy: 1 }),
      stored({ revision: 2 }),
    ]);
    const answer = await memory.read("H1");
    expect(answer).toMatchObject({ revision: 9, more: null });
    expect(
      "entries" in answer && answer.entries.map((e) => e.revision),
    ).toEqual([2, 4]);
    expect(store.markRead).toHaveBeenCalledWith(KEY, "H1", 9);
  });

  it("hints at more entries and does not mark read", async () => {
    const { store, memory } = setup();
    store.latest.mockResolvedValue(
      Array.from({ length: PLAN_SWARM_MEMORY_LIMITS.changesPage + 1 }, (_, i) =>
        stored({ revision: i + 3 }),
      ),
    );
    const answer = await memory.read("H1");
    expect("more" in answer && answer.more).toContain("sinceRevision 2");
    expect(store.markRead).not.toHaveBeenCalled();
  });

  it("reports an unreachable database", async () => {
    const { store, memory } = setup();
    store.state.mockRejectedValue(new Error("down"));
    await expect(memory.read("H1")).resolves.toMatchObject({
      code: "swarm_memory_unavailable",
    });
  });
});

describe("SwarmMemory.changes", () => {
  it("starts after the agent's revision by default and marks the last read", async () => {
    const { store, memory } = setup();
    store.readRevision.mockResolvedValue(4);
    store.changes.mockResolvedValue([
      stored({ revision: 5 }),
      stored({ revision: 6 }),
    ]);
    await expect(memory.changes("H1", {})).resolves.toEqual({
      revision: 9,
      entries: [
        expect.objectContaining({ revision: 5 }),
        expect.objectContaining({ revision: 6 }),
      ],
      hasMore: false,
    });
    expect(store.changes).toHaveBeenCalledWith(KEY, 4, 21);
    expect(store.markRead).toHaveBeenCalledWith(KEY, "H1", 6);
  });

  it("uses the given revision, caps the limit and reports more", async () => {
    const { store, memory } = setup();
    store.changes.mockResolvedValue([
      stored({ revision: 2 }),
      stored({ revision: 3 }),
    ]);
    const answer = await memory.changes("H1", {
      sinceRevision: 1,
      limit: 1000,
    });
    expect(store.readRevision).not.toHaveBeenCalled();
    expect(store.changes).toHaveBeenCalledWith(
      KEY,
      1,
      PLAN_SWARM_MEMORY_LIMITS.changesPage + 1,
    );
    expect(answer).toMatchObject({ hasMore: false });
  });

  it("marks nothing read without entries and reports more", async () => {
    const { store, memory } = setup();
    await memory.changes("H1", { sinceRevision: 0, limit: 1 });
    expect(store.markRead).not.toHaveBeenCalled();
    store.changes.mockResolvedValue([stored(), stored({ revision: 2 })]);
    await expect(
      memory.changes("H1", { sinceRevision: 0, limit: 1 }),
    ).resolves.toMatchObject({ hasMore: true });
  });

  it("reports an unreachable database", async () => {
    const { store, memory } = setup();
    store.readRevision.mockRejectedValue(new Error("down"));
    await expect(memory.changes("H1", {})).resolves.toMatchObject({
      code: "swarm_memory_unavailable",
    });
  });
});

describe("SwarmMemory.compact", () => {
  const input = {
    expectedVersion: 1,
    snapshot: "sk-abcdefghijklmnopqrstuvwx",
    contradictions: ["a"],
    supersede: [1],
  };

  it("forbids helpers", async () => {
    const { memory } = setup();
    await expect(memory.compact("H1", input)).resolves.toMatchObject({
      code: "swarm_memory_forbidden",
    });
  });

  it("stores the redacted snapshot", async () => {
    const { store, memory } = setup();
    store.compact.mockResolvedValue({
      status: "compacted",
      snapshot: { ...SNAPSHOT, version: 2, revision: 8 },
      superseded: [1],
    });
    await expect(memory.compact("main", input)).resolves.toEqual({
      status: "compacted",
      version: 2,
      revision: 8,
      superseded: [1],
    });
    expect(store.compact.mock.calls[0]?.[0].text).toBe("[redacted]");
  });

  it("refuses a version conflict", async () => {
    const { store, memory } = setup();
    store.compact.mockResolvedValue({ status: "version_conflict", version: 5 });
    const answer = await memory.compact("main", input);
    expect(answer).toMatchObject({ code: "swarm_memory_version_conflict" });
    expect("message" in answer && answer.message).toContain("version is 5");
  });

  it("refuses a too long snapshot", async () => {
    const { memory } = setup();
    await expect(
      memory.compact("main", {
        ...input,
        snapshot: "x".repeat(PLAN_SWARM_MEMORY_LIMITS.snapshotCharacters + 1),
      }),
    ).resolves.toMatchObject({ code: "swarm_memory_snapshot_too_long" });
  });

  it("refuses a too long contradiction", async () => {
    const { memory } = setup();
    await expect(
      memory.compact("main", {
        ...input,
        contradictions: [
          "x".repeat(PLAN_SWARM_MEMORY_LIMITS.contradictionCharacters + 1),
        ],
      }),
    ).resolves.toMatchObject({ code: "swarm_memory_contradiction_too_long" });
  });

  it("reports an unreachable database", async () => {
    const { store, memory } = setup();
    store.compact.mockRejectedValue(new Error("down"));
    await expect(memory.compact("main", input)).resolves.toMatchObject({
      code: "swarm_memory_unavailable",
    });
  });
});

describe("SwarmMemory.revision", () => {
  it("returns the newest revision or null", async () => {
    const { store, memory } = setup();
    await expect(memory.revision()).resolves.toBe(9);
    store.state.mockRejectedValue(new Error("down"));
    await expect(memory.revision()).resolves.toBeNull();
  });
});
