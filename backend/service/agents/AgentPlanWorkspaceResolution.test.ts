import { describe, expect, it, vi } from "vitest";

import { resolvePlanWorkspace } from "./AgentPlanWorkspaceResolution";

import type { AgentPlanInput } from "@/definition/AgentPlan";
import type { PlanDependencies } from "./AgentPlanDependencies";

/** Narrows a deliberately partial test double to the type the code under test expects. */
function cast<T>(value: unknown): T {
  return value as T;
}

const plan = cast<AgentPlanInput>({ workspaceId: "workspace-1" });

describe("resolvePlanWorkspace", () => {
  it("prefers the workspace catalog", async () => {
    const catalog = vi.fn().mockResolvedValue({ projectId: "from-catalog" });
    const resolve = vi.fn();
    const dependencies = {
      workspaceCatalog: { resolve: catalog },
      workspaces: { resolve },
    } as unknown as PlanDependencies;

    await expect(
      resolvePlanWorkspace(dependencies, "user", plan),
    ).resolves.toEqual({ projectId: "from-catalog" });
    expect(catalog).toHaveBeenCalledWith("user", plan);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("falls back to the workspace resolver without a catalog", async () => {
    const resolve = vi.fn().mockResolvedValue({ projectId: "fallback" });
    const dependencies = {
      workspaces: { resolve },
    } as unknown as PlanDependencies;

    await expect(
      resolvePlanWorkspace(dependencies, "user", plan),
    ).resolves.toEqual({ projectId: "fallback" });
    expect(resolve).toHaveBeenCalledWith("user", "workspace-1");
  });
});
