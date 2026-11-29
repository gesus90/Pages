import { describe, expect, it } from "vitest";

import {
  memoryEntryData,
  memoryEntryLines,
  memorySnapshotLine,
  memoryTurnBlock,
} from "./SwarmMemoryText";

import type {
  AgentPlanSwarmMemoryEntry,
  AgentPlanSwarmMemorySnapshot,
} from "@/definition/AgentPlanSwarmMemory";

function entry(
  overrides: Partial<AgentPlanSwarmMemoryEntry> = {},
): AgentPlanSwarmMemoryEntry {
  return {
    revision: 3,
    eventId: "event",
    author: "H1",
    kind: "finding",
    text: 'He said "hi"\nnext',
    isRedacted: false,
    supersededBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function snapshot(
  overrides: Partial<AgentPlanSwarmMemorySnapshot> = {},
): AgentPlanSwarmMemorySnapshot {
  return {
    text: "state",
    revision: 2,
    version: 1,
    contradictions: [],
    updatedAt: null,
    ...overrides,
  };
}

const NO_ENTRIES = {
  revision: 5,
  readRevision: 1,
  entries: [],
  olderHint: null,
} as const;

describe("memoryEntryData", () => {
  it("keeps only author, kind, revision and text", () => {
    expect(memoryEntryData(entry())).toEqual({
      author: "H1",
      kind: "finding",
      revision: 3,
      text: 'He said "hi"\nnext',
    });
  });

  it("marks a superseded entry", () => {
    expect(memoryEntryData(entry({ supersededBy: 2 }))).toMatchObject({
      superseded: true,
    });
  });
});

describe("memoryEntryLines and memorySnapshotLine", () => {
  it("writes one escaped JSON object per line", () => {
    const lines = memoryEntryLines([
      memoryEntryData(entry()),
      memoryEntryData(entry({ revision: 4 })),
    ]).split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({ revision: 3 });
  });

  it("writes the snapshot as one object", () => {
    expect(
      JSON.parse(memorySnapshotLine(snapshot({ contradictions: ["a"] }))),
    ).toEqual({
      kind: "snapshot",
      version: 1,
      revision: 2,
      text: "state",
      contradictions: ["a"],
    });
  });
});

describe("memoryTurnBlock", () => {
  it("is empty without snapshot, entries and hint", () => {
    expect(memoryTurnBlock({ ...NO_ENTRIES, snapshot: null })).toBe("");
  });

  it("says there are no entries when a snapshot without content is asked for", () => {
    expect(
      memoryTurnBlock({
        ...NO_ENTRIES,
        snapshot: snapshot({ text: "" }),
      }),
    ).toBe("## Shared memory\nRevision 5; no entries yet.");
  });

  it("shows a snapshot with text, entries and the hint", () => {
    const block = memoryTurnBlock({
      revision: 5,
      readRevision: 1,
      snapshot: snapshot(),
      entries: [memoryEntryData(entry())],
      olderHint: "more",
    });
    expect(block).toContain("you had read up to revision 1");
    expect(block).toContain('"kind":"snapshot"');
    expect(block).toContain('"author":"H1"');
    expect(block.endsWith("more")).toBe(true);
  });

  it("shows a snapshot that only has contradictions", () => {
    const block = memoryTurnBlock({
      ...NO_ENTRIES,
      snapshot: snapshot({ text: "", contradictions: ["x"] }),
    });
    expect(block).toContain('"contradictions":["x"]');
  });

  it("omits the snapshot when none is passed but entries exist", () => {
    const block = memoryTurnBlock({
      ...NO_ENTRIES,
      snapshot: null,
      entries: [memoryEntryData(entry())],
    });
    expect(block).not.toContain('"kind":"snapshot"');
  });

  it("shows only the hint when nothing else is new", () => {
    const block = memoryTurnBlock({
      ...NO_ENTRIES,
      snapshot: null,
      olderHint: "older",
    });
    expect(block.endsWith("\nolder")).toBe(true);
  });
});
