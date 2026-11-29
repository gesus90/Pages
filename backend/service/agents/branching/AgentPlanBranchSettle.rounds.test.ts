import { describe, expect, it } from "vitest";

import { settlePlanBranching } from "./AgentPlanBranchSettle";
import {
  activeRun,
  eventEdge,
  flowEdge,
  node,
  step,
  stepOf,
} from "./PlanBranchingTestFixture";
import { newPlanBranchingState } from "./AgentPlanBranchState";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";

const plan = {
  nodes: [node("a"), node("b"), node("r")],
  edges: [eventEdge("a", "b"), flowEdge("b", "r")],
};

function sender(extra: Partial<AgentPlanStepResult> = {}): AgentPlanStepResult {
  return step("a", { status: "succeeded", output: "news", ...extra });
}

function done(
  id: string,
  extra: Partial<AgentPlanStepResult> = {},
): AgentPlanStepResult {
  return step(id, { status: "succeeded", activation: 1, ...extra });
}

describe("settlePlanBranching refuses a new round", () => {
  it("fails the target when a sender has nothing to say", () => {
    const active = activeRun(plan, [
      sender({ output: "```pages-report\n{}\n```" }),
      done("b", { passed: true, branch: "true" }),
      done("r"),
    ]);

    expect(settlePlanBranching(active)).toBe(true);

    expect(stepOf(active, "b")).toMatchObject({
      status: "failed",
      error: "plan_event_prompt_empty",
      output: null,
      trigger: { kind: "event" },
      history: [{ activation: 1 }],
    });
  });

  it("fails the target when the news is too large", () => {
    const active = activeRun(plan, [
      sender({ output: "x".repeat(100_000) }),
      done("b"),
      done("r"),
    ]);

    settlePlanBranching(active);

    expect(stepOf(active, "b")?.error).toBe("plan_event_prompt_too_large");
  });

  it("fails the target once a node started too often", () => {
    const busyTarget = activeRun(plan, [
      sender(),
      done("b", { activation: 25 }),
      done("r"),
    ]);
    const busyRegion = activeRun(plan, [
      sender(),
      done("b"),
      done("r", { activation: 25 }),
    ]);
    const calm = activeRun(plan, [
      sender(),
      done("b", { activation: 24 }),
      done("r"),
    ]);

    settlePlanBranching(busyTarget);
    settlePlanBranching(busyRegion);
    settlePlanBranching(calm);

    expect(stepOf(busyTarget, "b")?.error).toBe("plan_activation_limit");
    expect(stepOf(busyRegion, "b")?.error).toBe("plan_activation_limit");
    expect(stepOf(calm, "b")?.status).toBe("waiting");
  });
});

describe("settlePlanBranching drops results that can no longer start", () => {
  it.each([
    {
      name: "failed target",
      steps: [sender(), done("b", { status: "failed" }), done("r")],
    },
    {
      name: "cancelled target",
      steps: [sender(), done("b", { status: "cancelled" }), done("r")],
    },
    {
      name: "skipped target",
      steps: [sender(), done("b", { status: "skipped" }), done("r")],
    },
    {
      name: "blocked target",
      steps: [sender(), done("b", { isBlocked: true }), done("r")],
    },
    {
      name: "failed follower",
      steps: [sender(), done("b"), done("r", { status: "failed" })],
    },
    {
      name: "cancelled follower",
      steps: [sender(), done("b"), done("r", { status: "cancelled" })],
    },
    {
      name: "blocked follower",
      steps: [sender(), done("b"), done("r", { isBlocked: true })],
    },
    { name: "missing target", steps: [sender()] },
  ])("drops the result for a $name", ({ steps }) => {
    const active = activeRun(plan, steps);

    expect(settlePlanBranching(active)).toBe(true);

    expect(active.branching?.pending).toEqual([]);
    expect(stepOf(active, "b")?.trigger).toBeUndefined();
  });
});

describe("settlePlanBranching waits for the round to end", () => {
  it.each([
    {
      name: "a running target",
      steps: [sender(), done("b", { status: "running" }), done("r")],
    },
    {
      name: "a running follower",
      steps: [sender(), done("b"), done("r", { status: "running" })],
    },
    { name: "a waiting follower", steps: [sender(), done("b"), step("r")] },
  ])("keeps the result while $name", ({ steps }) => {
    const active = activeRun(plan, steps);

    expect(settlePlanBranching(active)).toBe(false);

    expect(active.branching?.pending).toHaveLength(1);
  });

  it("keeps the result while a controller still holds a node", () => {
    const active = activeRun(plan, [sender(), done("b"), done("r")]);
    active.controllers.set("r", new AbortController());

    expect(settlePlanBranching(active)).toBe(false);
    expect(active.branching?.pending).toHaveLength(1);
  });
});

describe("settlePlanBranching batches results", () => {
  const batchPlan = {
    nodes: [node("a1"), node("a2"), node("b"), node("x")],
    edges: [
      flowEdge("x", "b"),
      eventEdge("x", "other"),
      eventEdge("a2", "b"),
      eventEdge("a1", "b"),
    ],
  };

  it("starts the node once with all results in edge order", () => {
    const active = activeRun(batchPlan, [
      step("a1", { status: "succeeded", output: "one", activation: 3 }),
      step("a2", { status: "succeeded", output: "two" }),
      done("b"),
      done("x"),
    ]);
    active.branching = newPlanBranchingState();
    active.branching.queued.add("a1#3>b").add("a2#1>b");
    active.branching.pending.push(
      { targetId: "b", sourceId: "a1", sourceActivation: 3, prompt: "one" },
      { targetId: "b", sourceId: "a2", sourceActivation: 1, prompt: "two" },
      {
        targetId: "b",
        sourceId: "ghost",
        sourceActivation: 1,
        prompt: "three",
      },
    );

    settlePlanBranching(active);

    expect(active.branching.prompts.get("b")).toBe(
      [
        '### New information from "ghost"\n\nthree',
        '### New information from "a2"\n\ntwo',
        '### New information from "a1"\n\none',
      ].join("\n\n"),
    );
    expect(stepOf(active, "b")?.trigger?.sources.map((s) => s.stepId)).toEqual([
      "ghost",
      "a2",
      "a1",
    ]);
  });
});
