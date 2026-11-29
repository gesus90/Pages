import { describe, expect, it } from "vitest";

import { PlanNotationNames } from "./PlanNotationNames";
import { readPlanNotationDocument } from "./PlanNotationParser";
import { PlanNotationReader } from "./PlanNotationReader";

const REMOTE = "22222222-2222-4222-8222-222222222222";

function parameter(name: string, type: string): Record<string, unknown> {
  return { name, description: "", type, isRequired: false, defaultValue: null };
}

function model(id: string, name: string, extra = {}): Record<string, unknown> {
  return {
    id,
    name,
    model: name,
    provider: "codex_cli",
    connectionId: `c-${id}`,
    reasoning: "none",
    reasoningEfforts: [],
    catalogDefaultReasoningEffort: null,
    reasoningEffort: null,
    ...extra,
  };
}

const AGENT = {
  id: "a1",
  name: "Coder",
  model: "gpt",
  reasoningEffort: null,
  provider: null,
  purposes: [],
  revision: 1,
  configuration: {
    markdown: "",
    parameters: [
      parameter("goal", "text"),
      parameter("ticket", "ticket"),
      parameter("count", "number"),
      parameter("place", "workspace"),
      parameter("page", "wiki"),
      parameter("file", "asset"),
    ],
    directoryParameter: null,
    accessMode: "shared",
  },
  availability: {
    isUsable: true,
    reason: null,
    personalChoices: [{ id: "pa1", name: "Pers" }],
  },
};

const SOURCES = {
  agents: [AGENT],
  tasks: [
    { id: "t1", key: "PG-1" },
    { id: "t2", key: "PG-2" },
  ],
  models: [model("m1", "gpt-5")],
  interpreters: [
    { id: "i1", name: "Bash" },
    { id: "i2", name: "Rsh", runnerWorkspaceId: REMOTE },
  ],
  remoteTargets: [{ workspaceId: REMOTE, workspaceName: "Remote box" }],
};

const PREVIOUS = {
  nodes: [
    {
      id: "n",
      type: "stack",
      name: "n",
      entries: [{ id: "keep-1", type: "task", taskId: "t1" }],
    },
  ],
};

function build(
  notation: string,
  previous: unknown = null,
): ReturnType<PlanNotationReader["read"]> {
  const catalog = {
    workspaces: [
      { id: "ws1", name: "Main", kind: "local" },
      { id: REMOTE, name: "Remote box", kind: "remote" },
    ],
    sources: SOURCES,
    wikiPages: [{ id: "w1", title: "Home" }],
  };
  return new PlanNotationReader({
    names: new PlanNotationNames(catalog as never),
    sources: SOURCES as never,
    previous: previous as never,
    planTarget: { kind: "local" },
    findings: { issues: [] },
  }).read(readPlanNotationDocument(notation), "ws1");
}

function codes(declarations: string, previous: unknown = null): string[] {
  return build(`digraph p { ${declarations} }`, previous).issues.map(
    (issue) => issue.code,
  );
}

function nodeOf(declaration: string, previous: unknown = null): unknown {
  const result = build(`digraph p { ${declaration} }`, previous);
  return result.plan.nodes.find((node) => node.id === "n");
}

function agent(attributes: string): string {
  return `n [type=agent, agent=Coder${attributes === "" ? "" : `, ${attributes}`}]`;
}

describe("declarations", () => {
  it("rejects a duplicate id, a missing and an unknown type", () => {
    expect(codes(`n [type=start]; n [type=start]`)).toContain("duplicate_node");
    expect(codes(`n [name=x]`)).toEqual(["invalid_value", "unknown_attribute"]);
    expect(codes(`n [type=bogus]`)).toContain("invalid_value");
    expect(codes(`n [type=group]`)).toContain("invalid_value");
    expect(codes(`n [type=loop]`)).toContain("invalid_value");
    expect(codes(`subgraph cluster_n { type=agent }`)).toContain(
      "invalid_value",
    );
    expect(codes(`subgraph cluster_n { type=group }`)).toEqual(
      expect.not.arrayContaining(["invalid_value"]),
    );
  });

  it("flags a repeated key and a bad integer", () => {
    expect(codes(`n [type=start, type=end]`)).toEqual(["duplicate_field"]);
    expect(codes(`subgraph cluster_n { type=loop; runs=many }`)).toContain(
      "invalid_value",
    );
  });

  it("reports unknown attributes of a node", () => {
    expect(codes(`n [type=start, bogus=1]`)).toEqual(["unknown_attribute"]);
  });

  it("builds frames with members and decisions apart", () => {
    const build1 = build(
      `digraph p { subgraph cluster_g { type=group; a [type=agent, agent=Coder]; d [type=decision] } }`,
    );
    expect(build1.plan.nodes[0]).toMatchObject({
      type: "group",
      steps: [{ id: "a" }],
      decisions: [{ id: "d" }],
    });
    expect(
      codes(`subgraph cluster_g { type=group; a [type=agent, agent=Coder] }`),
    ).toEqual([]);
  });
});

