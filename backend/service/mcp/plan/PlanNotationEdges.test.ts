import { describe, expect, it } from "vitest";

import {
  applyPlanNotationEdge,
  readPlanNotationEdgeSpec,
} from "./PlanNotationEdges";
import { PlanNotationAttributes } from "./PlanNotationAttributes";

import type { PlanNotationEdgeSpec } from "./PlanNotationEdges";

const AT = { x: 0, y: 0 };

const AGENTS = [
  {
    id: "a1",
    name: "Coder",
    configuration: {
      markdown: "",
      parameters: [
        {
          name: "goal",
          description: "",
          type: "text",
          isRequired: false,
          defaultValue: null,
        },
      ],
      directoryParameter: null,
    },
  },
];

function agent(id: string, extra = {}): Record<string, unknown> {
  return {
    id,
    ...AT,
    type: "agent",
    agentId: "a1",
    personalAgentId: null,
    instruction: "",
    bindings: {},
    ...extra,
  };
}

function script(id: string, outputs = 1): Record<string, unknown> {
  return {
    id,
    ...AT,
    type: "script",
    name: id,
    inputs: [{ name: "in", type: "text", isRequired: false }],
    outputs: Array.from({ length: outputs }, (_, index) => ({
      name: `o${index}`,
      type: "text",
    })),
    bindings: {},
  };
}

const NODES: Record<string, Record<string, unknown>> = {
  a: agent("a"),
  b: agent("b"),
  s1: script("s1"),
  s2: script("s2", 2),
  start: { id: "start", ...AT, type: "start" },
  param: { id: "param", ...AT, type: "parameter", name: "x" },
  task: { id: "task", ...AT, type: "task", taskId: "t1" },
  stack: { id: "stack", ...AT, type: "stack", name: "st", entries: [] },
  end: {
    id: "end",
    ...AT,
    type: "end",
    returns: [{ name: "r", type: "text" }],
    bindings: {},
  },
  signal: {
    id: "signal",
    ...AT,
    type: "signal",
    signalName: "go",
    payloadType: "text",
    bindings: {},
  },
  jump: {
    id: "jump",
    ...AT,
    type: "jump",
    direction: "out",
    inputs: [
      { name: "p", type: "text", isRequired: false, defaultValue: null },
    ],
    returns: [],
    bindings: {},
  },
  jumpIn: {
    id: "jumpIn",
    ...AT,
    type: "jump",
    direction: "in",
    inputs: [],
    isEnabled: true,
  },
  loop: {
    id: "loop",
    ...AT,
    type: "loop",
    name: "l",
    steps: [agent("member")],
    edges: [],
    bindings: {},
  },
  group: {
    id: "group",
    ...AT,
    type: "group",
    name: "g",
    steps: [],
    edges: [],
    bindings: {},
  },
  boolean: { id: "boolean", ...AT, type: "decision" },
  model: { id: "model", ...AT, type: "decision", mode: "model" },
  decided: {
    id: "decided",
    ...AT,
    type: "decision",
    input: { kind: "source", nodeId: "param" },
  },
};

/** A controlled double for a collaborator the test does not exercise. */
function double(value: unknown): never {
  return value as never;
}

function link(
  from: string,
  to: string,
  spec: Partial<PlanNotationEdgeSpec> = {},
  nodes: readonly string[] = Object.keys(NODES),
): unknown {
  const plan = {
    nodes: nodes.map((id) => NODES[id]),
    edges: [],
    globals: {},
  };
  return applyPlanNotationEdge(
    plan as never,
    { from, to },
    { spec: { isPrevious: false, ...spec }, agents: AGENTS as never },
  );
}

function linkNodes(
  nodes: readonly unknown[],
  ends: { readonly from: string; readonly to: string },
  spec: Partial<PlanNotationEdgeSpec>,
): unknown {
  return applyPlanNotationEdge(
    double({ nodes, edges: [], globals: {} }),
    ends,
    { spec: { isPrevious: false, ...spec }, agents: double(AGENTS) },
  );
}

function refusal(
  from: string,
  to: string,
  spec: Partial<PlanNotationEdgeSpec> = {},
): string {
  const result = link(from, to, spec) as { code?: string; nodeId?: string };
  return `${result.code ?? "ok"}@${result.nodeId ?? ""}`;
}

function nodeAfter(result: unknown, id: string): unknown {
  const plan = (result as { plan: { nodes: { id: string }[] } }).plan;
  return plan.nodes.find((node) => node.id === id);
}

describe("readPlanNotationEdgeSpec", () => {
  function spec(source: string): PlanNotationEdgeSpec {
    const attributes = new PlanNotationAttributes(
      [...source.matchAll(/(\w+)=(\w[\w:]*)/gu)].map(([, key, value]) => ({
        key: key ?? "",
        line: 1,
        column: 1,
        value: { kind: "identifier", text: value ?? "", line: 1, column: 1 },
      })),
      { nodeId: null, location: { line: 1, column: 1 } },
      { issues: [] },
    );
    return readPlanNotationEdgeSpec(attributes);
  }

  it("reads every key", () => {
    expect(
      spec("in=goal branch=true out=count port=entry:x previous=true"),
    ).toEqual({
      input: "goal",
      branch: "true",
      output: "count",
      port: "entry:x",
      isPrevious: true,
    });
    expect(spec("out=entry")).toEqual({ output: "content", isPrevious: false });
    expect(spec("")).toEqual({ isPrevious: false });
  });

  it("drops an invalid branch", () => {
    expect(spec("branch=sideways")).toEqual({ isPrevious: false });
  });
});

