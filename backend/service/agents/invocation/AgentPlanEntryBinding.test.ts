import { describe, expect, it } from "vitest";

import { bindEntryInputs, entryValues } from "./AgentPlanEntryBinding";

const text = (
  value: string,
): { readonly type: "text"; readonly text: string } => ({
  type: "text",
  text: value,
});

const plan = stub<never>({
  nodes: [
    {
      id: "start",
      type: "start",
      inputs: [
        { name: "a", type: "text", isRequired: false, defaultValue: text("d") },
      ],
    },
    { id: "bare", type: "start" },
    {
      id: "in",
      type: "jump",
      direction: "in",
      name: "In",
      isEnabled: true,
      inputs: [
        { name: "b", type: "text", isRequired: false, defaultValue: null },
      ],
    },
    { id: "task", type: "task" },
  ],
});

describe("entryValues", () => {
  it("offers the defaults of entries that were not called", () => {
    const values = entryValues(plan);

    expect(values.get("start")).toEqual({ a: text("d") });
    expect(values.get("bare")).toEqual({});
    expect(values.get("in")).toEqual({ b: null });
    expect(values.has("task")).toBe(false);
  });

  it("offers the inputs of the called entry", () => {
    const values = entryValues(plan, {
      entryNodeId: "in",
      inputs: { b: text("x") },
    });

    expect(values.get("in")).toEqual({ b: text("x") });
    expect(values.get("start")).toEqual({ a: text("d") });
  });
});

describe("bindEntryInputs", () => {
  const values = new Map([["start", { a: text("v") }]]);

  it("replaces an entry port binding with a literal, deeply", () => {
    const source = stub<never>({
      nodes: [
        {
          id: "x",
          bindings: [
            { kind: "port", nodeId: "start", port: "entry:a" },
            { kind: "port", nodeId: "start", port: "entry:missing" },
          ],
        },
      ],
    });

    const bound = bindEntryInputs(source, values) as unknown as {
      nodes: { bindings: unknown[] }[];
    };

    expect(bound.nodes[0]?.bindings).toEqual([
      { kind: "literal", value: text("v") },
      { kind: "literal", value: null },
    ]);
  });

  it.each([
    ["another kind", { kind: "literal", value: 1 }],
    ["a port without node", { kind: "port", port: "entry:a" }],
    ["a port without name", { kind: "port", nodeId: "start" }],
    [
      "a port of an unknown entry",
      { kind: "port", nodeId: "zzz", port: "entry:a" },
    ],
    [
      "a port that is no entry port",
      { kind: "port", nodeId: "start", port: "return:a" },
    ],
    ["a non-string node", { kind: "port", nodeId: 1, port: "entry:a" }],
    ["a non-string port", { kind: "port", nodeId: "start", port: 1 }],
  ])("leaves %s untouched", (label, binding) => {
    const bound = bindEntryInputs(stub<never>({ nodes: [binding] }), values);

    expect(bound).toEqual({ nodes: [binding] });
  });

  it("keeps scalars", () => {
    expect(
      bindEntryInputs(stub<never>({ nodes: [], name: "n", count: 2 }), values),
    ).toEqual({
      nodes: [],
      name: "n",
      count: 2,
    });
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
