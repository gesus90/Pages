import { describe, expect, it } from "vitest";

import { previewPlanNotation } from "./PlanNotationPreview";

import type { AgentPlanInput } from "@/definition/AgentPlan";

const AT = { x: 0, y: 0 };

function edge(from: string, to: string): Record<string, string> {
  return { from, to, fromPort: "flow-out", toPort: "flow-in" };
}

function step(id: string, extra: Record<string, unknown> = {}): unknown {
  return {
    id,
    type: "agent",
    agentId: "a",
    personalAgentId: null,
    instruction: "",
    bindings: {},
    ...AT,
    ...extra,
  };
}

function plan(nodes: unknown[], edges: unknown[] = []): AgentPlanInput {
  const stored: unknown = { name: "P", nodes, edges };
  return stored as never;
}

describe("previewPlanNotation", () => {
  it("reports nothing for an equal plan, whatever the places", () => {
    const stored = plan([step("a")]);
    const proposed = plan([step("a", { x: 5, y: 9 })]);
    expect(previewPlanNotation(stored, proposed)).toEqual({
      nodes: { added: [], changed: [], removed: [] },
      edges: { added: [], removed: [] },
      fields: [],
    });
  });

  it("reports added, removed and changed nodes and fields", () => {
    const result = previewPlanNotation(
      plan([step("a", { instruction: "x" }), step("gone")]),
      plan([step("a", { instruction: "y", role: "closeout" }), step("new")]),
    );
    expect(result.nodes).toEqual({
      added: ["new"],
      changed: ["a"],
      removed: ["gone"],
    });
    expect(result.fields).toEqual(
      expect.arrayContaining([
        { nodeId: "a", field: "instruction" },
        { nodeId: "a", field: "role" },
      ]),
    );
  });

  it("counts edges of every level, each repetition", () => {
    const group = (steps: unknown[], edges?: unknown[]): unknown => ({
      id: "g",
      type: "group",
      name: "g",
      parameters: [],
      steps,
      ...(edges === undefined ? {} : { edges }),
      bindings: {},
      ...AT,
    });
    const loop = (steps: unknown[], edges: unknown[]): unknown => ({
      id: "l",
      type: "loop",
      name: "l",
      steps,
      edges,
      bindings: {},
      ...AT,
    });
    const stored = plan(
      [
        group([step("m1"), step("m2")]),
        loop([step("k1"), step("k2")], [edge("k1", "k2")]),
      ],
      [edge("a", "b"), edge("a", "b")],
    );
    const proposed = plan(
      [
        group([step("m1"), step("m2")], []),
        loop([step("k1"), step("k2")], [edge("k1", "k2"), edge("k2", "k1")]),
      ],
      [edge("a", "b")],
    );
    const result = previewPlanNotation(stored, proposed);
    expect(result.edges.added).toEqual([edge("k2", "k1")]);
    expect(result.edges.removed).toEqual([edge("a", "b"), edge("m1", "m2")]);
  });

  it("reports a node that moved into another frame", () => {
    const frame = (steps: unknown[]): unknown => ({
      id: "g",
      type: "group",
      name: "g",
      parameters: [],
      steps,
      edges: [],
      bindings: {},
      ...AT,
    });
    const result = previewPlanNotation(
      plan([frame([step("m")])]),
      plan([frame([]), step("m")]),
    );
    expect(result.fields).toEqual([{ nodeId: "m", field: "container" }]);
    expect(result.nodes.changed).toEqual(["m"]);
  });
});
