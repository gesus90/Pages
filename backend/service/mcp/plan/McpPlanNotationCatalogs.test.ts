import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { PlanLayoutOverflowError } from "@/definition/AgentPlanAutoLayout";

import { McpPlanNotationCatalogs } from "./McpPlanNotationCatalogs";
import type * as Module1 from "@/definition/AgentPlanAutoLayout";
import type * as Module2 from "./PlanNotationParser";
import type { PlanNotationResolution } from "./PlanNotationNames";
import type * as Module3 from "./PlanNotationNames";

const controls = vi.hoisted(() => ({
  overflow: undefined as { containerId: string | null } | undefined,
  fault: false,
  ghostWorkspace: false,
  parserFault: false,
}));

vi.mock("@/definition/AgentPlanAutoLayout", async (importOriginal) => {
  const original = await importOriginal<typeof Module1>();
  return {
    ...original,
    layoutPlan: (...input: Parameters<typeof original.layoutPlan>) => {
      if (controls.fault) throw new TypeError("layout fault");
      if (controls.overflow)
        throw new original.PlanLayoutOverflowError(
          controls.overflow.containerId,
        );
      return original.layoutPlan(...input);
    },
  };
});

vi.mock("./PlanNotationParser", async (importOriginal) => {
  const original = await importOriginal<typeof Module2>();
  return {
    ...original,
    readPlanNotationDocument: (source: string) => {
      if (controls.parserFault) throw new TypeError("parser fault");
      return original.readPlanNotationDocument(source);
    },
  };
});

vi.mock("./PlanNotationNames", async (importOriginal) => {
  const original = await importOriginal<typeof Module3>();
  class Names extends original.PlanNotationNames {
    /** Resolves a workspace, or a ghost the catalog does not hold. */
    public override workspace(value: string): PlanNotationResolution {
      return controls.ghostWorkspace ? { id: "ghost" } : super.workspace(value);
    }
  }
  return { ...original, PlanNotationNames: Names };
});

/** A controlled double for a collaborator the test does not exercise. */
function double(value: unknown): never {
  return value as never;
}

const REMOTE = "22222222-2222-4222-8222-222222222222";
const ACTOR = double({ id: "u1" });

const WORKSPACES = [
  { id: "ws1", name: "Main", kind: "local", projectId: "pr1" },
  { id: REMOTE, name: "Remote box", kind: "remote", projectId: "pr1" },
  { id: "ws3", name: "Twin", kind: "local", projectId: "pr2" },
  { id: "ws4", name: "Twin", kind: "local", projectId: "pr2" },
];

const BODY = "s [type=start]; e [type=end]; s -> e";

interface Doubles {
  sources: ReturnType<typeof vi.fn>;
  catalogs: McpPlanNotationCatalogs;
}

function doubles(sourcesFailure: unknown = null): Doubles {
  const sources = vi.fn(async () => {
    if (sourcesFailure !== null) throw sourcesFailure;
    return { agents: [], tasks: [] };
  });
  const catalogs = new McpPlanNotationCatalogs({
    plans: double({ workspaces: async () => WORKSPACES, sources }),
    wiki: double({
      navigation: async () => ({
        nodes: [
          { id: "w1", title: "Home", projectId: "pr1" },
          { id: "w2", title: "Else", projectId: "pr2" },
        ],
      }),
    }),
  });
  return { sources, catalogs };
}

function stored(workspaceId: string): never {
  return double({ workspaceId, nodes: [], edges: [] });
}

describe("prepare", () => {
  it("reads a notation with a named workspace", async () => {
    const prepared = await doubles().catalogs.prepare(
      ACTOR,
      `digraph p { workspace=Main; ${BODY} }`,
      null,
    );
    expect(prepared.issues).toEqual([]);
    expect(prepared.plan).toMatchObject({ workspaceId: "ws1" });
    expect(prepared.locations.has("s")).toBe(true);
  });

  it("reads a workspace identifier and a remote workspace", async () => {
    const byId = await doubles().catalogs.prepare(
      ACTOR,
      `digraph p { workspaceId=ws1; ${BODY} }`,
      null,
    );
    expect(byId.plan?.workspaceId).toBe("ws1");
    const remote = await doubles().catalogs.prepare(
      ACTOR,
      `digraph p { workspace="Remote box"; ${BODY} }`,
      null,
    );
    expect(remote.plan?.workspaceId).toBe(REMOTE);
  });

  it("uses the workspace of the replaced plan", async () => {
    const prepared = await doubles().catalogs.prepare(
      ACTOR,
      `digraph p { ${BODY} }`,
      stored("ws1"),
    );
    expect(prepared.plan?.workspaceId).toBe("ws1");
  });

  it("answers a syntax error as findings", async () => {
    const prepared = await doubles().catalogs.prepare(ACTOR, "nonsense", null);
    expect(prepared.plan).toBeNull();
    expect(prepared.issues).toMatchObject([{ code: "syntax" }]);
  });

  it("lets a fault of the parser through", async () => {
    controls.parserFault = true;
    await expect(
      doubles().catalogs.prepare(ACTOR, "digraph {}", null),
    ).rejects.toThrow("parser fault");
    controls.parserFault = false;
  });

  it("needs a workspace from somewhere", async () => {
    const without = await doubles().catalogs.prepare(
      ACTOR,
      `digraph p { ${BODY} }`,
      null,
    );
    expect(without.issues).toMatchObject([{ code: "invalid_value" }]);
    const gone = await doubles().catalogs.prepare(
      ACTOR,
      `digraph p { ${BODY} }`,
      stored("missing"),
    );
    expect(gone.issues).toMatchObject([{ code: "invalid_value" }]);
  });
});

