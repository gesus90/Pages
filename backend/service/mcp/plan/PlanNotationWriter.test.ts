import { describe, expect, it } from "vitest";

import { writePlanNotation } from "./PlanNotationWriter";

import type { AgentPlanInput } from "@/definition/AgentPlan";
import type { PlanNotationCatalog } from "./PlanNotationNames";

const AT = { x: 0, y: 0 };
const REMOTE = "22222222-2222-4222-8222-222222222222";

function declared(name: string, type: string): Record<string, unknown> {
  return { name, description: "", type, isRequired: false, defaultValue: null };
}

function agentChoice(id: string, name: string): Record<string, unknown> {
  return {
    id,
    name,
    model: "gpt",
    reasoningEffort: null,
    provider: null,
    purposes: [],
    revision: 1,
    configuration: {
      markdown: "",
      parameters: [
        ...["goal", "result", "earlier", "a", "b", "in", "note"].map((key) =>
          declared(key, "text"),
        ),
        declared("ticket", "ticket"),
      ],
      directoryParameter: null,
      accessMode: "shared",
    },
    availability: {
      isUsable: true,
      reason: null,
      personalChoices: [
        { id: "pa1", name: "Pers" },
        { id: "pa2", name: "auto" },
      ],
    },
  };
}

function catalog(
  sources: Record<string, unknown> = {},
  workspaceId = "ws1",
): PlanNotationCatalog {
  const catalogue: unknown = {
    workspaces: [
      { id: workspaceId, name: "Main", kind: "local" },
      { id: REMOTE, name: "Remote box", kind: "remote" },
    ],
    sources: {
      agents: [agentChoice("a1", "Coder"), agentChoice("a2", "Coder")],
      tasks: [
        { id: "t1", key: "PG-1" },
        { id: "t2", key: "PG-1" },
        { id: "t3", key: "PG 3" },
        { id: "t4", key: "PG-4" },
      ],
      remoteTargets: [{ workspaceId: REMOTE, workspaceName: "Remote box" }],
      ...sources,
    },
    wikiPages: [{ id: "w1", title: "Home" }],
  };
  return catalogue as never;
}

function plan(
  nodes: readonly unknown[],
  extra: Record<string, unknown> = {},
): AgentPlanInput {
  const stored: unknown = {
    name: 'My "plan"',
    workspaceId: "ws1",
    usage: "private",
    sharing: { isGlobal: false, targets: [], operator: "or" },
    globals: {},
    nodes,
    edges: [],
    revision: 1,
    ...extra,
  };
  return stored as never;
}

function write(
  nodes: readonly unknown[],
  extra: Record<string, unknown> = {},
  sources: Record<string, unknown> = {},
): string {
  return writePlanNotation(plan(nodes, extra), catalog(sources));
}

function edge(
  from: string,
  fromPort: string,
  to: string,
  toPort: string,
): Record<string, string> {
  return { from, fromPort, to, toPort };
}

describe("plan attributes", () => {
  it("writes the header, workspace, usage and globals", () => {
    const text = write([], { usage: "workspace", globals: { k: "v" } });
    expect(text).toBe(
      [
        'digraph "My \\"plan\\"" {',
        "  workspace = Main;",
        "  usage = workspace;",
        '  global.k = "v";',
        "}",
        "",
      ].join("\n"),
    );
  });

  it("writes an unknown workspace by identifier, sharing and the local target", () => {
    const text = writePlanNotation(
      plan([], {
        workspaceId: "gone",
        sharing: { isGlobal: true, targets: [], operator: "and" },
        executionTarget: { kind: "local" },
      }),
      catalog(),
    );
    expect(text).toContain('workspaceId = "gone";');
    expect(text).toContain("sharing = ");
    expect(text).toContain("target = local;");
  });

  it("writes a null sharing for a plan stored before sharing", () => {
    const stored = plan([]);
    delete (stored as { sharing?: unknown }).sharing;
    expect(writePlanNotation(stored, catalog())).toContain('sharing = "null";');
  });

  it("writes a remote target by name or as JSON", () => {
    const named = writePlanNotation(
      plan([], { executionTarget: { kind: "remote", workspaceId: REMOTE } }),
      catalog(),
    );
    expect(named).toContain('target = "Remote box";');
    const unknown = write([], {
      executionTarget: { kind: "remote", workspaceId: "other" },
    });
    expect(unknown).toContain("executionTarget = ");
    const local = writePlanNotation(
      plan([], { executionTarget: { kind: "remote", workspaceId: REMOTE } }),
      catalog({
        remoteTargets: [{ workspaceId: REMOTE, workspaceName: "local" }],
      }),
    );
    expect(local).toContain("executionTarget = ");
  });
});