describe("bindings", () => {
  it("reads fixed values by the type of the input", () => {
    const node = nodeOf(
      agent(
        `in.goal="x", in.ticket="PG-1", in.count=3, in.place="Main", in.page=Home, in.file=asset1`,
      ),
    );
    expect(node).toMatchObject({
      bindings: {
        goal: { kind: "literal", value: { type: "text", text: "x" } },
        ticket: { kind: "literal", value: { type: "ticket", ticketId: "t1" } },
        count: { kind: "literal", value: { type: "number", number: 3 } },
        place: { kind: "literal", value: { type: "workspace" } },
        page: { kind: "literal", value: { type: "wiki", pageId: "w1" } },
        file: { kind: "literal", value: { type: "asset", assetId: "asset1" } },
      },
    });
  });

  it("flags values of the wrong shape", () => {
    expect(codes(agent(`in.count=many`))).toContain("invalid_value");
    expect(codes(agent(`in.count=""`))).toContain("invalid_value");
    expect(codes(agent(`in.ticket="PG-9"`))).toContain("name_not_found");
    expect(codes(agent(`in.place=Nowhere`))).toContain("name_not_found");
    expect(codes(agent(`in.page=Nowhere`))).toContain("name_not_found");
    expect(codes(agent(`in.bogus=1`))).toContain("unknown_port");
  });

  it("reads whole bindings as JSON", () => {
    const node = nodeOf(
      agent(
        `bind.goal="{\\"kind\\":\\"literal\\",\\"value\\":{\\"type\\":\\"text\\",\\"text\\":\\"y\\"}}"`,
      ),
    );
    expect(node).toMatchObject({
      bindings: { goal: { kind: "literal", value: { text: "y" } } },
    });
    expect(codes(agent(`bind.goal="{\\"kind\\":\\"nope\\"}"`))).toContain(
      "invalid_value",
    );
    expect(codes(agent(`bind.goal="not json"`))).toContain("invalid_value");
    expect(codes(agent(`bind.goal="null"`))).toContain("invalid_value");
    expect(codes(agent(`bind.goal="[]"`))).toContain("invalid_value");
    expect(codes(agent(`"bind.bad name"="{}"`))).toContain("invalid_value");
  });

  it("flags an input given twice", () => {
    expect(
      codes(
        agent(
          `in.goal="x", bind.goal="{\\"kind\\":\\"literal\\",\\"value\\":{\\"type\\":\\"text\\",\\"text\\":\\"y\\"}}"`,
        ),
      ),
    ).toContain("duplicate_field");
  });

  it("reads inputs of a node that cannot be read only once", () => {
    expect(
      codes(`n [type=agent, in.goal="x", bind.goal="{}", bind.other="{}"]`),
    ).toEqual([
      "invalid_value",
      "unknown_port",
      "invalid_value",
      "invalid_value",
    ]);
  });

  it("reads loop inputs and signal payloads", () => {
    expect(
      codes(`subgraph cluster_n { type=loop; in.runs=3; in.while="x" }`),
    ).toContain("unknown_port");
    expect(
      codes(`n [type=signal, signalName=go, payloadType=text, in.payload=x]`),
    ).toEqual([]);
    expect(codes(`n [type=signal, signalName=go, in.payload=x]`)).toContain(
      "unknown_port",
    );
  });
});

