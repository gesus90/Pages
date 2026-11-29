import { describe, expect, it } from "vitest";

import { PlanNotationNames } from "./PlanNotationNames";
import { readPlanNotationDocument } from "./PlanNotationParser";
import { PlanNotationReader, readPlanNotationHead } from "./PlanNotationReader";

import type { PlanNotationBuild } from "./PlanNotationReader";

const REMOTE = "22222222-2222-4222-8222-222222222222";
const HEAD = "digraph p { s [type=start]; e [type=end]; s -> e }";
const CHAIN = (extra: string): string =>
  `digraph p { ${extra} s [type=start]; e [type=end]; s -> e }`;

function parameter(name: string, type: string): Record<string, unknown> {
  return { name, description: "", type, isRequired: false, defaultValue: null };
}

function model(id: string, name: string, extra = {}): Record<string, unknown> {
  return {
    id,
    name,
    model: name,
    modelName: `${name}-x`,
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
    parameters: [parameter("goal", "text"), parameter("ticket", "ticket")],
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
  agents: [
    AGENT,
    { ...AGENT, id: "a2", name: "Twin" },
    { ...AGENT, id: "a3", name: "Twin" },
  ],
  tasks: [
    { id: "t1", key: "PG-1" },
    { id: "t2", key: "PG-2" },
  ],
  models: [
    model("m1", "gpt-5"),
    model("m2", "other", { provider: "claude_cli" }),
    model("m3", "remote-m", { runnerRoute: { workspaceId: REMOTE } }),
  ],
  interpreters: [
    { id: "i1", name: "Bash" },
    { id: "i2", name: "Rsh", runnerWorkspaceId: REMOTE },
  ],
  remoteTargets: [{ workspaceId: REMOTE, workspaceName: "Remote box" }],
};

interface Setup {
  readonly previous?: unknown;
  readonly target?: unknown;
}

function read(notation: string, setup: Setup = {}): PlanNotationBuild {
  const catalog = {
    workspaces: [
      { id: "ws1", name: "Main", kind: "local" },
      { id: REMOTE, name: "Remote box", kind: "remote" },
    ],
    sources: SOURCES,
    wikiPages: [{ id: "w1", title: "Home" }],
  };
  const context = {
    names: new PlanNotationNames(catalog as never),
    sources: SOURCES as never,
    previous: (setup.previous ?? null) as never,
    planTarget: (setup.target ?? { kind: "local" }) as never,
    findings: { issues: [] },
  };
  return new PlanNotationReader(context).read(
    readPlanNotationDocument(notation),
    "ws1",
  );
}

function codes(notation: string, setup: Setup = {}): string[] {
  return read(notation, setup).issues.map((issue) => issue.code);
}

describe("readPlanNotationHead", () => {
  it("names the workspace as written", () => {
    expect(
      readPlanNotationHead(
        readPlanNotationDocument("digraph { workspace=Main }"),
      ),
    ).toMatchObject({ workspace: { value: "Main", isIdentifier: false } });
    expect(
      readPlanNotationHead(
        readPlanNotationDocument("digraph { workspaceId=ws1 }"),
      ),
    ).toMatchObject({ workspace: { isIdentifier: true } });
    expect(
      readPlanNotationHead(readPlanNotationDocument("digraph { }")),
    ).toEqual({ workspace: null });
  });
});

describe("plan attributes", () => {
  it("reads a valid plan without findings", () => {
    const build = read(HEAD);
    expect(build.issues).toEqual([]);
    expect(build.rankdir).toBe("TB");
    expect(build.plan).toMatchObject({
      name: "p",
      workspaceId: "ws1",
      usage: "private",
      globals: {},
    });
  });

  it("reads name, usage, rankdir, globals and workspace words", () => {
    const build = read(
      `digraph { name="Long"; usage=workspace; rankdir=LR; global.a="1"; global.b="2"; workspace=Main; s [type=start]; e [type=end]; s -> e }`,
    );
    expect(build.issues).toEqual([]);
    expect(build.rankdir).toBe("LR");
    expect(build.plan).toMatchObject({
      name: "Long",
      usage: "workspace",
      globals: { a: "1", b: "2" },
    });
  });

  it("reads the workspace long form and flags both forms", () => {
    expect(
      codes(
        `digraph p { workspaceId=ws1; s [type=start]; e [type=end]; s -> e }`,
      ),
    ).toEqual([]);
    expect(
      codes(
        `digraph p { workspace=Main; workspaceId=ws1; s [type=start]; e [type=end]; s -> e }`,
      ),
    ).toContain("duplicate_field");
  });

  it("flags a name given twice and an unknown plan attribute", () => {
    expect(codes(`digraph p { name=x }`)).toContain("duplicate_field");
    expect(
      codes(`digraph { name=x; s [type=start]; e [type=end]; s -> e }`),
    ).toEqual([]);
    expect(codes(`digraph { bogus=1 }`)).toContain("unknown_attribute");
    expect(read(`digraph { }`).plan.name).toBe("");
  });

  it("reads globals as JSON and flags misuse", () => {
    const ok = read(
      `digraph { globals="{\\"k\\":\\"v\\"}"; s [type=start]; e [type=end]; s -> e }`,
    );
    expect(ok.plan.globals).toEqual({ k: "v" });
    expect(
      codes(`digraph { globals="{\\"k\\":\\"v\\"}"; global.k="v" }`),
    ).toContain("duplicate_field");
    for (const bad of ['"[1]"', '"{\\"k\\":1}"', '"null"', '"nope"'])
      expect(codes(`digraph { globals=${bad} }`)).toContain("invalid_value");
  });
});

describe("plan sharing and target", () => {
  it("reads sharing", () => {
    expect(read(HEAD).plan.sharing).toEqual({
      isGlobal: false,
      targets: [],
      operator: "or",
    });
    expect(read(CHAIN(`sharing="null";`)).plan.sharing).toBeUndefined();
    expect(
      read(
        CHAIN(
          `sharing="{\\"isGlobal\\":true,\\"targets\\":[],\\"operator\\":\\"or\\"}";`,
        ),
      ).plan.sharing,
    ).toMatchObject({ isGlobal: true });
    expect(codes(CHAIN(`sharing="{\\"isGlobal\\":5}";`))).toContain(
      "invalid_value",
    );
  });

  it("reads the plan target in its forms", () => {
    expect(read(CHAIN(`target=local;`)).plan.executionTarget).toEqual({
      kind: "local",
    });
    expect(read(CHAIN(`target="Remote box";`)).plan.executionTarget).toEqual({
      kind: "remote",
      workspaceId: REMOTE,
    });
    expect(codes(CHAIN(`target=nowhere;`))).toContain("name_not_found");
    expect(
      read(CHAIN(`executionTarget="{\\"kind\\":\\"local\\"}";`)).plan
        .executionTarget,
    ).toEqual({ kind: "local" });
    expect(codes(CHAIN(`executionTarget="{\\"kind\\":\\"x\\"}";`))).toContain(
      "invalid_value",
    );
    expect(codes(CHAIN(`target=local; executionTarget="{}";`))).toContain(
      "duplicate_field",
    );
  });

  it("lets the plan target apply to nodes without their own", () => {
    const build = read(
      `digraph p { target="Remote box"; s [type=start]; a [type=agent, agent=Coder, model="remote-m"]; e [type=end]; s -> a -> e }`,
    );
    expect(build.issues.map((issue) => issue.code)).not.toContain(
      "name_not_found",
    );
  });
});

describe("edges and order", () => {
  // Edge statements and the stored order of nodes.
  it("keeps the stored order of nodes", () => {
    const previous = {
      nodes: [
        { id: "e", type: "end" },
        { id: "s", type: "start" },
      ],
    };
    const build = read(
      `digraph p { n [type=end]; s [type=start]; e [type=end]; s -> e }`,
      { previous },
    );
    expect(build.plan.nodes.map((node) => node.id)).toEqual(["e", "s", "n"]);
  });

  it("reports an edge to an unknown node", () => {
    expect(codes(`digraph p { s [type=start]; s -> ghost }`)).toContain(
      "unknown_node",
    );
  });

  it("skips edges of a rejected node", () => {
    const issues = codes(
      `digraph p { s [type=start]; x [type=bogus]; s -> x }`,
    );
    expect(issues).toEqual(["invalid_value"]);
  });

  it("reports a refused link at its end", () => {
    expect(
      codes(`digraph p { s [type=start]; e [type=end]; s -> e [in=nothing] }`),
    ).toContain("unknown_port");
    expect(
      codes(`digraph p { s [type=start]; e [type=end]; e -> s }`).length,
    ).toBeGreaterThan(0);
  });

  it("reports a link refused at its target at the target", () => {
    const issues = read(
      `digraph p { s [type=start]; a [type=agent, agent=Coder]; n [type=parameter, name=goal, value=x]; n -> a [in=goal]; n -> a [in=goal]; a -> s [in=goal]; s -> a [in=ghost] }`,
    ).issues;
    expect(issues.map((issue) => issue.code)).toContain("duplicate_field");
    expect(issues.map((issue) => issue.nodeId)).toContain("a");
  });

  it("lets a written loop mode win over its data edges", () => {
    const build = read(
      `digraph p { n [type=parameter, value=3]; subgraph cluster_l { type=loop; runsSource=value; mode=count; a [type=agent, agent=Coder] }; s [type=start]; e [type=end]; s -> l; l -> e; n -> l [in=runs] }`,
    );
    const loop = build.plan.nodes.find((node) => node.id === "l");
    expect(loop).toMatchObject({ runsSource: "value" });
  });

  it("reports a refusal of the plan reader at the document", () => {
    expect(read(`digraph "${"n".repeat(500)}" { }`).issues).toEqual([
      { line: 1, column: 1, nodeId: null, code: "plan_invalid" },
    ]);
  });

  it("reports graph issues once per node, at the node", () => {
    const issues = read(
      `digraph p { s [type=start]; v [type=parameter, name="bad name", format=number, value=abc]; e [type=end]; s -> e }`,
    ).issues;
    expect(issues).toEqual([
      { line: 1, column: 29, nodeId: "v", code: "plan_invalid" },
    ]);
  });
});
