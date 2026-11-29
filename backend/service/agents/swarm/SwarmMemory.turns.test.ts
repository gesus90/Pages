import { beforeEach, describe, expect, it, vi } from "vitest";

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
  revision: number,
  overrides: Partial<AgentPlanSwarmMemoryEntry> = {},
): AgentPlanSwarmMemoryEntry {
  return {
    revision,
    eventId: `e${String(revision)}`,
    author: "H2",
    kind: "finding",
    text: "text",
    isRedacted: false,
    supersededBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

type Mocked = { [Name in keyof SwarmMemoryStore]: ReturnType<typeof vi.fn> };

function setup(): { readonly store: Mocked; readonly memory: SwarmMemory } {
  const store: Mocked = {
    publish: vi.fn(),
    reject: vi.fn(),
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
      workersPublish: true,
      now: () => 0,
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("SwarmMemory.appended", () => {
  it("returns null when nothing is new", async () => {
    const { store, memory } = setup();
    await expect(memory.appended("H1")).resolves.toBeNull();
    expect(store.markRead).not.toHaveBeenCalled();
  });

  it("returns entries of others and skips the agent's own", async () => {
    const { store, memory } = setup();
    store.changes.mockResolvedValue([stored(1, { author: "H1" }), stored(2)]);
    const answer = await memory.appended("H1");
    expect(answer?.entries.map((e) => e.revision)).toEqual([2]);
    expect(answer?.more).toBeNull();
    expect(store.markRead).toHaveBeenCalledWith(KEY, "H1", 2);
  });

  it("returns only a hint when only own entries were skipped but the page is full", async () => {
    const { store, memory } = setup();
    store.changes.mockResolvedValue(
      Array.from({ length: 50 }, (_, i) => stored(i + 1, { author: "H1" })),
    );
    const answer = await memory.appended("H1");
    expect(answer?.entries).toEqual([]);
    expect(answer?.more).toContain("sinceRevision 50");
  });

  it("stops at the entry count", async () => {
    const { store, memory } = setup();
    store.changes.mockResolvedValue(
      Array.from({ length: 7 }, (_, i) => stored(i + 1)),
    );
    const answer = await memory.appended("H1");
    expect(answer?.entries).toHaveLength(
      PLAN_SWARM_MEMORY_LIMITS.appendedEntries,
    );
    expect(answer?.more).toContain("sinceRevision 5");
  });

  it("stops at the character budget", async () => {
    const { store, memory } = setup();
    const text = "x".repeat(1000);
    store.changes.mockResolvedValue([stored(1, { text }), stored(2, { text })]);
    const answer = await memory.appended("H1");
    expect(answer?.entries).toHaveLength(1);
    expect(answer?.more).not.toBeNull();
  });

  it("returns null when the database fails", async () => {
    const { store, memory } = setup();
    store.readRevision.mockRejectedValue(new Error("down"));
    await expect(memory.appended("H1")).resolves.toBeNull();
  });
});

describe("SwarmMemory.turnBlock", () => {
  it("is empty without a snapshot request and without news", async () => {
    const { memory } = setup();
    await expect(memory.turnBlock("H1", { withSnapshot: false })).resolves.toBe(
      "",
    );
  });

  it("shows the snapshot and new entries oldest first and marks read", async () => {
    const { store, memory } = setup();
    store.readRevision.mockResolvedValue(1);
    store.latest.mockResolvedValue([
      stored(4),
      stored(3, { author: "H1" }),
      stored(2),
    ]);
    const block = await memory.turnBlock("H1", { withSnapshot: true });
    expect(block).toContain('"kind":"snapshot"');
    expect(block.indexOf('"revision":2')).toBeLessThan(
      block.indexOf('"revision":4'),
    );
    expect(block).not.toContain("sinceRevision");
    expect(store.markRead).toHaveBeenCalledWith(KEY, "H1", 9);
  });

  it("does not mark read when the agent is up to date", async () => {
    const { store, memory } = setup();
    store.readRevision.mockResolvedValue(9);
    await memory.turnBlock("H1", { withSnapshot: true });
    expect(store.markRead).not.toHaveBeenCalled();
  });

  it("hints at older entries beyond the character budget", async () => {
    const { store, memory } = setup();
    const text = "x".repeat(2000);
    store.latest.mockResolvedValue([stored(3, { text }), stored(2, { text })]);
    const block = await memory.turnBlock("H1", { withSnapshot: false });
    expect(block).toContain("sinceRevision 0");
    expect(block.match(/"author":"H2"/gu)).toHaveLength(1);
  });

  it("hints when a full page was read", async () => {
    const { store, memory } = setup();
    store.latest.mockResolvedValue(
      Array.from({ length: 50 }, (_, i) => stored(i + 1, { author: "H1" })),
    );
    const block = await memory.turnBlock("H1", { withSnapshot: false });
    expect(block).toContain("sinceRevision 0");
  });

  it("is empty when the database fails", async () => {
    const { store, memory } = setup();
    store.state.mockRejectedValue(new Error("down"));
    await expect(memory.turnBlock("H1", { withSnapshot: true })).resolves.toBe(
      "",
    );
  });
});

describe("secret redaction", () => {
  const secrets = [
    "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----",
    "-----BEGIN PRIVATE KEY-----\nunterminated",
    "sk-ant-abcdefghijklmnopqrstu",
    "eyJabcdefghi.eyJabcdefghi.abcdefghij",
    "Bearer abcdefghijklmnopqrstuv",
    "postgres://user:pw@host/db",
    'API_TOKEN="abc def"',
    "password: 'x y'",
    "password: plain",
  ];

  it.each(secrets)("blacks out %j", async (secret) => {
    const { store, memory } = setup();
    store.publish.mockImplementation((row: { text: string }) => ({
      status: "published",
      entry: stored(1, { text: row.text, isRedacted: true }),
    }));
    const answer = await memory.publish("main", {
      kind: "status",
      text: `before ${secret} after`,
    });
    expect(JSON.stringify(answer)).toContain("[redacted]");
    expect(JSON.stringify(answer)).not.toContain("pw@");
    expect(JSON.stringify(answer)).not.toContain("plain");
  });
});
