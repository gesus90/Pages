import { describe, expect, it } from "vitest";

import { emptyPlanSwarmMemory } from "@/definition/AgentPlanSwarmMemory";

import { swarmMemoryLog, swarmMemoryMarkdown } from "./SwarmMemoryMarkdown";

import type {
  AgentPlanSwarmMemoryEntry,
  AgentPlanSwarmMemoryView,
} from "@/definition/AgentPlanSwarmMemory";

const CONTEXT = { runId: "run-1", nodeId: "node-1" };

function entry(
  overrides: Partial<AgentPlanSwarmMemoryEntry>,
): AgentPlanSwarmMemoryEntry {
  return {
    revision: 1,
    eventId: "e",
    author: "main",
    kind: "decision",
    text: "# not a heading\nline two",
    isRedacted: false,
    supersededBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function filledView(): AgentPlanSwarmMemoryView {
  return {
    revision: 6,
    snapshot: {
      text: "consolidated",
      revision: 4,
      version: 2,
      contradictions: ["A vs B"],
      updatedAt: null,
    },
    entries: [
      entry({ revision: 1 }),
      entry({ revision: 2, kind: "finding", author: "H1" }),
      entry({ revision: 3, kind: "interface" }),
      entry({ revision: 4, kind: "blocker" }),
      entry({ revision: 5, kind: "status", supersededBy: 2 }),
    ],
    rejections: [
      {
        author: "H2",
        kind: "decision",
        text: "no",
        reason: "swarm_memory_kind_forbidden",
        createdAt: "2026-01-02T00:00:00.000Z",
      },
    ],
    reads: [{ agent: "H1", revision: 4 }],
  };
}

describe("swarmMemoryMarkdown", () => {
  it("renders an empty memory with placeholders", () => {
    const text = swarmMemoryMarkdown(emptyPlanSwarmMemory(), CONTEXT);
    expect(text).toContain("Run run-1 · node node-1 · revision 0");
    expect(text).toContain("No snapshot yet.");
    expect(text).not.toContain("Open contradictions");
    expect(text).not.toContain("Read up to");
    expect(text.match(/None\./gu)).toHaveLength(4);
  });

  it("renders snapshot, sections, quoted entries and reads", () => {
    const text = swarmMemoryMarkdown(filledView(), CONTEXT);
    expect(text).toContain("## Snapshot v2 (up to r4)");
    expect(text).toContain("> consolidated");
    expect(text).toContain("- A vs B");
    expect(text).toContain("> # not a heading\n> line two");
    expect(text).toContain("- H1: r4 (-2)");
    expect(text).not.toContain("superseded by");
  });
});

describe("swarmMemoryLog", () => {
  it("renders an empty log", () => {
    const text = swarmMemoryLog(emptyPlanSwarmMemory(), CONTEXT);
    expect(text).toContain("No entries yet.");
    expect(text).not.toContain("Refused entries");
  });

  it("renders superseded entries and refused entries", () => {
    const text = swarmMemoryLog(filledView(), CONTEXT);
    expect(text).toContain("superseded by snapshot v2");
    expect(text).toContain("## Refused entries");
    expect(text).toContain("swarm_memory_kind_forbidden");
  });
});
