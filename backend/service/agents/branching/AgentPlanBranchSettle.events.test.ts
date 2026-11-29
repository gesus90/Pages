import { describe, expect, it } from "vitest";

import { settlePlanBranching } from "./AgentPlanBranchSettle";
import {
  activeRun,
  eventEdge,
  flowEdge,
  node,
  step,
  stepOf,
  stub,
} from "./PlanBranchingTestFixture";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";

const plan = {
  nodes: [node("a"), node("b"), node("r")],
  edges: [eventEdge("a", "b"), flowEdge("b", "r")],
};

function settled(id: string): AgentPlanStepResult {
  return step(id, { status: "succeeded", activation: 1 });
}

function sender(extra: Partial<AgentPlanStepResult> = {}): AgentPlanStepResult {
  return step("a", { status: "succeeded", output: "news", ...extra });
}

function target(extra: Partial<AgentPlanStepResult> = {}): AgentPlanStepResult {
  return step("b", { status: "succeeded", activation: 1, ...extra });
}

describe("settlePlanBranching starts a node again", () => {
  it("archives the last start and records the trigger", () => {
    const active = activeRun(plan, [
      sender({ activation: 2 }),
      target({
        output: "old",
        passed: true,
        branch: "true",
        session: stub({ startedAt: "s", endedAt: "e" }),
      }),
      settled("r"),
    ]);

    expect(settlePlanBranching(active)).toBe(true);

    expect(stepOf(active, "b")).toMatchObject({
      status: "waiting",
      output: null,
      trigger: {
        kind: "event",
        sources: [{ stepId: "a", activation: 2 }],
        promptLength: 34,
      },
      history: [
        {
          activation: 1,
          status: "succeeded",
          output: "old",
          startedAt: "s",
          endedAt: "e",
          passed: true,
          branch: "true",
        },
      ],
    });
    expect(active.branching?.prompts.get("b")).toBe(
      '### New information from "a"\n\nnews',
    );
  });

  it("archives a start without a session or a long output", () => {
    const active = activeRun(plan, [
      sender(),
      target({
        output: "x".repeat(4_001),
        session: stub({ turnEndedAt: "t" }),
        condition: stub({ value: true }),
        verdict: stub({ decision: true }),
        trigger: { kind: "event", sources: [], promptLength: 0 },
        history: [stub({ activation: 0 })],
      }),
      settled("r"),
    ]);

    settlePlanBranching(active);

    const history = stepOf(active, "b")?.history ?? [];
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({
      output: `${"x".repeat(4_000)}…`,
      startedAt: null,
      endedAt: "t",
      condition: { value: true },
      verdict: { decision: true },
      trigger: { kind: "event" },
    });
  });

  it("records an empty end for a session that never ended", () => {
    const active = activeRun(plan, [
      sender(),
      target({ session: stub({}) }),
      settled("r"),
    ]);

    settlePlanBranching(active);

    expect(stepOf(active, "b")?.history?.[0]).toMatchObject({
      startedAt: null,
      endedAt: null,
    });
  });
});

describe("settlePlanBranching keeps the history", () => {
  it("keeps the history of a node that never started", () => {
    const withHistory = activeRun(plan, [
      sender(),
      target({ activation: undefined, history: [stub({ activation: 7 })] }),
      settled("r"),
    ]);
    const without = activeRun(plan, [
      sender(),
      target({ activation: undefined }),
      settled("r"),
    ]);

    settlePlanBranching(withHistory);
    settlePlanBranching(without);

    expect(stepOf(withHistory, "b")?.history).toEqual([{ activation: 7 }]);
    expect(stepOf(without, "b")).not.toHaveProperty("history");
  });

  it("makes the nodes behind the target forget the round", () => {
    const wide = {
      nodes: [
        node("a"),
        node("b"),
        node("r"),
        node("w"),
        node("s"),
        node("ghost"),
      ],
      edges: [
        eventEdge("a", "b"),
        flowEdge("b", "r"),
        flowEdge("b", "w"),
        flowEdge("b", "s"),
        flowEdge("b", "ghost"),
        eventEdge("r", "s"),
      ],
    };
    const active = activeRun(wide, [
      sender(),
      target(),
      step("r", { status: "succeeded", activation: 1, output: "r-out" }),
      settled("w"),
      step("s", { status: "succeeded", activation: 1, session: stub({}) }),
    ]);

    settlePlanBranching(active);

    expect(stepOf(active, "r")).toMatchObject({
      status: "waiting",
      output: null,
    });
    expect(stepOf(active, "r")).toHaveProperty("history");
    expect(stepOf(active, "w")).toMatchObject({ status: "waiting" });
    expect(stepOf(active, "s")?.session).toEqual({});
    expect(stepOf(active, "r")?.session).toBeUndefined();
  });
});
