import { expect, it, vi } from "vitest";

import { planDependenciesForChannel } from "./AgentPlanChannel";

import type { PlanDependencies } from "./AgentPlanDependencies";

/** The channel binding reads only the three bound parts; the rest passes through. */
function asDependencies(parts: object): PlanDependencies {
  return parts as PlanDependencies;
}

it("binds workspaces, catalog and access to the channel and keeps the rest", () => {
  const workspaces = vi.fn(() => "workspaces-bound");
  const catalog = vi.fn(() => "catalog-bound");
  const access = vi.fn(() => "access-bound");
  const result: object = planDependenciesForChannel(
    asDependencies({
      plans: "plans",
      workspaces: { forChannel: workspaces },
      workspaceCatalog: { forChannel: catalog },
      access: { forChannel: access },
    }),
    "mcp",
  );
  expect(result).toEqual({
    plans: "plans",
    workspaces: "workspaces-bound",
    workspaceCatalog: "catalog-bound",
    access: "access-bound",
  });
  expect(workspaces).toHaveBeenCalledWith("mcp");
});

it("leaves an absent catalog absent", () => {
  const result = planDependenciesForChannel(
    asDependencies({
      workspaces: { forChannel: () => "w" },
      access: { forChannel: () => "a" },
    }),
    "ui",
  );
  expect(result.workspaceCatalog).toBeUndefined();
});
