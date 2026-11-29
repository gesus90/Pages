import { expect, it, vi } from "vitest";

vi.mock("@/definition/AgentPlanBranching", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  planEdgeKind: (): "branch" => "branch",
}));

it("writes a branch edge of an unnamed output as the true branch", async () => {
  const { writePlanNotation } = await import("./PlanNotationWriter");
  const stored: unknown = {
    name: "P",
    workspaceId: "ws1",
    usage: "private",
    globals: {},
    nodes: [],
    edges: [{ from: "a", fromPort: "x", to: "b", toPort: "y" }],
    revision: 1,
  };
  const catalogue: unknown = {
    workspaces: [],
    sources: { agents: [], tasks: [] },
    wikiPages: [],
  };
  const text = writePlanNotation(stored as never, catalogue as never);
  expect(text).toContain("a -> b [branch=true];");
});
