import { describe, expect, it, vi } from "vitest";

import { PlanNotationNames } from "./PlanNotationNames";
import { readPlanNotationDocument } from "./PlanNotationParser";
import { PlanNotationReader } from "./PlanNotationReader";
import type * as Module1 from "@/backend/agents/AgentPlanSettingsInput";
import type * as Module2 from "@/definition/AgentPlanGraph";
import type * as Module3 from "@/backend/agents/AgentPlanInput";

const controls = vi.hoisted(() => ({
  graphIssues: [] as { nodeId: string | null }[],
  failure: null as Error | null,
  sharingFailure: null as Error | null,
}));

vi.mock("@/backend/agents/AgentPlanSettingsInput", async (importOriginal) => {
  const original = await importOriginal<typeof Module1>();
  return {
    ...original,
    readPlanSharing: (input: unknown) => {
      if (controls.sharingFailure) throw controls.sharingFailure;
      return original.readPlanSharing(input);
    },
  };
});

vi.mock("@/definition/AgentPlanGraph", async (importOriginal) => ({
  ...(await importOriginal<typeof Module2>()),
  planConnectionIssues: () => controls.graphIssues,
}));

vi.mock("@/backend/agents/AgentPlanInput", async (importOriginal) => {
  const original = await importOriginal<typeof Module3>();
  return {
    ...original,
    readPlanInput: (input: unknown) => {
      if (controls.failure) throw controls.failure;
      return original.readPlanInput(input);
    },
  };
});

function read(
  notation = "digraph p { s [type=start]; e [type=end]; s -> e }",
): ReturnType<PlanNotationReader["read"]> {
  const catalog = {
    workspaces: [{ id: "ws1", name: "Main", kind: "local" }],
    sources: { agents: [], tasks: [] },
    wikiPages: [],
  };
  const reader = new PlanNotationReader({
    names: new PlanNotationNames(catalog as never),
    sources: catalog.sources,
    previous: null,
    planTarget: { kind: "local" },
    findings: { issues: [] },
  });
  return reader.read(readPlanNotationDocument(notation), "ws1");
}

describe("PlanNotationReader checks", () => {
  it("reports each node of the graph check once and others at the document", () => {
    controls.graphIssues = [
      { nodeId: "s" },
      { nodeId: "s" },
      { nodeId: null },
      { nodeId: null },
      { nodeId: "ghost" },
    ];
    expect(read().issues).toEqual([
      { line: 1, column: 13, nodeId: "s", code: "plan_invalid" },
      { line: 1, column: 1, nodeId: null, code: "plan_invalid" },
      { line: 1, column: 1, nodeId: "ghost", code: "plan_invalid" },
    ]);
    controls.graphIssues = [];
  });

  it("lets a fault of the plan reader through", () => {
    controls.failure = new TypeError("fault");
    expect(() => read()).toThrow("fault");
    controls.failure = null;
  });

  it("lets a fault of the sharing reader through", () => {
    controls.sharingFailure = new TypeError("fault");
    expect(() => read('digraph { sharing="{}" }')).toThrow("fault");
    controls.sharingFailure = null;
  });
});