describe("prepare findings", () => {
  it("reports workspaces that do not resolve", async () => {
    const { catalogs } = doubles();
    const unknown = await catalogs.prepare(
      ACTOR,
      `digraph { workspace=Nope }`,
      null,
    );
    expect(unknown.issues).toMatchObject([{ code: "name_not_found" }]);
    expect(unknown.issues[0]?.candidates).toHaveLength(WORKSPACES.length);
    const ambiguous = await catalogs.prepare(
      ACTOR,
      `digraph { workspace=Twin }`,
      null,
    );
    expect(ambiguous.issues).toMatchObject([{ code: "name_ambiguous" }]);
    const badId = await catalogs.prepare(
      ACTOR,
      `digraph { workspaceId=nope }`,
      null,
    );
    expect(badId.issues).toMatchObject([{ code: "name_not_found" }]);
    controls.ghostWorkspace = true;
    const ghost = await catalogs.prepare(
      ACTOR,
      `digraph { workspace=Main }`,
      null,
    );
    controls.ghostWorkspace = false;
    expect(ghost.issues).toMatchObject([{ code: "name_not_found" }]);
  });

  it("refuses a workspace whose sources the person may not read", async () => {
    await expect(
      doubles(new AgentError("plan_access_denied")).catalogs.prepare(
        ACTOR,
        `digraph { workspace=Main }`,
        null,
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      doubles(new TypeError("down")).catalogs.prepare(
        ACTOR,
        `digraph { workspace=Main }`,
        null,
      ),
    ).rejects.toThrow("down");
  });

  it("turns a layout overflow into a finding", async () => {
    const { catalogs } = doubles();
    controls.overflow = { containerId: "s" };
    const framed = await catalogs.prepare(
      ACTOR,
      `digraph p { workspace=Main; ${BODY} }`,
      null,
    );
    controls.overflow = { containerId: null };
    const whole = await catalogs.prepare(
      ACTOR,
      `digraph p { workspace=Main; ${BODY} }`,
      null,
    );
    controls.overflow = { containerId: "ghost" };
    const unplaced = await catalogs.prepare(
      ACTOR,
      `digraph p { workspace=Main; ${BODY} }`,
      null,
    );
    controls.overflow = undefined;
    expect(framed.issues).toMatchObject([
      { code: "plan_invalid", nodeId: "s", column: 29 },
    ]);
    expect(whole.issues).toMatchObject([
      { code: "plan_invalid", nodeId: null, column: 1 },
    ]);
    expect(unplaced.issues).toMatchObject([{ nodeId: "ghost", column: 1 }]);
    expect(PlanLayoutOverflowError).toBeDefined();
  });

  it("lets other layout faults through", async () => {
    controls.fault = true;
    await expect(
      doubles().catalogs.prepare(
        ACTOR,
        `digraph p { workspace=Main; ${BODY} }`,
        null,
      ),
    ).rejects.toThrow("layout fault");
    controls.fault = false;
  });
});

describe("forPlan", () => {
  it("keeps the pages of the project of the workspace", async () => {
    const { catalogs, sources } = doubles();
    const catalog = await catalogs.forPlan(ACTOR, stored("ws1"));
    expect(catalog.wikiPages).toEqual([{ id: "w1", title: "Home" }]);
    expect(sources).toHaveBeenCalledWith("u1", "ws1");
  });

  it("falls back to empty sources", async () => {
    const missing = await doubles().catalogs.forPlan(ACTOR, stored("gone"));
    expect(missing.sources).toEqual({ agents: [], tasks: [] });
    const denied = await doubles(
      new AgentError("plan_access_denied"),
    ).catalogs.forPlan(ACTOR, stored("ws1"));
    expect(denied).toMatchObject({ sources: { agents: [] }, wikiPages: [] });
    await expect(
      doubles(new TypeError("down")).catalogs.forPlan(ACTOR, stored("ws1")),
    ).rejects.toThrow("down");
  });
});