describe("script and closeout nodes", () => {
  it("reads scripts", () => {
    const node = nodeOf(
      `n [type=script, interpreter=Bash, content="echo", inputs="ticket!,goal", outputs="ok:gate", timeout=5, role=closeout]`,
    );
    expect(node).toMatchObject({
      type: "script",
      interpreterProfileId: "i1",
      content: "echo",
      timeoutSeconds: 5,
      inputs: [
        { name: "ticket", isRequired: true },
        { name: "goal", isRequired: false },
      ],
      outputs: [{ name: "ok", policy: "gate" }],
    });
    expect(
      nodeOf(
        `n [type=script, interpreter=Bash, content=x, outputs="rep:report"]`,
      ),
    ).toMatchObject({ outputs: [{ name: "rep", policy: "report" }] });
    expect(
      nodeOf(`n [type=script, interpreter=Bash, content=x, outputs="plain"]`),
    ).toMatchObject({ outputs: [{ name: "plain" }] });
    expect(
      nodeOf(
        `n [type=script, interpreterProfileId=i1, content=x, timeoutSeconds=7, inputs="[]", outputs="[]"]`,
      ),
    ).toMatchObject({ interpreterProfileId: "i1", timeoutSeconds: 7 });
    expect(
      nodeOf(`n [type=script, interpreter=Bash, content=x]`),
    ).toMatchObject({
      inputs: [],
      outputs: [],
    });
    expect(
      codes(`n [type=script, interpreter=Bash, outputs="a:bogus"]`),
    ).toContain("invalid_value");
    expect(
      codes(`n [type=script, interpreter=Bash, timeout=5, timeoutSeconds=6]`),
    ).toContain("duplicate_field");
    expect(codes(`n [type=script, interpreter=Nope]`)).toContain(
      "name_not_found",
    );
    expect(
      codes(`n [type=script, interpreter=Bash, interpreterProfileId=i1]`),
    ).toContain("duplicate_field");
    expect(
      codes(`n [type=script, target="Remote box", interpreter=Rsh]`),
    ).not.toContain("name_not_found");
    expect(
      codes(
        `n [type=script, executionTarget="{\\"kind\\":\\"local\\"}", interpreter=Bash]`,
      ),
    ).not.toContain("name_not_found");
  });

  it("reads Git closeouts", () => {
    expect(nodeOf(`n [type=git_closeout]`)).toMatchObject({ checkCommand: "" });
    expect(nodeOf(`n [type=git_closeout, check="make"]`)).toMatchObject({
      checkCommand: "make",
    });
    expect(
      nodeOf(`n [type=git_closeout, checkCommand="make", timeout=9]`),
    ).toMatchObject({ checkCommand: "make", timeoutSeconds: 9 });
  });
});

