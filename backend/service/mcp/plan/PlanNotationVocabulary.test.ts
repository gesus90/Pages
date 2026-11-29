import { describe, expect, it } from "vitest";

import {
  allPlanNotationNodes,
  isPlanNotationIdentifier,
  isPlanNotationNodeType,
  planNotationInputs,
} from "./PlanNotationVocabulary";

/** A controlled double for a collaborator the test does not exercise. */
function double(value: unknown): never {
  return value as never;
}

const AT = { x: 0, y: 0 };

describe("isPlanNotationNodeType", () => {
  it("knows the types of the notation", () => {
    expect(isPlanNotationNodeType("agent")).toBe(true);
    expect(isPlanNotationNodeType("git_closeout")).toBe(true);
    expect(isPlanNotationNodeType("cluster")).toBe(false);
  });
});

describe("isPlanNotationIdentifier", () => {
  it("accepts DOT identifiers that are no keywords", () => {
    expect(isPlanNotationIdentifier("node_1.a")).toBe(true);
    expect(isPlanNotationIdentifier("Digraph")).toBe(false);
    expect(isPlanNotationIdentifier("1a")).toBe(false);
    expect(isPlanNotationIdentifier("a b")).toBe(false);
  });
});

describe("planNotationInputs", () => {
  const agents = [
    {
      id: "a1",
      configuration: {
        parameters: [{ name: "goal", type: "text" }],
        directoryParameter: null,
      },
    },
  ] as never;

  function inputs(node: Record<string, unknown>): [string, unknown][] {
    return [...planNotationInputs(double({ ...AT, ...node }), agents)];
  }

  it("names the inputs of every kind of node", () => {
    expect(inputs({ id: "l", type: "loop" })).toEqual([
      ["runs", "number"],
      ["while", null],
    ]);
    expect(
      inputs({
        id: "j",
        type: "jump",
        direction: "out",
        inputs: [{ name: "p", type: "number" }],
      }),
    ).toEqual([["p", "number"]]);
    expect(inputs({ id: "s", type: "signal", payloadType: "text" })).toEqual([
      ["payload", "text"],
    ]);
    expect(inputs({ id: "s", type: "signal" })).toEqual([]);
    expect(
      inputs({ id: "e", type: "end", returns: [{ name: "r", type: "text" }] }),
    ).toEqual([["r", "text"]]);
    expect(inputs({ id: "e", type: "end" })).toEqual([]);
    expect(inputs({ id: "g", type: "git_closeout" })).toEqual(
      expect.any(Array),
    );
    expect(
      inputs({ id: "a", type: "agent", agentId: "a1", bindings: {} }),
    ).toEqual([["goal", "text"]]);
  });
});

describe("allPlanNotationNodes", () => {
  it("lists frames before their members, loop groups included", () => {
    const agent = (id: string): Record<string, unknown> => ({
      id,
      type: "agent",
    });
    const nodes = [
      { id: "plain", type: "end" },
      {
        id: "g",
        type: "group",
        steps: [agent("g1")],
        decisions: [{ id: "gd", type: "decision" }],
      },
      { id: "g2", type: "group", steps: [] },
      {
        id: "l",
        type: "loop",
        steps: [
          agent("l1"),
          {
            id: "lg",
            type: "group",
            steps: [agent("lg1")],
            decisions: [{ id: "lgd", type: "decision" }],
          },
          { id: "lg2", type: "group", steps: [] },
        ],
        decisions: [{ id: "ld", type: "decision" }],
      },
      { id: "l2", type: "loop", steps: [] },
    ];
    expect(
      allPlanNotationNodes(double({ nodes })).map((node) => node.id),
    ).toEqual([
      "plain",
      "g",
      "g1",
      "gd",
      "g2",
      "l",
      "l1",
      "lg",
      "lg1",
      "lgd",
      "lg2",
      "ld",
      "l2",
    ]);
  });
});