describe("flow and branch links", () => {
  it("adds a flow edge", () => {
    expect(link("a", "b")).toMatchObject({
      plan: { edges: [{ from: "a", to: "b" }] },
    });
  });

  it("refuses flow options without an input", () => {
    expect(refusal("a", "b", { output: "count" })).toBe("invalid_value@a");
    expect(refusal("a", "b", { port: "x" })).toBe("invalid_value@a");
    expect(refusal("a", "b", { isPrevious: true })).toBe("invalid_value@a");
  });

  it("refuses unknown nodes and flow around groups", () => {
    expect(refusal("ghost", "b")).toBe("unknown_node@ghost");
    expect(refusal("a", "ghost")).toBe("unknown_node@ghost");
    expect(refusal("a", "group")).toBe("unknown_port@group");
    expect(refusal("boolean", "a")).toBe("unknown_port@boolean");
  });

  it("branches out of decisions and failing jumps", () => {
    expect(link("boolean", "a", { branch: "true" })).toMatchObject({
      plan: { edges: [{ from: "boolean", to: "a" }] },
    });
    expect(link("jump", "a", { branch: "error" })).toMatchObject({
      plan: { edges: [{ from: "jump" }] },
    });
    expect(refusal("a", "b", { branch: "true" })).toBe("unknown_port@a");
    expect(refusal("boolean", "a", { branch: "error" })).toBe(
      "unknown_port@boolean",
    );
    expect(refusal("jump", "a", { branch: "true" })).toBe("unknown_port@jump");
  });

  it("refuses a branch together with an input", () => {
    expect(refusal("a", "b", { input: "goal", branch: "true" })).toBe(
      "invalid_value@a",
    );
  });
});

describe("wires", () => {
  it("refuses a port on a wire", () => {
    expect(refusal("a", "b", { input: "condition", port: "x" })).toBe(
      "invalid_value@a",
    );
    expect(refusal("a", "b", { input: "event", port: "x" })).toBe(
      "invalid_value@a",
    );
  });

  it("feeds a boolean decision from an agent", () => {
    expect(link("a", "boolean", { input: "condition" })).toHaveProperty("plan");
  });

  it("feeds a decision from sources and results", () => {
    expect(
      nodeAfter(link("param", "boolean", { input: "condition" }), "boolean"),
    ).toMatchObject({ input: { kind: "source", nodeId: "param" } });
    expect(
      nodeAfter(link("task", "boolean", { input: "condition" }), "boolean"),
    ).toMatchObject({ input: { kind: "source", nodeId: "task" } });
    expect(
      nodeAfter(link("a", "model", { input: "condition" }), "model"),
    ).toMatchObject({ input: { kind: "result", stepId: "a" } });
    expect(
      nodeAfter(link("s1", "boolean", { input: "condition" }), "boolean"),
    ).toMatchObject({ input: { kind: "result", stepId: "s1" } });
  });

  it("refuses wrong decision inputs", () => {
    expect(refusal("a", "b", { input: "condition" })).toBe("unknown_port@b");
    expect(refusal("a", "decided", { input: "condition" })).toBe(
      "duplicate_field@decided",
    );
    expect(refusal("end", "boolean", { input: "condition" })).toBe(
      "unknown_port@end",
    );
  });

  it("wires events into agents", () => {
    expect(link("a", "b", { input: "event" })).toHaveProperty("plan");
    expect(refusal("end", "b", { input: "event" })).toBe("unknown_port@end");
    expect(refusal("a", "boolean", { input: "event" })).toBe(
      "unknown_port@boolean",
    );
  });
});