describe("node fields", () => {
  it("reads task nodes", () => {
    expect(nodeOf(`n [type=task, ticket="PG-1"]`)).toMatchObject({
      taskId: "t1",
    });
    expect(nodeOf(`n [type=task, taskId=t2]`)).toMatchObject({ taskId: "t2" });
    expect(codes(`n [type=task]`)).toContain("invalid_value");
    expect(codes(`n [type=task, ticket="PG-9"]`)).toContain("name_not_found");
    expect(codes(`n [type=task, ticket="PG-1", taskId=t1]`)).toContain(
      "duplicate_field",
    );
  });

  it("reads parameter nodes", () => {
    expect(nodeOf(`n [type=parameter, name=goal, value=4]`)).toMatchObject({
      format: "number",
      value: { type: "number", number: 4 },
    });
    expect(
      nodeOf(`n [type=parameter, name=goal, value=x, format=json]`),
    ).toMatchObject({ format: "json", value: { type: "text", text: "x" } });
    expect(nodeOf(`n [type=parameter, name=goal]`)).toMatchObject({
      value: { type: "text", text: "" },
    });
    expect(
      nodeOf(`n [type=parameter, name=goal, valueType=ticket, value="PG-1"]`),
    ).toMatchObject({ value: { type: "ticket", ticketId: "t1" } });
    expect(codes(`n [type=parameter, name=goal, valueType=number]`)).toContain(
      "invalid_value",
    );
    expect(
      codes(`n [type=parameter, name=goal, valueType=asset, value=x]`),
    ).toContain("invalid_value");
  });

  it("reads decisions", () => {
    expect(
      nodeOf(
        `n [type=decision, name=Q, mode=model, question="Is it?", model="{}", output=classification, cases="[]"]`,
      ),
    ).toBeUndefined();
    expect(nodeOf(`n [type=decision]`)).toMatchObject({ type: "decision" });
    expect(
      nodeOf(`n [type=decision, mode=boolean, output=boolean]`),
    ).toMatchObject({ mode: "boolean" });
  });

  it("reads stacks and keeps the entry ids", () => {
    expect(
      nodeOf(`n [type=stack, entries="PG-1, PG-1, PG-2"]`, PREVIOUS),
    ).toMatchObject({
      entries: [
        { id: "keep-1", taskId: "t1" },
        { taskId: "t1" },
        { taskId: "t2" },
      ],
    });
    expect(nodeOf(`n [type=stack, entries="PG-1"]`)).toMatchObject({
      entries: [{ taskId: "t1" }],
    });
    expect(nodeOf(`n [type=stack]`)).toMatchObject({ entries: [] });
    expect(nodeOf(`n [type=stack, entries="[]"]`)).toMatchObject({
      entries: [],
    });
    expect(codes(`n [type=stack, entries="PG-9"]`)).toContain("name_not_found");
  });

  it("reads loops and groups", () => {
    const loop = build(
      `digraph p { subgraph cluster_n { type=loop; session=fresh; runs=4; runsSource=parameter; countMode=expected; condition="null"; mode=while; while="null" } }`,
    ).plan.nodes[0];
    expect(loop).toMatchObject({
      type: "loop",
      sessionPolicy: "fresh",
      runs: 4,
    });
    expect(
      codes(
        `subgraph cluster_n { type=loop; sessionPolicy=reuse; session=fresh }`,
      ),
    ).toContain("duplicate_field");
    expect(
      codes(`subgraph cluster_n { type=loop; sessionPolicy=reuse }`),
    ).toEqual([]);
    expect(codes(`subgraph cluster_n { type=group; parameters="[]" }`)).toEqual(
      [],
    );
  });

  it("reads assets, variables and swarms", () => {
    expect(codes(`n [type=asset, name="a.txt", file="null"]`)).toEqual(
      expect.any(Array),
    );
    expect(codes(`n [type=asset]`)).toEqual(expect.any(Array));
    expect(codes(`n [type=variable, name=missing]`)).toEqual(expect.any(Array));
    expect(
      codes(
        `n [type=swarm, name=S, task="{}", main="{}", workers="[]", directory=d, timeoutMinutes=5, executionTarget="{}", memory="{}"]`,
      ),
    ).toContain("plan_invalid");
    expect(codes(`n [type=swarm]`)).toContain("plan_invalid");
  });
});

describe("agent nodes", () => {
  it("resolves the agent in both forms", () => {
    expect(nodeOf(agent(``))).toMatchObject({ agentId: "a1" });
    expect(nodeOf(`n [type=agent, agentId=a1]`)).toMatchObject({
      agentId: "a1",
    });
    expect(codes(`n [type=agent]`)).toContain("invalid_value");
    expect(codes(`n [type=agent, agent=Coder, agentId=a1]`)).toContain(
      "duplicate_field",
    );
    expect(codes(`n [type=agent, agent=Nobody]`)).toContain("name_not_found");
  });

  it("reads the personal agent, completion and gate", () => {
    expect(nodeOf(agent(`personalAgent=Pers`))).toMatchObject({
      personalAgentId: "pa1",
    });
    expect(nodeOf(agent(`personalAgent=auto`))).toMatchObject({
      personalAgentId: null,
    });
    expect(nodeOf(agent(`personalAgentId=pa1`))).toMatchObject({
      personalAgentId: "pa1",
    });
    expect(codes(agent(`personalAgent=Nobody`))).toContain("name_not_found");
    expect(nodeOf(agent(`completion=todos, role=closeout`))).toMatchObject({
      completion: "todos",
      role: "closeout",
    });
    expect(nodeOf(agent(`checks="a, b,,"`))).toMatchObject({
      completionGate: { requiredChecks: ["a", "b"] },
    });
    expect(
      nodeOf(
        agent(
          `completionGate="{\\"version\\":1,\\"requiredChecks\\":[\\"z\\"]}"`,
        ),
      ),
    ).toMatchObject({ completionGate: { requiredChecks: ["z"] } });
    expect(codes(agent(`checks=""`))).toEqual(["plan_invalid"]);
  });

  it("changes the configuration copy", () => {
    expect(
      nodeOf(agent(`model="gpt-5", reasoning=high, name=Copy`)),
    ).toMatchObject({
      configuration: { model: "gpt-5", reasoningEffort: "high", name: "Copy" },
    });
    expect(
      nodeOf(agent(`model="gpt-5", provider=codex_cli, reasoning=""`)),
    ).toMatchObject({
      configuration: { provider: "codex_cli", reasoningEffort: null },
    });
    expect(codes(agent(`model=nothing`))).toContain("name_not_found");
    expect(codes(agent(`provider=nobody`))).toContain("name_not_found");
    expect(codes(agent(`configuration="{}", model=x`))).toContain(
      "duplicate_field",
    );
    expect(codes(agent(`configuration="{}"`))).toContain("plan_invalid");
    expect(codes(`n [type=agent, agentId=none, model=x]`)).toContain(
      "invalid_value",
    );
  });

  it("reads the target of an agent node", () => {
    expect(nodeOf(agent(`target=local`))).toMatchObject({
      executionTarget: { kind: "local" },
    });
  });

  it("keeps the stored configuration of an unchanged agent", () => {
    const stored = nodeOf(agent(`name=Stored`));
    const previous = { nodes: [stored] };
    expect(nodeOf(agent(``), previous)).toMatchObject({
      configuration: { name: "Stored" },
    });
  });
});

