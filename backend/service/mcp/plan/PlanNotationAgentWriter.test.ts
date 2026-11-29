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

function model(
  id: string,
  name: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { id, name, model: name, provider: null, ...extra };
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

describe("agent nodes", () => {
  const step = (id: string, extra: Record<string, unknown>): unknown => ({
    id,
    type: "agent",
    agentId: "a1",
    personalAgentId: null,
    instruction: "",
    bindings: {},
    ...AT,
    ...extra,
  });

  it("writes agents, personal agents and gates", () => {
    const text = write([
      step("n1", { agentId: "" }),
      step("n2", { agentId: "zz" }),
      step("n3", { agentId: "a1", personalAgentId: "", instruction: "do" }),
      step("n4", { personalAgentId: "pa1", role: "closeout" }),
      step("n5", { personalAgentId: "pa2" }),
      step("n6", { personalAgentId: "nobody" }),
      step("n7", {
        completion: "todos",
        completionGate: { version: 1, requiredChecks: ["a", "b"] },
      }),
      step("n8", {
        completionGate: { version: 1, requiredChecks: ["a,b", ""] },
      }),
      step("n9", { completion: "report", agentId: "a2" }),
    ]);
    expect(line(text, "n1 ")).toContain('agentId=""');
    expect(line(text, "n2 ")).toContain('agentId="zz"');
    expect(line(text, "n3 ")).toContain('personalAgentId=""');
    expect(line(text, "n3 ")).toContain('instruction="do"');
    expect(line(text, "n4 ")).toContain("personalAgent=Pers");
    expect(line(text, "n4 ")).toContain("role=closeout");
    expect(line(text, "n5 ")).toContain('personalAgentId="pa2"');
    expect(line(text, "n6 ")).toContain('personalAgentId="nobody"');
    expect(line(text, "n7 ")).toContain("completion=todos");
    expect(line(text, "n7 ")).toContain('checks="a,b"');
    expect(line(text, "n8 ")).toContain("completionGate=");
    expect(line(text, "n9 ")).not.toContain("completion=");
  });

  it("writes the node's own target", () => {
    const text = write([step("n1", { executionTarget: { kind: "local" } })]);
    expect(text).toContain("target=local");
  });
});

describe("agent configurations", () => {
  const stored = (extra: Record<string, unknown> = {}): unknown => ({
    name: "Coder",
    revision: 1,
    modelProfileId: "a1",
    model: "gpt",
    provider: null,
    reasoningEffort: null,
    template: { markdown: "", parameters: [], directoryParameter: null },
    ...extra,
  });
  const step = (
    configuration: unknown,
    extra: Record<string, unknown> = {},
  ): unknown => ({
    id: "n",
    type: "agent",
    agentId: "a1",
    personalAgentId: null,
    instruction: "",
    bindings: {},
    configuration,
    ...AT,
    ...extra,
  });
  const models = [
    model("m1", "alpha"),
    model("m2", "beta", { modelName: "Beta Pro", name: "Beta" }),
    model("m3", "dup", { provider: "openrouter" }),
    model("m4", "dup", { provider: "claude_cli" }),
    model("m5", "twin", { provider: "openrouter" }),
    model("m6", "twin", { provider: "openrouter" }),
  ];
  const run = (
    configuration: unknown,
    extra: Record<string, unknown> = {},
  ): string => write([step(configuration, extra)], { sources: { models } });

  it("writes nothing for an unchanged copy", () => {
    expect(run(stored())).not.toContain("configuration");
    expect(write([step(undefined)])).toContain("n [type=agent");
  });

  it("writes reasoning, name and model overrides", () => {
    const reasoning = run(stored({ reasoningEffort: "high" }));
    expect(reasoning).toContain("reasoning=high");
    expect(run(stored({ name: "Other" }))).toContain('name="Other"');
    const swapped = run(
      stored({ modelProfileId: "m2", model: "beta", name: "Coder" }),
    );
    expect(swapped).toContain("model=beta");
  });

  it("writes the empty reasoning level of a copy that drops it", () => {
    const text = write([step(stored())], {
      sources: {
        models,
        agents: [agentChoice("a1", "Coder", { reasoningEffort: "low" })],
      },
    });
    expect(text).toContain('reasoning=""');
  });

  it("names the provider where the model name alone is ambiguous", () => {
    const text = run(
      stored({ modelProfileId: "m3", model: "dup", provider: "openrouter" }),
    );
    expect(text).toContain("model=dup, provider=openrouter");
  });

  it("falls back to the identifier where no short form is unique", () => {
    const text = run(
      stored({ modelProfileId: "m5", model: "twin", provider: "openrouter" }),
    );
    expect(text).toContain("model=m5");
  });
});

describe("agent configuration fallbacks", () => {
  const stored = (extra: Record<string, unknown> = {}): unknown => ({
    name: "Coder",
    revision: 1,
    modelProfileId: "a1",
    model: "gpt",
    provider: null,
    reasoningEffort: null,
    template: { markdown: "", parameters: [], directoryParameter: null },
    ...extra,
  });
  const step = (
    configuration: unknown,
    extra: Record<string, unknown> = {},
  ): unknown => ({
    id: "n",
    type: "agent",
    agentId: "a1",
    personalAgentId: null,
    instruction: "",
    bindings: {},
    configuration,
    ...AT,
    ...extra,
  });
  const models = [model("m1", "alpha")];
  const run = (
    configuration: unknown,
    extra: Record<string, unknown> = {},
  ): string => write([step(configuration, extra)], { sources: { models } });

  it("writes the whole copy where the difference needs it", () => {
    expect(run(stored({ modelProfileId: "gone", model: "x" }))).toContain(
      "configuration=",
    );
    expect(
      run(
        stored({
          template: { markdown: "x", parameters: [], directoryParameter: null },
        }),
      ),
    ).toContain("configuration=");
    expect(run(stored(), { agentId: "zz" })).toContain("configuration=");
  });

  it("writes the whole copy where the current copy does not read", () => {
    const text = write([step(stored())], {
      sources: { agents: [agentChoice("a1", "Coder", { revision: 0 })] },
    });
    expect(text).toContain("configuration=");
  });

  it("does not hide a fault of a model route", () => {
    expect(() =>
      write(
        [
          step(stored({ modelProfileId: "mr", model: "routed" }), {
            executionTarget: { kind: "remote", workspaceId: REMOTE },
          }),
        ],
        {
          sources: {
            models: [
              model("mr", "routed", { runnerRoute: { workspaceId: REMOTE } }),
            ],
          },
        },
      ),
    ).toThrow();
  });
});
