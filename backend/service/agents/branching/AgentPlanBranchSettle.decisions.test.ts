import { describe, expect, it } from "vitest";

import { settlePlanBranching } from "./AgentPlanBranchSettle";
import {
  activeRun,
  conditionEdge,
  flowEdge,
  node,
  portEdge,
  step,
  stepOf,
} from "./PlanBranchingTestFixture";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";

const decisionPlan = {
  nodes: [node("a"), node("d", "decision"), node("b"), node("c"), node("e")],
  edges: [
    conditionEdge("a", "d"),
    portEdge("d", "true-out", "b"),
    portEdge("d", "false-out", "c"),
    flowEdge("c", "e"),
  ],
};

function agent(extra: Partial<AgentPlanStepResult> = {}): AgentPlanStepResult {
  return step("a", {
    status: "succeeded",
    passed: true,
    activation: 2,
    ...extra,
  });
}

describe("settlePlanBranching decisions", () => {
  it("activates one output and skips the other branch", () => {
    const active = activeRun(decisionPlan, [
      agent(),
      step("d"),
      step("b"),
      step("c"),
      step("e"),
    ]);

    expect(settlePlanBranching(active)).toBe(true);

    expect(stepOf(active, "d")).toMatchObject({
      status: "succeeded",
      branch: "true",
      activation: 1,
      condition: { sourceStepId: "a", sourceActivation: 2, value: true },
    });
    expect(active.branching?.consumed.get("d")).toBe("a#2");
    expect(stepOf(active, "b")?.status).toBe("waiting");
    expect(stepOf(active, "c")?.status).toBe("skipped");
    expect(stepOf(active, "e")?.status).toBe("skipped");
  });

  it("counts a new activation of a decision that ran before", () => {
    const active = activeRun(decisionPlan, [
      agent({ passed: false }),
      step("d", { activation: 4 }),
      step("b"),
      step("c"),
      step("e"),
    ]);

    settlePlanBranching(active);

    expect(stepOf(active, "d")).toMatchObject({
      branch: "false",
      activation: 5,
    });
    expect(stepOf(active, "b")?.status).toBe("skipped");
  });

  it("fails a decision that finds no value", () => {
    const active = activeRun(decisionPlan, [
      agent({ passed: undefined }),
      step("d"),
      step("b"),
      step("c"),
      step("e"),
    ]);

    settlePlanBranching(active);

    expect(stepOf(active, "d")).toMatchObject({
      status: "failed",
      error: "plan_decision_input_invalid",
      activation: 1,
    });
    expect(active.branching?.consumed.size).toBe(0);
  });

  it("leaves model decisions and blocked decisions to others", () => {
    const model = {
      ...decisionPlan,
      nodes: [node("a"), node("d", "decision", { mode: "model" })],
    };
    const modelRun = activeRun(model, [agent(), step("d")]);
    const blockedRun = activeRun(decisionPlan, [
      agent(),
      step("d", { isBlocked: true }),
      step("b"),
      step("c"),
      step("e"),
    ]);

    expect(settlePlanBranching(modelRun)).toBe(false);
    expect(settlePlanBranching(blockedRun)).toBe(false);
    expect(stepOf(modelRun, "d")?.status).toBe("waiting");
    expect(stepOf(blockedRun, "d")?.status).toBe("waiting");
  });

  it("waits for a decision whose agent has not finished", () => {
    const active = activeRun(decisionPlan, [
      agent({ status: "running" }),
      step("d"),
      step("b"),
    ]);

    expect(settlePlanBranching(active)).toBe(false);
  });
});

describe("settlePlanBranching skipped nodes", () => {
  const skipPlan = {
    nodes: [
      node("a"),
      node("d", "decision"),
      node("l", "loop"),
      node("m", "loop"),
    ],
    edges: [portEdge("a", "false-out", "l"), flowEdge("a", "m")],
  };

  it("marks a skipped loop in the view of its loops", () => {
    const active = activeRun(skipPlan, [
      step("a", { status: "skipped" }),
      step("l"),
      step("m"),
    ]);
    active.view = {
      ...active.view,
      loops: [
        { id: "l", status: "waiting" },
        { id: "m", status: "waiting" },
      ] as never,
    };

    expect(settlePlanBranching(active)).toBe(true);

    expect(stepOf(active, "l")).toMatchObject({ status: "skipped" });
    expect(active.view.loops?.map((loop) => loop.status)).toEqual([
      "skipped",
      "skipped",
    ]);
  });

  it("copes with a run that has no loop list", () => {
    const active = activeRun(skipPlan, [
      step("a", { status: "skipped" }),
      step("l"),
      step("m", { isBlocked: true }),
    ]);

    settlePlanBranching(active);

    expect(stepOf(active, "l")?.status).toBe("skipped");
    expect(stepOf(active, "m")?.status).toBe("waiting");
    expect(active.view.loops).toBeUndefined();
  });

  it("keeps the other loops as they are", () => {
    const active = activeRun(skipPlan, [
      step("a", { status: "skipped" }),
      step("l"),
      step("m", { status: "succeeded" }),
    ]);
    active.view = {
      ...active.view,
      loops: [
        { id: "m", status: "succeeded" },
        { id: "l", status: "waiting" },
      ] as never,
    };

    settlePlanBranching(active);

    expect(active.view.loops?.map((loop) => loop.status)).toEqual([
      "succeeded",
      "skipped",
    ]);
  });
});
