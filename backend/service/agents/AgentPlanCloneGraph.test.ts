import { describe, expect, it } from "vitest";

import { readPlanInput } from "@/backend/agents/AgentPlanInput";
import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { AgentPlanCloneGraph } from "./AgentPlanCloneGraph";

import type { AgentPlanInput } from "@/definition/AgentPlan";
import type { AgentPlanConfiguration } from "@/definition/AgentPlanConfiguration";

const TEXT = { type: "text", text: "x" };

function node(
  id: string,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return { id, x: 0, y: 0, ...fields };
}

function agent(
  id: string,
  fields: Record<string, unknown> = {},
): Record<string, unknown> {
  return node(id, {
    type: "agent",
    agentId: "agent-definition",
    personalAgentId: null,
    instruction: "do",
    bindings: {},
    ...fields,
  });
}

function edge(from: string, to: string): Record<string, unknown> {
  return { from, to, fromPort: "flow-out", toPort: "flow-in" };
}

function plan(
  nodes: readonly Record<string, unknown>[],
  edges: readonly Record<string, unknown>[] = [],
): AgentPlanInput {
  return readPlanInput({
    name: "Plan",
    workspaceId: "w",
    usage: "private",
    globals: {},
    nodes,
    edges,
  });
}

function loopNode(
  id: string,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return node(id, {
    type: "loop",
    name: "l",
    steps: [],
    edges: [],
    runs: 2,
    runsSource: "value",
    countMode: "max",
    sessionPolicy: "reuse",
    condition: null,
    bindings: {},
    ...fields,
  });
}

function decision(id: string, input?: unknown): Record<string, unknown> {
  return node(id, { type: "decision", ...(input ? { input } : {}) });
}

function groupNode(
  id: string,
  fields: Record<string, unknown> = {},
): Record<string, unknown> {
  return node(id, {
    type: "group",
    name: "g",
    steps: [],
    parameters: [],
    bindings: {},
    ...fields,
  });
}

const FILE = {
  assetId: "asset",
  fileName: "f.png",
  mediaType: "image/png",
  kind: "image",
  size: 1,
  digest: "a".repeat(64),
};

function ids(value: unknown): string[] {
  return [...JSON.stringify(value).matchAll(/"id":"([^"]+)"/gu)].map(
    (match) => match[1] ?? "",
  );
}

function leafNodes(): Record<string, unknown>[] {
  return [
    node("start", { type: "start" }),
    agent("a1", {
      bindings: {
        lit: { kind: "literal", value: TEXT },
        src: { kind: "source", nodeId: "param" },
        res: { kind: "result", stepId: "a2" },
        prev: { kind: "previous", stepId: "a2" },
        stk: { kind: "stack", stackId: "stack", output: "count" },
        prt: { kind: "port", nodeId: "param", port: "out" },
      },
    }),
    agent("a2"),
    node("param", {
      type: "parameter",
      name: "p",
      format: "string",
      value: TEXT,
    }),
    node("stack", {
      type: "stack",
      name: "s",
      entries: [
        { id: "e1", type: "task", taskId: "t" },
        { id: "e2", type: "asset", file: FILE },
      ],
    }),
    decision("dec", { kind: "result", stepId: "a1" }),
    decision("dec-plain"),
    node("script", {
      type: "script",
      name: "s",
      interpreterProfileId: "bash",
      content: "echo",
      inputs: [],
      outputs: [],
      timeoutSeconds: 60,
      bindings: { x: { kind: "result", stepId: "a1" } },
    }),
    node("closeout", {
      type: "git_closeout",
      name: "n",
      checkCommand: "c",
      timeoutSeconds: 5,
      bindings: { x: { kind: "result", stepId: "a1" } },
    }),
    node("signal", {
      type: "signal",
      signalName: "ready",
      bindings: { x: { kind: "result", stepId: "a1" } },
    }),
    node("jump-out", {
      type: "jump",
      direction: "out",
      target: null,
      wait: "continue",
      timeout: { kind: "unlimited" },
      workspace: "own",
      inputs: [],
      returns: [],
      bindings: { x: { kind: "result", stepId: "a1" } },
    }),
    node("end", {
      type: "end",
      bindings: { x: { kind: "result", stepId: "a1" } },
    }),
    node("end-plain", { type: "end" }),
    node("task", { type: "task", taskId: "ticket" }),
    node("var", { type: "variable", name: "v" }),
  ];
}

