import { describe, expect, it } from "vitest";

import { clonePlanGraph } from "./AgentPlanClone";

import type { AgentPlanInput } from "@/definition/AgentPlan";

const SOURCE: AgentPlanInput = {
  name: "Source",
  workspaceId: "source-workspace",
  usage: "workspace",
  sharing: { isGlobal: true, targets: [], operator: "or" },
  projectId: "project",
  globals: { key: "value" },
  oneShot: true,
  executionTarget: { kind: "remote", workspaceId: "remote-source" },
  nodes: [
    {
      id: "task",
      type: "task",
      x: 0,
      y: 0,
      taskId: "ticket",
    },
  ],
  edges: [],
};

describe("clonePlanGraph", () => {
  it("creates a private copy with new identities and the saved globals", () => {
    const copy = clonePlanGraph(SOURCE, { expectedRevision: 1, name: "Copy" });
    expect(copy).toMatchObject({
      name: "Copy",
      workspaceId: "source-workspace",
      usage: "private",
      sharing: { isGlobal: false, targets: [], operator: "or" },
      globals: { key: "value" },
      executionTarget: { kind: "remote", workspaceId: "remote-source" },
    });
    expect(copy.nodes[0]?.id).not.toBe("task");
    expect(copy).not.toHaveProperty("oneShot");
    expect(copy).not.toHaveProperty("projectId");
  });

  it("prefers the requested workspace, target and one-shot mark", () => {
    const copy = clonePlanGraph(SOURCE, {
      expectedRevision: 1,
      name: "Copy",
      workspaceId: "other",
      executionTarget: { kind: "local" },
      oneShot: true,
    });
    expect(copy.workspaceId).toBe("other");
    expect(copy).not.toHaveProperty("executionTarget");
    expect(copy.oneShot).toBe(true);
  });

  it("copies a source without a target", () => {
    const { executionTarget, ...bare } = SOURCE;
    expect(executionTarget).toBeDefined();
    const copy = clonePlanGraph(bare, {
      expectedRevision: 1,
      name: "Copy",
      oneShot: false,
    });
    expect(copy).not.toHaveProperty("executionTarget");
    expect(copy).not.toHaveProperty("oneShot");
  });
});
