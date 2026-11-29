import { describe, expect, it } from "vitest";

import { writePlanNotation } from "./PlanNotationWriter";

const AT = { x: 0, y: 0 };
const REMOTE = "22222222-2222-4222-8222-222222222222";

function agentChoice(
  id: string,
  name: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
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
      parameters: [],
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
    ...extra,
  };
}

function write(
  nodes: readonly unknown[],
  options: {
    readonly plan?: Record<string, unknown>;
    readonly sources?: Record<string, unknown>;
  } = {},
): string {
  const catalogue: unknown = {
    workspaces: [{ id: "ws1", name: "Main" }],
    sources: {
      agents: [agentChoice("a1", "Coder"), agentChoice("a2", "Coder")],
      tasks: [
        { id: "t1", key: "PG-1" },
        { id: "t2", key: "PG-1" },
        { id: "t3", key: "PG 3" },
        { id: "t4", key: "PG-4" },
        { id: "t5", key: "PG,5" },
      ],
      interpreters: [
        { id: "bash", name: "Bash" },
        { id: "rbash", name: "Bash", runnerWorkspaceId: REMOTE },
      ],
      remoteTargets: [{ workspaceId: REMOTE, workspaceName: "Remote box" }],
      ...options.sources,
    },
    wikiPages: [{ id: "w1", title: "Home" }],
  };
  const stored: unknown = {
    name: "P",
    workspaceId: "ws1",
    usage: "private",
    sharing: { isGlobal: false, targets: [], operator: "or" },
    globals: {},
    nodes,
    edges: [],
    revision: 1,
    ...options.plan,
  };
  return writePlanNotation(stored as never, catalogue as never);
}

function line(text: string, id: string): string {
  const found = text.split("\n").find((entry) => entry.trim().startsWith(id));
  if (found === undefined) throw new Error(`no line for ${id}`);
  return found.trim();
}

describe("parameter nodes", () => {
  const parameter = (
    id: string,
    value: unknown,
    format = "string",
  ): unknown => ({
    id,
    type: "parameter",
    name: id,
    format,
    value,
    ...AT,
  });

  it("writes values by name or identifier", () => {
    const text = write([
      parameter("a", { type: "text", text: "x" }),
      parameter("b", { type: "number", number: 3 }, "number"),
      parameter("c", { type: "number", number: 1e21 }, "number"),
      parameter("d", { type: "ticket", ticketId: "t4" }),
      parameter("e", { type: "ticket", ticketId: "zz" }),
      parameter("f", { type: "workspace", workspaceId: "ws1" }),
      parameter("g", { type: "workspace", workspaceId: "zz" }),
      parameter("h", { type: "wiki", pageId: "w1" }),
      parameter("i", { type: "wiki", pageId: "zz" }),
      parameter("j", { type: "asset", assetId: "as" }),
      parameter("k", { type: "text", text: "true" }, "boolean"),
    ]);
    expect(line(text, "a ")).toBe('a [type=parameter, value="x"];');
    expect(line(text, "b ")).toBe("b [type=parameter, value=3];");
    expect(line(text, "c ")).toContain("valueType=number");
    expect(line(text, "d ")).toContain('valueType=ticket, value="PG-4"');
    expect(line(text, "e ")).toContain('value="zz"');
    expect(line(text, "f ")).toContain("value=Main");
    expect(line(text, "g ")).toContain('value="zz"');
    expect(line(text, "h ")).toContain("value=Home");
    expect(line(text, "i ")).toContain('value="zz"');
    expect(line(text, "j ")).toContain('valueType=asset, value="as"');
    expect(line(text, "k ")).toContain("format=boolean");
  });

  it("writes a name that differs from the identifier", () => {
    const text = write([
      { ...(parameter("a", { type: "text", text: "" }) as object), name: "N" },
    ]);
    expect(text).toContain('name="N"');
  });
});

describe("script nodes", () => {
  const script = (id: string, extra: Record<string, unknown>): unknown => ({
    id,
    type: "script",
    name: id,
    interpreterProfileId: "bash",
    content: "echo",
    inputs: [],
    outputs: [],
    timeoutSeconds: 60,
    bindings: {},
    ...AT,
    ...extra,
  });

  it("writes defaults compactly", () => {
    const text = write([script("s", {})]);
    expect(line(text, "s ")).toBe(
      's [type=script, interpreter=Bash, content="echo"];',
    );
  });

  it("writes lists, role, timeout and targets", () => {
    const text = write(
      [
        script("s", {
          role: "closeout",
          timeoutSeconds: 5,
          inputs: [
            { name: "a", type: "text", isRequired: true },
            { name: "b", type: "text", isRequired: false },
          ],
          outputs: [{ name: "o", type: "text", policy: "gate" }],
          executionTarget: { kind: "remote", workspaceId: REMOTE },
        }),
        script("t", {
          interpreterProfileId: "unknown",
          inputs: [{ name: "a:b", type: "text", isRequired: false }],
          outputs: [{ name: "o", type: "text" }],
        }),
        script("u", { interpreterProfileId: "rbash" }),
      ],
      { plan: { executionTarget: { kind: "remote", workspaceId: REMOTE } } },
    );
    const first = line(text, "s ");
    expect(first).toContain('target="Remote box"');
    expect(first).toContain("role=closeout");
    expect(first).toContain('inputs="a!,b"');
    expect(first).toContain('outputs="o:gate"');
    expect(first).toContain("timeout=5");
    const second = line(text, "t ");
    expect(second).toContain('interpreterProfileId="unknown"');
    expect(second).toContain("inputs=");
    expect(second).not.toContain('inputs="a');
    expect(line(text, "u ")).toContain("interpreter=Bash");
  });
});