function containerNodes(): Record<string, unknown>[] {
  return [
    groupNode("group", {
      steps: [agent("g-step")],
      loops: [
        loopNode("g-loop", {
          steps: [agent("gl-step")],
          edges: [edge("gl-step", "gl-step")],
        }),
      ],
      edges: [edge("g-step", "g-loop")],
      decisions: [decision("g-dec", { kind: "source", nodeId: "g-step" })],
      parameters: [
        {
          id: "g-param",
          name: "p",
          type: "text",
          description: "",
          isRequired: false,
          defaultValue: null,
        },
      ],
      bindings: { y: { kind: "result", stepId: "a1" } },
    }),
    loopNode("loop", {
      steps: [
        agent("l-step"),
        node("l-script", {
          type: "script",
          name: "s",
          interpreterProfileId: "bash",
          content: "echo",
          inputs: [],
          outputs: [],
          timeoutSeconds: 60,
          bindings: { x: { kind: "result", stepId: "l-step" } },
        }),
        groupNode("l-group", { steps: [agent("lg-step")] }),
      ],
      decisions: [decision("l-dec")],
      edges: [edge("l-step", "l-script")],
      mode: "while",
      while: {
        sourceNodeId: "l-step",
        outputPath: "$.done",
      },
      condition: {
        isEnabled: true,
        sourceNodeId: "l-step",
        outputPath: "$.done",
        operator: "equals",
        expected: { type: "boolean", value: true },
      },
    }),
    loopNode("loop-plain", { steps: [agent("lp-step")] }),
  ];
}

function fullPlan(): AgentPlanInput {
  return plan(
    [...leafNodes(), ...containerNodes()],
    [edge("start", "a1"), edge("a1", "a2")],
  );
}

describe("AgentPlanCloneGraph", () => {
  it("remaps every identity of a full graph and keeps the references consistent", () => {
    const source = fullPlan();
    const copy = new AgentPlanCloneGraph(source).copy();
    const originalIds = new Set(ids(source.nodes));
    const copiedIds = ids(copy.nodes);
    expect(copiedIds.length).toBeGreaterThan(20);
    expect(copiedIds.some((id) => originalIds.has(id))).toBe(false);
    expect(copy.nodes).toHaveLength(source.nodes.length);
    expect(copy.edges).toHaveLength(2);
    const [start, a1, a2] = copy.nodes;
    expect(copy.edges[0]).toMatchObject({ from: start?.id, to: a1?.id });
    expect(copy.edges[1]).toMatchObject({ from: a1?.id, to: a2?.id });
    expect(a1).toMatchObject({
      bindings: {
        lit: { kind: "literal" },
        res: { kind: "result", stepId: a2?.id },
        prev: { kind: "previous", stepId: a2?.id },
      },
    });
  });

  it.each([
    ["a connection", { connectionId: "connection" }, true],
    [
      "a runner route",
      {
        runnerRoute: {
          connectionId: "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f",
          workspaceId: "7f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f",
          catalogRevision: "1",
        },
      },
      true,
    ],
    ["neither", {}, false],
  ])("handles an agent with %s", (name, routing, isOwn) => {
    const [step] = plan([agent("own")]).nodes;
    if (step?.type !== "agent") throw new Error("Expected an agent");
    const configuration: AgentPlanConfiguration = {
      name: "n",
      revision: 1,
      modelProfileId: "profile",
      model: "m",
      provider: "openrouter",
      reasoningEffort: null,
      template: { markdown: "", parameters: [], directoryParameter: null },
      ...routing,
    };
    const source: AgentPlanInput = {
      ...plan([]),
      nodes: [{ ...step, configuration }],
    };
    const [copied] = new AgentPlanCloneGraph(source).copy().nodes;
    if (copied?.type !== "agent") throw new Error("Expected an agent");
    expect(copied.id).not.toBe("own");
    expect(copied.agentId).toBe(isOwn ? copied.id : "agent-definition");
  });

  it("keeps an empty loop condition source empty", () => {
    const source = plan([
      loopNode("loop", {
        steps: [agent("s")],
        mode: "while",
        while: { sourceNodeId: "", outputPath: "$.done" },
      }),
    ]);
    const [copied] = new AgentPlanCloneGraph(source).copy().nodes;
    expect(copied).toMatchObject({ while: { sourceNodeId: "" } });
  });

  it("refuses a duplicate identity", () => {
    const source = plan([agent("same"), agent("same")]);
    expect(() => new AgentPlanCloneGraph(source)).toThrowError(
      AgentOperationError,
    );
  });

  it("refuses an edge to an unknown node", () => {
    const source = plan([agent("a")], [edge("a", "missing")]);
    expect(() => new AgentPlanCloneGraph(source).copy()).toThrowError(
      AgentOperationError,
    );
  });
});
