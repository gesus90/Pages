import { describe, expect, it } from "vitest";

import { findStepName } from "./PicaMobileRunNames";

import type { StoredEventStep } from "@/backend/database/repositories/mobile/PicaMobileNotificationEventRepository";
import type { AgentPlanRun } from "@/definition/AgentPlan";

function step(overrides: Partial<StoredEventStep>): StoredEventStep {
  return {
    instanceId: "i",
    stepId: "s1",
    loopId: null,
    number: 1,
    attempt: 1,
    iteration: null,
    ...overrides,
  };
}

const run = {
  steps: [{ id: "s1", name: "Plain" }],
  loops: [
    {
      id: "l1",
      iterations: [{ number: 2, nodes: [{ id: "n1", name: "Looped" }] }],
    },
  ],
} as unknown as AgentPlanRun;

describe("findStepName", () => {
  it("finds a plain step by its id", () => {
    expect(findStepName(run, step({ stepId: "s1" }))).toBe("Plain");
    expect(findStepName(run, step({ stepId: "missing" }))).toBeNull();
  });

  it("finds a loop member by loop, iteration and node", () => {
    expect(
      findStepName(run, step({ stepId: "n1", loopId: "l1", iteration: 2 })),
    ).toBe("Looped");
  });

  it("returns null when the loop, iteration or node is gone", () => {
    expect(
      findStepName(run, step({ stepId: "n1", loopId: "x", iteration: 2 })),
    ).toBeNull();
    expect(
      findStepName(run, step({ stepId: "n1", loopId: "l1", iteration: 9 })),
    ).toBeNull();
    expect(
      findStepName(run, step({ stepId: "zz", loopId: "l1", iteration: 2 })),
    ).toBeNull();
  });

  it("returns null for a loop step when the run shows no loops", () => {
    const withoutLoops = { steps: [] } as unknown as AgentPlanRun;

    expect(
      findStepName(withoutLoops, step({ loopId: "l1", iteration: 1 })),
    ).toBeNull();
  });
});