describe("other node types", () => {
  it("writes git closeouts, tasks, stacks, assets and variables", () => {
    const text = write([
      {
        id: "g1",
        type: "git_closeout",
        name: "g1",
        role: "closeout",
        checkCommand: "",
        timeoutSeconds: 3600,
        bindings: {},
        ...AT,
      },
      {
        id: "g2",
        type: "git_closeout",
        name: "Named",
        role: "closeout",
        checkCommand: "make",
        timeoutSeconds: 10,
        bindings: {},
        ...AT,
      },
      { id: "k1", type: "task", taskId: "t4", ...AT },
      { id: "k2", type: "task", taskId: "zz", ...AT },
      { id: "k3", type: "task", taskId: "t1", ...AT },
      { id: "s1", type: "stack", name: "s1", entries: [], ...AT },
      {
        id: "s2",
        type: "stack",
        name: "S",
        entries: [
          { id: "e1", type: "task", taskId: "t4" },
          { id: "e2", type: "task", taskId: "t3" },
        ],
        ...AT,
      },
      {
        id: "s3",
        type: "stack",
        name: "s3",
        entries: [{ id: "e1", type: "task", taskId: "zz" }],
        ...AT,
      },
      {
        id: "s4",
        type: "stack",
        name: "s4",
        entries: [{ id: "e1", type: "parameter", parameterId: "p" }],
        ...AT,
      },
      {
        id: "s5",
        type: "stack",
        name: "s5",
        entries: [{ id: "e1", type: "task", taskId: "t5" }],
        ...AT,
      },
      { id: "as1", type: "asset", name: "as1", file: null, ...AT },
      { id: "as2", type: "asset", name: "A", file: { id: "f" }, ...AT },
      { id: "v", type: "variable", name: "Var", ...AT },
    ]);
    expect(line(text, "g1 ")).toBe("g1 [type=git_closeout];");
    expect(line(text, "g2 ")).toContain('check="make", timeout=10');
    expect(line(text, "k1 ")).toContain('ticket="PG-4"');
    expect(line(text, "k2 ")).toContain('taskId="zz"');
    expect(line(text, "k3 ")).toContain('taskId="t1"');
    expect(line(text, "s1 ")).toBe("s1 [type=stack];");
    expect(line(text, "s2 ")).toContain('name="S", entries="PG-4,PG 3"');
    expect(line(text, "s3 ")).toContain("entries=");
    expect(line(text, "s3 ")).not.toContain('entries="PG');
    expect(line(text, "s4 ")).toContain("parameterId");
    expect(line(text, "s5 ")).toContain("entries=");
    expect(line(text, "s5 ")).not.toContain('entries="PG,5"');
    expect(line(text, "as1 ")).toBe("as1 [type=asset];");
    expect(line(text, "as2 ")).toContain('name="A", file=');
    expect(line(text, "v ")).toBe('v [type=variable, name="Var"];');
  });
});

describe("decision and swarm nodes", () => {
  it("writes decisions and swarms with every optional field", () => {
    const text = write([
      { id: "d1", type: "decision", ...AT },
      {
        id: "d2",
        type: "decision",
        name: "Q",
        mode: "model",
        question: "why",
        model: { kind: "default" },
        output: "classification",
        cases: [{ id: "c", label: "C" }],
        ...AT,
      },
      {
        id: "w1",
        type: "swarm",
        task: { a: 1 },
        main: { b: 2 },
        workers: { c: 3 },
        timeoutMinutes: 5,
        bindings: {},
        ...AT,
      },
      {
        id: "w2",
        type: "swarm",
        name: "Sw",
        task: {},
        main: {},
        workers: {},
        directory: "dir",
        timeoutMinutes: 5,
        executionTarget: { kind: "local" },
        memory: { mode: "on" },
        bindings: {},
        ...AT,
      },
    ]);
    expect(line(text, "d1 ")).toBe("d1 [type=decision];");
    expect(line(text, "d2 ")).toContain('mode=model, question="why"');
    expect(line(text, "w1 ")).not.toContain("directory");
    const full = line(text, "w2 ");
    expect(full).toContain('name="Sw"');
    expect(full).toContain('directory="dir"');
    expect(full).toContain("executionTarget=");
    expect(full).toContain("memory=");
  });
});

describe("loop nodes", () => {
  it("writes loops with every setting", () => {
    const loop = (id: string, extra: Record<string, unknown>): unknown => ({
      id,
      type: "loop",
      name: id,
      runs: 1,
      runsSource: "value",
      countMode: "max",
      sessionPolicy: "reuse",
      condition: null,
      steps: [],
      edges: [],
      bindings: {},
      ...AT,
      ...extra,
    });
    const text = write([
      loop("l1", {}),
      loop("l2", {
        name: "Named",
        mode: "while",
        runs: 4,
        runsSource: "parameter",
        countMode: "expected",
        sessionPolicy: "fresh",
        condition: { path: "$.a" },
        while: { kind: "x" },
      }),
      loop("l3", {
        runsSource: "parameter",
        bindings: { runs: { kind: "literal", value: null } },
      }),
      loop("l4", { bindings: { while: { kind: "literal", value: null } } }),
    ]);
    const body = text.split("subgraph");
    expect(body[1]).toContain("type = loop;");
    expect(body[2]).toContain('name = "Named"');
    expect(body[2]).toContain("mode = while");
    expect(body[2]).toContain("runs = 4");
    expect(body[2]).toContain("runsSource = parameter");
    expect(body[2]).toContain("countMode = expected");
    expect(body[2]).toContain("session = fresh");
    expect(body[2]).toContain("condition = ");
    expect(body[2]).toContain("while = ");
    expect(body[3]).not.toContain("runsSource");
    expect(body[4]).toContain("mode = count");
  });
});