describe("edges", () => {
  const nodes = [
    { id: "a", type: "start", ...AT },
    { id: "b", type: "end", ...AT },
  ];

  it("writes flow, branch, condition, event and unknown edges", () => {
    const text = write(nodes, {
      edges: [
        edge("a", "flow-out", "b", "flow-in"),
        edge("a", "true-out", "b", "flow-in"),
        edge("a", "case:x", "b", "flow-in"),
        edge("a", "passed-out", "b", "condition-in"),
        edge("a", "value-out", "b", "event-in"),
        edge("a", "nope", "b", "nope"),
      ],
    });
    expect(text).toContain("a -> b;");
    expect(text).toContain("a -> b [branch=true];");
    expect(text).toContain('a -> b [branch="case:x"];');
    expect(text).toContain("a -> b [in=condition];");
    expect(text).toContain("a -> b [in=event];");
    expect(text).toContain("// a nope -> b nope has no notation");
  });
});

const parameterNode = {
  id: "p",
  type: "parameter",
  name: "p",
  format: "string",
  value: { type: "text", text: "x" },
  ...AT,
};
const taskNode = { id: "tk", type: "task", taskId: "t4", ...AT };
const agent = (bindings: Record<string, unknown>): unknown => ({
  id: "ag",
  type: "agent",
  agentId: "a1",
  personalAgentId: null,
  instruction: "",
  bindings,
  ...AT,
});
const script = (bindings: Record<string, unknown>): unknown => ({
  id: "sc",
  type: "script",
  name: "sc",
  interpreterProfileId: "i",
  content: "",
  inputs: [{ name: "x", isRequired: false, type: "text" }],
  outputs: [{ name: "out", type: "text" }],
  timeoutSeconds: 60,
  bindings,
  ...AT,
});

describe("data bindings", () => {
  it("writes data edges for sources, results and previous results", () => {
    const text = write([
      parameterNode,
      taskNode,
      script({}),
      {
        ...(agent({}) as object),
        id: "ag",
        bindings: {
          goal: { kind: "source", nodeId: "p" },
          result: { kind: "result", stepId: "sc" },
          earlier: { kind: "previous", stepId: "sc" },
        },
      },
    ]);
    expect(text).toContain("p -> ag [in=goal];");
    expect(text).toContain("sc -> ag [in=result];");
    expect(text).toContain("sc -> ag [in=earlier, previous=true];");
  });

  it("falls back to JSON where no edge could say it", () => {
    const text = write(
      [
        parameterNode,
        agent({
          goal: { kind: "source", nodeId: "nowhere" },
          result: { kind: "source", nodeId: "ag" },
          earlier: { kind: "result", stepId: "p" },
          a: { kind: "stack", stackId: "p", output: "content" },
          b: { kind: "port", nodeId: "p", port: "x" },
          note: { kind: "literal", value: null },
        }),
      ],
      {},
    );
    for (const name of ["goal", "result", "earlier", "a", "b", "note"])
      expect(text).toContain(`bind.${name}=`);
    expect(text).not.toContain("->");
  });

  it("writes literals of the input's type and falls back otherwise", () => {
    const guide = {
      id: "ag",
      type: "agent",
      agentId: "a1",
      personalAgentId: null,
      instruction: "",
      ...AT,
      bindings: {},
    };
    const text = write([
      {
        ...guide,
        bindings: {
          ticket: {
            kind: "literal",
            value: { type: "ticket", ticketId: "t4" },
          },
          note: { kind: "literal", value: { type: "number", number: 1 } },
        },
      },
      {
        ...guide,
        id: "ag2",
        bindings: {
          ticket: {
            kind: "literal",
            value: { type: "ticket", ticketId: "zz" },
          },
          note: { kind: "literal", value: { type: "text", text: "hi" } },
          stranger: { kind: "literal", value: { type: "text", text: "hi" } },
        },
      },
    ]);
    expect(text).toContain('in.ticket="PG-4"');
    expect(text).toContain("bind.note");
    expect(text).toContain("bind.ticket");
    expect(text).toContain('in.note="hi"');
    expect(text).toContain("bind.stranger");
  });
});

