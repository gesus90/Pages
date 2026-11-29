import { describe, expect, it } from "vitest";

import { PlanNotationNames } from "./PlanNotationNames";

/** A controlled double for a collaborator the test does not exercise. */
function double(value: unknown): never {
  return value as never;
}

const REMOTE = "remote-ws";
const LOCAL = { kind: "local" } as const;
const REMOTE_TARGET = { kind: "remote", workspaceId: REMOTE } as const;

function model(id: string, name: string, extra = {}): Record<string, unknown> {
  return { id, name, model: name, provider: "codex_cli", ...extra };
}

const CATALOG = {
  workspaces: [
    { id: "ws1", name: "Main" },
    { id: "ws2", name: "Main" },
    { id: "ws3", name: "Other" },
  ],
  sources: {
    agents: [
      {
        id: "a1",
        name: "Coder",
        availability: { personalChoices: [{ id: "p1", name: "Pers" }] },
      },
      { id: "a2", name: "Writer", availability: { personalChoices: [] } },
    ],
    tasks: [
      { id: "t1", key: "PG-1" },
      { id: "t2", key: "PG-1" },
      { id: "t3", key: "PG-3" },
    ],
    models: [
      model("m1", "gpt-5", { name: "GPT Five", modelName: "gpt5" }),
      model("m2", "dup", { provider: "codex_cli" }),
      model("m3", "dup", { provider: "claude_cli" }),
      model("m4", "same", { provider: "x" }),
      model("m5", "same", { provider: "x" }),
      model("m6", "remote", { runnerRoute: { workspaceId: REMOTE } }),
    ],
    interpreters: [
      { id: "i1", name: "Bash" },
      { id: "i2", name: "Remote sh", runnerWorkspaceId: REMOTE },
    ],
    remoteTargets: [{ workspaceId: REMOTE, workspaceName: "Remote box" }],
  },
  wikiPages: [
    { id: "w1", title: "Home" },
    { id: "w2", title: "Docs" },
  ],
};

const names = new PlanNotationNames(CATALOG as never);
const bare = new PlanNotationNames(
  double({ workspaces: [], sources: { agents: [], tasks: [] }, wikiPages: [] }),
);

describe("resolving", () => {
  it("lets an identifier win", () => {
    expect(names.workspace("ws3")).toEqual({ id: "ws3" });
  });

  it("matches exact names, then ignoring case", () => {
    expect(names.workspace("Other")).toEqual({ id: "ws3" });
    expect(names.workspace("other")).toEqual({ id: "ws3" });
    expect(names.agent("coder")).toEqual({ id: "a1" });
  });

  it("reports ambiguous and unknown names with candidates", () => {
    expect(names.workspace("Main")).toEqual({
      code: "name_ambiguous",
      candidates: [
        { id: "ws1", name: "Main" },
        { id: "ws2", name: "Main" },
      ],
    });
    expect(names.workspace("None")).toMatchObject({ code: "name_not_found" });
  });

  it("resolves the other catalogs", () => {
    expect(names.personalAgent("a1", "Pers")).toEqual({ id: "p1" });
    expect(names.personalAgent("a2", "Pers")).toMatchObject({
      code: "name_not_found",
    });
    expect(names.personalAgent("ghost", "Pers")).toMatchObject({
      code: "name_not_found",
    });
    expect(names.interpreter(LOCAL, "Bash")).toEqual({ id: "i1" });
    expect(names.interpreter(REMOTE_TARGET, "Remote sh")).toEqual({ id: "i2" });
    expect(names.remoteTarget("Remote box")).toEqual({ id: REMOTE });
    expect(names.ticket("PG-3")).toEqual({ id: "t3" });
    expect(names.wiki("Docs")).toEqual({ id: "w2" });
    expect(names.model(LOCAL, "GPT Five", null)).toEqual({ id: "m1" });
    expect(names.model(LOCAL, "gpt5", null)).toEqual({ id: "m1" });
    expect(names.model(LOCAL, "dup", null)).toMatchObject({
      code: "name_ambiguous",
    });
    expect(names.model(LOCAL, "dup", "claude_cli")).toEqual({ id: "m3" });
    expect(names.model(REMOTE_TARGET, "remote", null)).toEqual({ id: "m6" });
  });

  it("copes with a catalog without optional parts", () => {
    expect(bare.model(LOCAL, "x", null)).toMatchObject({
      code: "name_not_found",
    });
    expect(bare.remoteTarget("x")).toMatchObject({ code: "name_not_found" });
    expect(bare.interpreter(LOCAL, "x")).toMatchObject({
      code: "name_not_found",
    });
  });
});

describe("naming back", () => {
  it("names the model behind a key", () => {
    expect(names.findModel(LOCAL, "m1")).toMatchObject({ id: "m1" });
    expect(names.findModel(LOCAL, "none")).toBeUndefined();
    expect(names.modelName(LOCAL, "m1")).toEqual({
      model: "gpt-5",
      provider: null,
    });
    expect(names.modelName(LOCAL, "m2")).toEqual({
      model: "dup",
      provider: "codex_cli",
    });
    expect(names.modelName(LOCAL, "m4")).toEqual({
      model: "m4",
      provider: null,
    });
    expect(names.modelName(LOCAL, "none")).toBeNull();
  });

  it("names objects only where the name is unique", () => {
    expect(names.workspaceName("ws3")).toBe("Other");
    expect(names.workspaceName("ws1")).toBe("ws1");
    expect(names.agentName("a1")).toBe("Coder");
    expect(names.agentName("none")).toBeNull();
    expect(names.personalAgentName("a1", "p1")).toBe("Pers");
    expect(names.interpreterName(LOCAL, "i1")).toBe("Bash");
    expect(names.interpreterName(REMOTE_TARGET, "i1")).toBeNull();
    expect(names.remoteTargetName(REMOTE)).toBe("Remote box");
    expect(names.remoteTargetName("other")).toBe("other");
    expect(names.ticketKey("t3")).toBe("PG-3");
    expect(names.ticketKey("t1")).toBe("t1");
    expect(names.wikiTitle("w1")).toBe("Home");
  });

  it("never names an empty name", () => {
    const empty = new PlanNotationNames(
      double({ ...CATALOG, workspaces: [{ id: "x", name: "" }] }),
    );
    expect(empty.workspaceName("x")).toBe("x");
  });
});
