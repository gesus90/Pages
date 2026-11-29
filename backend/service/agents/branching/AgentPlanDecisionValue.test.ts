import { describe, expect, it } from "vitest";

import {
  decidePlanBoolean,
  invalidDecisionInput,
} from "./AgentPlanDecisionValue";

import { stub } from "./PlanBranchingTestFixture";

import type { PlanDecisionScope } from "./AgentPlanDecisionValue";
import type {
  AgentPlanDecision,
  AgentPlanEdge,
  AgentPlanStepResult,
} from "@/definition/AgentPlan";

function decision(extra: Partial<AgentPlanDecision> = {}): AgentPlanDecision {
  return stub<AgentPlanDecision>({ id: "d", type: "decision", ...extra });
}

function conditionEdge(from: string): AgentPlanEdge {
  return {
    from,
    to: "d",
    fromPort: "passed-out",
    toPort: "condition-in",
  };
}

function scope(
  results: Record<string, Partial<AgentPlanStepResult>>,
  edges: AgentPlanEdge[],
  nodes: unknown[] = [],
): PlanDecisionScope {
  return {
    plan: stub<PlanDecisionScope["plan"]>({ nodes }),
    edges,
    results: new Map(
      Object.entries(results).map(([id, value]) => [
        id,
        stub<AgentPlanStepResult>(value),
      ]),
    ),
  };
}

function parameter(
  text: string,
  format = "boolean",
  type = "text",
): Record<string, unknown> {
  return {
    id: "p",
    type: "parameter",
    format,
    value: { type, text },
  };
}

describe("invalidDecisionInput", () => {
  it("fails without any branch", () => {
    expect(invalidDecisionInput()).toMatchObject({
      status: "failed",
      error: "plan_decision_input_invalid",
      output: null,
    });
  });
});

describe("decidePlanBoolean", () => {
  it("refuses a model decision", () => {
    const result = decidePlanBoolean(
      decision({ mode: "model" }),
      scope({}, []),
    );
    expect(result.error).toBe("plan_decision_input_invalid");
  });

  it("reads the boolean of the agent behind the condition edge", () => {
    const result = decidePlanBoolean(
      decision(),
      scope({ a: { status: "succeeded", passed: true, activation: 3 } }, [
        conditionEdge("a"),
      ]),
    );

    expect(result).toMatchObject({
      status: "succeeded",
      branch: "true",
      condition: { sourceStepId: "a", sourceActivation: 3, value: true },
    });
  });

  it("defaults the activation of the agent to 1 and reads false", () => {
    const result = decidePlanBoolean(
      decision(),
      scope({ a: { status: "succeeded", passed: false } }, [
        conditionEdge("a"),
      ]),
    );

    expect(result).toMatchObject({
      branch: "false",
      condition: { sourceActivation: 1, value: false },
    });
  });

  it("fails without or with several condition edges", () => {
    const none = scope({}, []);
    const many = scope({}, [conditionEdge("a"), conditionEdge("b")]);

    expect(decidePlanBoolean(decision(), none).status).toBe("failed");
    expect(decidePlanBoolean(decision(), many).status).toBe("failed");
  });

  it("fails for a condition edge that names no source", () => {
    const malformed = stub<AgentPlanEdge>({
      ...conditionEdge("a"),
      from: undefined,
    });

    expect(decidePlanBoolean(decision(), scope({}, [malformed])).status).toBe(
      "failed",
    );
  });

  it("fails when the agent has no boolean result yet", () => {
    const edges = [conditionEdge("a")];

    expect(decidePlanBoolean(decision(), scope({}, edges)).status).toBe(
      "failed",
    );
    expect(
      decidePlanBoolean(
        decision(),
        scope({ a: { status: "failed", passed: true } }, edges),
      ).status,
    ).toBe("failed");
    expect(
      decidePlanBoolean(
        decision(),
        scope({ a: { status: "succeeded" } }, edges),
      ).status,
    ).toBe("failed");
  });

  it("reads a boolean parameter bound to the decision", () => {
    const bound = decision({ input: { kind: "source", nodeId: "p" } });
    const result = decidePlanBoolean(
      bound,
      scope({}, [], [parameter("false")]),
    );

    expect(result).toMatchObject({
      branch: "false",
      condition: {
        sourceStepId: "p",
        sourceActivation: 1,
        value: false,
        sourceKind: "parameter",
      },
    });
  });

  it("fails for an unusable parameter or another binding kind", () => {
    const bound = decision({ input: { kind: "source", nodeId: "p" } });

    expect(
      decidePlanBoolean(bound, scope({}, [], [parameter("maybe")])).status,
    ).toBe("failed");
    expect(decidePlanBoolean(bound, scope({}, [], [])).status).toBe("failed");
    expect(
      decidePlanBoolean(
        decision({ input: { kind: "result", stepId: "a" } }),
        scope({}, []),
      ).status,
    ).toBe("failed");
  });
});