describe("data links", () => {
  it("binds the sources of values", () => {
    expect(nodeAfter(link("param", "a", { input: "goal" }), "a")).toMatchObject(
      {
        bindings: { goal: { kind: "source", nodeId: "param" } },
      },
    );
    expect(nodeAfter(link("task", "a", { input: "goal" }), "a")).toMatchObject({
      bindings: { goal: { kind: "source" } },
    });
    expect(nodeAfter(link("b", "a", { input: "goal" }), "a")).toMatchObject({
      bindings: { goal: { kind: "result", stepId: "b" } },
    });
    expect(
      nodeAfter(link("b", "a", { input: "goal", isPrevious: true }), "a"),
    ).toMatchObject({ bindings: { goal: { kind: "previous" } } });
    expect(
      nodeAfter(link("stack", "a", { input: "goal", output: "count" }), "a"),
    ).toMatchObject({ bindings: { goal: { kind: "stack", output: "count" } } });
    expect(nodeAfter(link("stack", "a", { input: "goal" }), "a")).toMatchObject(
      {
        bindings: { goal: { kind: "stack", output: "content" } },
      },
    );
    expect(
      nodeAfter(link("start", "a", { input: "goal", port: "entry:x" }), "a"),
    ).toMatchObject({ bindings: { goal: { kind: "port", port: "entry:x" } } });
    expect(
      nodeAfter(link("jump", "a", { input: "goal", port: "return:x" }), "a"),
    ).toMatchObject({ bindings: { goal: { kind: "port" } } });
  });

  it("refuses sources that offer no such value", () => {
    expect(refusal("a", "b", { input: "goal", port: "x" })).toBe(
      "unknown_port@a",
    );
    expect(
      refusal("start", "b", { input: "goal", port: "x", isPrevious: true }),
    ).toBe("unknown_port@start");
    expect(
      refusal("start", "b", { input: "goal", port: "x", output: "count" }),
    ).toBe("unknown_port@start");
    expect(refusal("param", "a", { input: "goal", output: "count" })).toBe(
      "unknown_port@param",
    );
    expect(refusal("param", "a", { input: "goal", isPrevious: true })).toBe(
      "unknown_port@param",
    );
    expect(refusal("end", "a", { input: "goal" })).toBe("unknown_port@end");
    expect(refusal("s2", "a", { input: "goal" })).toBe("unknown_port@s2");
    expect(refusal("a", "b", { input: "goal", output: "count" })).toBe(
      "unknown_port@a",
    );
    expect(refusal("stack", "a", { input: "goal", isPrevious: true })).toBe(
      "unknown_port@stack",
    );
  });
});

describe("data links to inputs", () => {
  it("refuses inputs the target does not have, and repeated ones", () => {
    expect(refusal("param", "a", { input: "nothing" })).toBe("unknown_port@a");
    expect(refusal("param", "group", { input: "goal" })).toBe(
      "unknown_port@group",
    );
    expect(refusal("param", "ghost", { input: "goal" })).toBe(
      "unknown_node@ghost",
    );
    const twice = linkNodes(
      [
        NODES.param,
        agent("a", { bindings: { goal: { kind: "source", nodeId: "param" } } }),
      ],
      { from: "param", to: "a" },
      { input: "goal" },
    );
    expect(twice).toMatchObject({ code: "duplicate_field", nodeId: "a" });
  });

  it("binds the inputs of loops", () => {
    expect(
      nodeAfter(link("param", "loop", { input: "runs" }), "loop"),
    ).toMatchObject({
      runsSource: "parameter",
      bindings: { runs: { kind: "source" } },
    });
    expect(
      nodeAfter(
        link("stack", "loop", { input: "runs", output: "count" }),
        "loop",
      ),
    ).toMatchObject({ runsSource: "parameter" });
    expect(
      nodeAfter(link("param", "loop", { input: "while" }), "loop"),
    ).toMatchObject({ mode: "while", bindings: { while: { kind: "source" } } });
  });

  it("refuses loop inputs of the wrong source or name, and repeats", () => {
    expect(refusal("a", "loop", { input: "runs" })).toBe("unknown_port@loop");
    expect(refusal("stack", "loop", { input: "runs" })).toBe(
      "unknown_port@loop",
    );
    expect(refusal("a", "loop", { input: "while" })).toBe("unknown_port@loop");
    expect(refusal("param", "loop", { input: "other" })).toBe(
      "unknown_port@loop",
    );
    const twice = linkNodes(
      [
        NODES.param,
        {
          ...NODES.loop,
          bindings: { runs: { kind: "source", nodeId: "param" } },
        },
      ],
      { from: "param", to: "loop" },
      { input: "runs" },
    );
    expect(twice).toMatchObject({ code: "duplicate_field", nodeId: "loop" });
  });
});

describe("data links to calls", () => {
  it("binds the inputs of calls, signals and ends", () => {
    expect(
      nodeAfter(link("param", "jump", { input: "p" }), "jump"),
    ).toMatchObject({
      bindings: { p: { kind: "source" } },
    });
    expect(
      nodeAfter(link("param", "signal", { input: "payload" }), "signal"),
    ).toMatchObject({ bindings: { payload: { kind: "source" } } });
    expect(
      nodeAfter(link("param", "end", { input: "r" }), "end"),
    ).toMatchObject({
      bindings: { r: { kind: "source" } },
    });
    expect(refusal("param", "end", { input: "zz" })).toBe("unknown_port@end");
  });

  it("refuses a repeated input and tolerates absent bindings", () => {
    const twice = linkNodes(
      [
        NODES.param,
        { ...NODES.end, bindings: { r: { kind: "source", nodeId: "param" } } },
      ],
      { from: "param", to: "end" },
      { input: "r" },
    );
    expect(twice).toMatchObject({ code: "duplicate_field", nodeId: "end" });
    const noBindings = linkNodes(
      [NODES.param, { ...NODES.signal, bindings: undefined }],
      { from: "param", to: "signal" },
      { input: "payload" },
    );
    expect(noBindings).toHaveProperty("plan");
  });
});
