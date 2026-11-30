import { describe, expect, it } from "vitest";

import {
  localPlanScripts,
  scriptApprovalHash,
  scriptApprovalState,
} from "./AgentPlanScriptApproval";

function loose(value: unknown): never {
  return value as never;
}

function script(id: string, extra: object = {}): object {
  return {
    id,
    type: "script",
    content: `echo ${id}`,
    interpreterProfileId: "sh",
    ...extra,
  };
}

const plan = loose({
  workspaceId: "w1",
  nodes: [
    script("a"),
    script("disabled", { disabled: true }),
    script("remote", { executionTarget: { kind: "remote" } }),
    script("local", { executionTarget: { kind: "local" } }),
    { id: "agent", type: "agent" },
  ],
});

describe("AgentPlanScriptApproval", () => {
  it("selects the active local scripts", () => {
    expect(localPlanScripts(plan).map((node) => node.id)).toEqual([
      "a",
      "local",
    ]);
  });

  it("binds the hash to content, profile and workspace", () => {
    const base = loose({ content: "x", interpreterProfileId: "sh" });
    const hash = scriptApprovalHash({ workspaceId: "w" }, base);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(scriptApprovalHash({ workspaceId: "w2" }, base)).not.toBe(hash);
  });

  it("reports unapproved scripts", () => {
    const nodes = (plan as { nodes: { id: string }[] }).nodes;
    const approved = scriptApprovalHash(plan, nodes[0] as never);
    const state = scriptApprovalState(
      plan,
      new Map([["a", { contentHash: approved }]]),
    );
    expect(state).toEqual({ hasScripts: true, unapprovedStepIds: ["local"] });
    expect(
      scriptApprovalState({ workspaceId: "w", nodes: [] }, new Map()),
    ).toEqual({ hasScripts: false, unapprovedStepIds: [] });
  });
});
