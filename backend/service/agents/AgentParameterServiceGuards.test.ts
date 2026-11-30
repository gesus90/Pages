import { expect, it, vi } from "vitest";

import { AgentParameterService } from "./AgentParameterService";

import type { AgentPlanTemplate } from "@/definition/AgentPlanConfiguration";

vi.mock("./AgentParameterBinding", () => ({
  bindAgentParameters: vi.fn(async () => ({
    markdown: "",
    directory: null,
    values: { ws: { type: "workspace", workspaceId: "never-resolved" } },
    wikiVersions: {},
    tickets: {},
    assetInputs: [],
  })),
}));

type Dependencies = ConstructorParameters<typeof AgentParameterService>[0];

it("has no directory when the bound workspace was never resolved", async () => {
  const dependencies = {
    profiles: { resolveDefinition: vi.fn() },
    workspaces: {
      resolve: vi.fn(async () => ({ id: "w", path: "/w", projectId: "p" })),
    },
    authorization: { snapshot: vi.fn() },
    content: { wiki: vi.fn() },
  } as unknown as Dependencies;
  const template = {
    markdown: "",
    parameters: [],
    directoryParameter: "ws",
  } as unknown as AgentPlanTemplate;
  const prepared = await new AgentParameterService(dependencies).prepare(
    "user-1",
    { agentId: "a", personalAgentId: null, workspaceId: "w" },
    {},
    template,
  );
  expect(prepared.directory).toBeNull();
});