describe("port and stack bindings", () => {
  it("writes port, stack and loop bindings", () => {
    const text = write([
      { id: "st", type: "start", ...AT },
      {
        id: "stack",
        type: "stack",
        name: "stack",
        entries: [{ id: "e", type: "task", taskId: "t4" }],
        ...AT,
      },
      {
        id: "lp",
        type: "loop",
        name: "lp",
        steps: [],
        edges: [],
        runs: 1,
        runsSource: "parameter",
        countMode: "max",
        sessionPolicy: "reuse",
        condition: null,
        bindings: {
          runs: { kind: "stack", stackId: "stack", output: "count" },
          while: { kind: "stack", stackId: "stack", output: "content" },
        },
        ...AT,
      },
      {
        id: "sig",
        type: "signal",
        signalName: "s",
        payloadType: "text",
        bindings: { payload: { kind: "port", nodeId: "st", port: "entry.x" } },
        ...AT,
      },
      {
        id: "sig2",
        type: "signal",
        signalName: "s",
        payloadType: "text",
        bindings: { payload: { kind: "port", nodeId: "lp", port: "x" } },
        ...AT,
      },
      {
        id: "ag",
        type: "agent",
        agentId: "a1",
        personalAgentId: null,
        instruction: "",
        ...AT,
        bindings: {
          a: { kind: "stack", stackId: "stack", output: "content" },
          b: { kind: "result", stepId: "lp" },
        },
      },
      {
        id: "gr",
        type: "group",
        name: "gr",
        steps: [],
        parameters: [],
        edges: [],
        bindings: { x: { kind: "source", nodeId: "st" } },
        ...AT,
      },
    ]);
    expect(text).toContain("stack -> lp [in=runs, out=count];");
    expect(text).toContain("bind.while");
    expect(text).toContain("st -> sig [in=payload, port=entry.x];");
    expect(text).toContain("bind.payload");
    expect(text).toContain("stack -> ag [in=a];");
    expect(text).toContain("bind.b");
    expect(text).toContain("bind.x");
  });
});

describe("decision and end bindings", () => {
  it("writes the input of a decision as a condition wire", () => {
    const decision = (id: string, input?: unknown): unknown => ({
      id,
      type: "decision",
      ...(input === undefined ? {} : { input }),
      ...AT,
    });
    const text = write([
      parameterNode,
      decision("d1"),
      decision("d2", { kind: "source", nodeId: "p" }),
      decision("d3", { kind: "result", stepId: "p" }),
      decision("d4", { kind: "literal", value: null }),
      { id: "x", type: "start", ...AT },
    ]);
    expect(text).toContain("p -> d2 [in=condition];");
    expect(text).toContain("p -> d3 [in=condition];");
    expect(text).not.toContain("-> d4");
    expect(text).not.toContain("-> d1");
  });

  it("writes an end with empty bindings", () => {
    const text = write([
      { id: "e1", type: "end", bindings: {}, ...AT },
      { id: "e2", type: "end", returns: [{ name: "r", type: "text" }], ...AT },
      { id: "e3", type: "end", returns: [], ...AT },
    ]);
    expect(text).toContain('e1 [type=end, bindings="{}"];');
    expect(text).toContain('e2 [type=end, returns="r"];');
    expect(text).toContain('e3 [type=end, returns="[]"];');
  });
});

describe("frames", () => {
  const member = (id: string): Record<string, unknown> => ({
    id,
    type: "agent",
    agentId: "a1",
    personalAgentId: null,
    instruction: "",
    bindings: { in: { kind: "source", nodeId: "p" } },
    ...AT,
  });
  const decision = {
    id: "dec",
    type: "decision",
    input: { kind: "source", nodeId: "p" },
    ...AT,
  };

  it("writes groups and loops with their members, edges and decisions", () => {
    const text = write([
      {
        id: "p",
        type: "parameter",
        name: "p",
        format: "string",
        value: { type: "text", text: "" },
        ...AT,
      },
      {
        id: "g",
        type: "group",
        name: "Group",
        parameters: [{ name: "x" }],
        steps: [member("m1"), member("m2")],
        decisions: [decision],
        bindings: {},
        ...AT,
      },
      {
        id: "g2",
        type: "group",
        name: "g2",
        parameters: [],
        steps: [member("n1"), member("n2")],
        bindings: {},
        ...AT,
      },
      {
        id: "l",
        type: "loop",
        name: "l",
        runs: 3,
        runsSource: "value",
        countMode: "max",
        sessionPolicy: "reuse",
        condition: null,
        edges: [edge("k", "flow-out", "g3", "flow-in")],
        steps: [
          member("k"),
          {
            id: "g3",
            type: "group",
            name: "g3",
            parameters: [],
            steps: [member("q")],
            edges: [],
            bindings: {},
            ...AT,
          },
        ],
        bindings: {},
        ...AT,
      },
    ]);
    expect(text).toContain("subgraph cluster_g {");
    expect(text).toContain("subgraph cluster_g3 {");
    expect(text).toContain("m1 -> m2;".replace("m1", "m1"));
    expect(text).toContain("n1 -> n2;");
    expect(text).toContain("k -> g3;");
    expect(text).toContain("p -> m1 [in=in];");
    expect(text).toContain("p -> dec [in=condition];");
    expect(text).toContain("runs = 3;");
  });
});
