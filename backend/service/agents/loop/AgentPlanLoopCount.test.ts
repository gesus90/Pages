import { describe, expect, it } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { resolveLoopCount } from "./AgentPlanLoopCount";
import { frozenLoop, planNode } from "./AgentPlanLoopTestFixture";

import type { AgentPlan } from "@/definition/AgentPlan";
import type { AgentPlanLoop } from "@/definition/AgentPlanLoop";

function planOf(...nodes: ReturnType<typeof planNode>[]): AgentPlan {
  return { nodes, edges: [] } as unknown as AgentPlan;
}

function codeOf(loop: AgentPlanLoop, plan: AgentPlan): string | undefined {
  try {
    resolveLoopCount(loop, plan);
  } catch (error: unknown) {
    return error instanceof AgentError ? error.code : undefined;
  }
  return undefined;
}

const emptyPlan = planOf();

describe("resolveLoopCount", () => {
  it("stores the upper limit of a while loop", () => {
    const loop = frozenLoop({
      mode: "while",
      bindings: { while: { kind: "source", nodeId: "p" } },
    });
    expect(resolveLoopCount(loop, emptyPlan)).toEqual({
      source: "while",
      parameterId: "p",
      effective: 999,
      mode: "max",
    });
    expect(
      resolveLoopCount(frozenLoop({ mode: "while" }), emptyPlan).parameterId,
    ).toBeNull();
  });

  it("resolves a saved value and refuses an invalid one", () => {
    expect(resolveLoopCount(frozenLoop({ runs: 4 }), emptyPlan)).toEqual({
      source: "value",
      parameterId: null,
      effective: 4,
      mode: "max",
    });
    expect(codeOf(frozenLoop({ runs: 0 }), emptyPlan)).toBe(
      "plan_loop_runs_invalid",
    );
  });

  it("resolves the count output of a stack", () => {
    const loop = frozenLoop({
      runsSource: "parameter",
      countMode: "expected",
      bindings: { runs: { kind: "stack", stackId: "s", output: "count" } },
    });
    const plan = planOf(planNode({ id: "s", type: "stack", entries: [1, 2] }));
    expect(resolveLoopCount(loop, plan)).toEqual({
      source: "stack",
      parameterId: "s",
      effective: 2,
      mode: "expected",
    });
  });

  it("refuses a missing stack and too many stack entries", () => {
    const loop = frozenLoop({
      runsSource: "parameter",
      bindings: { runs: { kind: "stack", stackId: "s", output: "count" } },
    });
    expect(codeOf(loop, emptyPlan)).toBe("plan_loop_runs_unavailable");
    expect(
      codeOf(
        loop,
        planOf(
          planNode({
            id: "s",
            type: "stack",
            entries: Array.from({ length: 1000 }, () => 0),
          }),
        ),
      ),
    ).toBe("plan_loop_runs_invalid");
  });

  it("resolves a parameter and refuses a missing or invalid one", () => {
    const loop = frozenLoop({
      runsSource: "parameter",
      bindings: { runs: { kind: "source", nodeId: "p" } },
    });
    const parameter = (value: unknown): AgentPlan =>
      planOf(planNode({ id: "p", type: "parameter", value }));
    expect(
      resolveLoopCount(loop, parameter({ type: "number", number: 5 })),
    ).toEqual({
      source: "parameter",
      parameterId: "p",
      effective: 5,
      mode: "max",
    });
    expect(codeOf(loop, emptyPlan)).toBe("plan_loop_runs_unavailable");
    expect(codeOf(frozenLoop({ runsSource: "parameter" }), emptyPlan)).toBe(
      "plan_loop_runs_unavailable",
    );
    expect(codeOf(loop, parameter({ type: "text", text: "x" }))).toBe(
      "plan_loop_runs_invalid",
    );
  });
});
