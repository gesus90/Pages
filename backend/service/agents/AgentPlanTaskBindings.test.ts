import { describe, expect, it } from "vitest";

import { planTaskBindings } from "./AgentPlanTaskBindings";

import type { AgentPlan } from "@/definition/AgentPlan";

function agentNode(
  id: string,
  agentId: string,
  personalAgentId: string | null,
  bindings: object,
): object {
  return { id, type: "agent", agentId, personalAgentId, bindings };
}

describe("planTaskBindings", () => {
  it("lists each agent and ticket pair once, with the personal agent", () => {
    const plan = {
      nodes: [
        { id: "t1", type: "task", taskId: "ticket-1" },
        agentNode("a", "agent-1", null, {
          one: { kind: "source", nodeId: "t1" },
          two: { kind: "source", nodeId: "t1" },
          three: { kind: "source", nodeId: "unknown" },
          four: { kind: "value" },
        }),
        agentNode("b", "agent-2", "personal", {
          one: { kind: "source", nodeId: "t1" },
        }),
      ],
      edges: [],
    } as unknown as AgentPlan;
    expect(planTaskBindings(plan)).toEqual([
      { agentId: "agent-1", taskId: "ticket-1" },
      { agentId: "agent-2", taskId: "ticket-1" },
      { agentId: "personal", taskId: "ticket-1" },
    ]);
  });
});