describe("starts, ends, jumps and signals", () => {
  it("reads starts", () => {
    expect(
      nodeOf(
        `n [type=start, name=Go, callable=true, inputs="goal:text!, n:number"]`,
      ),
    ).toMatchObject({
      name: "Go",
      callable: true,
      inputs: [
        { name: "goal", type: "text", isRequired: true },
        { name: "n", type: "number", isRequired: false },
      ],
    });
    expect(nodeOf(`n [type=start, inputs="[]"]`)).toMatchObject({ inputs: [] });
    expect(codes(`n [type=start, inputs="a:b:c"]`)).toContain("invalid_value");
    expect(codes(`n [type=start, inputs="a:bogus"]`)).toContain(
      "invalid_value",
    );
  });

  it("reads ends", () => {
    expect(nodeOf(`n [type=end, returns="a:number, b"]`)).toMatchObject({
      returns: [
        { name: "a", type: "number" },
        { name: "b", type: "text" },
      ],
    });
    expect(nodeOf(`n [type=end, bindings="{}"]`)).toMatchObject({
      bindings: {},
    });
    expect(codes(`n [type=end, bindings="x"]`)).toContain("invalid_value");
    expect(codes(`n [type=end, returns="a!"]`)).toContain("invalid_value");
  });

  it("reads signals without a name", () => {
    expect(nodeOf(`n [type=signal, signalName=go]`)).toMatchObject({
      signalName: "go",
    });
    expect(nodeOf(`n [type=signal, name=Named, signalName=go]`)).toMatchObject({
      name: "Named",
    });
  });

  it("reads receiving and calling jumps", () => {
    expect(
      nodeOf(
        `n [type=jump, direction=in, name=Entry, isEnabled=false, inputs="a"]`,
      ),
    ).toMatchObject({ direction: "in", name: "Entry", isEnabled: false });
    expect(nodeOf(`n [type=jump, direction=in]`)).toMatchObject({
      name: "n",
      isEnabled: true,
      inputs: [],
    });
    expect(
      nodeOf(
        `n [type=jump, direction=out, name=Call, target="{\\"planId\\":\\"p\\",\\"nodeId\\":\\"x\\"}", wait=signal, signalName=done, timeoutMinutes=5, workspace=shared, payloadType=text, inputs="a", returns="b"]`,
      ),
    ).toBeUndefined();
    expect(nodeOf(`n [type=jump, direction=out]`)).toMatchObject({
      direction: "out",
      wait: "continue",
      timeout: { kind: "minutes", minutes: 60 },
      workspace: "own",
    });
    expect(
      nodeOf(`n [type=jump, direction=out, timeoutMinutes=unlimited]`),
    ).toMatchObject({ timeout: { kind: "unlimited" } });
    expect(codes(`n [type=jump]`)).toContain("invalid_value");
    expect(codes(`n [type=jump, direction=sideways]`)).toContain(
      "invalid_value",
    );
  });
});
