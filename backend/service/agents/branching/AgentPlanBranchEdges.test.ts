import { describe, expect, it } from "vitest";

import { planEdgeState, planReadiness } from "./AgentPlanBranchEdges";
import { eventEdge, step } from "./PlanBranchingTestFixture";

import type {
  AgentPlanEdge,
  AgentPlanStepResult,
} from "@/definition/AgentPlan";

type Source = Pick<AgentPlanStepResult, "status" | "branch" | "stack">;

function edge(from: string, to: string, fromPort: string): AgentPlanEdge {
  return { from, to, fromPort, toPort: "flow-in" };
}

function result(source: Partial<Source>): AgentPlanStepResult {
  return step("source", { status: "succeeded", ...source });
}

describe("planEdgeState", () => {
  const flow = { fromPort: "flow-out" };

  it("keeps an edge without a result pending", () => {
    expect(planEdgeState(flow, undefined)).toBe("pending");
  });

  it("kills the edges of a skipped source", () => {
    expect(planEdgeState(flow, { status: "skipped" })).toBe("dead");
  });

  it("keeps the edges of a failed source pending", () => {
    expect(planEdgeState(flow, { status: "failed" })).toBe("pending");
  });

  it("kills the edges of a used-up stack", () => {
    const stack = { entryId: null, position: 0, total: 0 };
    expect(planEdgeState(flow, { status: "succeeded", stack })).toBe("dead");
  });

  it("satisfies a plain edge of a source without a branch", () => {
    const stack = { entryId: "entry", position: 1, total: 2 };
    expect(planEdgeState(flow, { status: "succeeded", stack })).toBe(
      "satisfied",
    );
  });

  it("kills the normal exit of a jump that took another output", () => {
    expect(planEdgeState(flow, { status: "succeeded", branch: "error" })).toBe(
      "dead",
    );
  });

  it("satisfies only the edge of the activated branch", () => {
    const source = { status: "succeeded", branch: "true" } as const;
    expect(planEdgeState({ fromPort: "true-out" }, source)).toBe("satisfied");
    expect(planEdgeState({ fromPort: "false-out" }, source)).toBe("dead");
  });
});

describe("planReadiness", () => {
  const edges = [edge("a", "c", "flow-out"), edge("b", "c", "flow-out")];
  const plan = { edges };

  it("starts a node without incoming edges", () => {
    expect(planReadiness(plan, new Map(), "a")).toBe("ready");
  });

  it("waits while one edge is pending", () => {
    const results = new Map([["a", result({})]]);
    expect(planReadiness(plan, results, "c")).toBe("wait");
  });

  it("starts when one edge is satisfied and the others are dead", () => {
    const results = new Map([
      ["a", result({})],
      ["b", result({ status: "skipped" })],
    ]);
    expect(planReadiness(plan, results, "c")).toBe("ready");
  });

  it("skips a node whose every edge is dead", () => {
    const results = new Map([
      ["a", result({ status: "skipped" })],
      ["b", result({ status: "skipped" })],
    ]);
    expect(planReadiness(plan, results, "c")).toBe("skip");
  });

  it("ignores event edges when ordering", () => {
    const withEvent = { edges: [...edges, eventEdge("x", "c")] };
    const results = new Map([
      ["a", result({})],
      ["b", result({})],
    ]);
    expect(planReadiness(withEvent, results, "c")).toBe("ready");
  });
});
