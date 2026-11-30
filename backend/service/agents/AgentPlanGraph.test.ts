import { beforeEach, expect, it, vi } from "vitest";

import { emptyAgentPlan } from "@/definition/AgentPlan";
import { AgentPlanValidationError } from "@/backend/error/AgentPlanValidationError";

import { planSteps, validatePlanGraph } from "./AgentPlanGraph";
import { readPlanSnapshot } from "./AgentPlanSnapshot";

import type { AgentPlan } from "@/definition/AgentPlan";

const issuesOf = vi.hoisted(() => vi.fn());

vi.mock("@/definition/AgentPlanGraph", async () => ({
  ...(await vi.importActual("@/definition/AgentPlanGraph")),
  planConnectionIssues: issuesOf,
}));

function planOf(nodes: readonly object[]): AgentPlan {
  return readPlanSnapshot({
    plan: { ...emptyAgentPlan(), id: "plan", nodes, edges: [] },
    steps: [],
  }).plan;
}

const plan = planOf([
  { id: "a", type: "agent", bindings: { topic: { kind: "value" } } },
  { id: "b", type: "agent", bindings: {} },
  { id: "c", type: "end" },
]);

beforeEach(() => {
  issuesOf.mockReset();
});

it("lists only agent nodes", () => {
  expect(planSteps(plan).map((step) => step.id)).toEqual(["a", "b"]);
});

it("accepts a plan without relevant issues", () => {
  issuesOf.mockReturnValue([
    { nodeId: "a", port: "other", reason: "port" },
    { nodeId: "b", port: "topic", reason: "port" },
    { nodeId: "a", port: null, reason: "port" },
    { nodeId: "c", port: "topic", reason: "port" },
    { nodeId: "a", port: "topic", reason: "agent" },
  ]);
  expect(() => validatePlanGraph(plan, [])).not.toThrow();
});

it("rejects duplicate nodes and bindings to unknown ports", () => {
  issuesOf.mockReturnValue([
    { nodeId: null, port: null, reason: "duplicateNode" },
    { nodeId: "a", port: "topic", reason: "port" },
  ]);
  expect(() => validatePlanGraph(plan, [])).toThrow(AgentPlanValidationError);
});
