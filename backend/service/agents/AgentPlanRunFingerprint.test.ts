import { describe, expect, it } from "vitest";

import {
  planRunStateKey,
  planRunVisibleState,
} from "./AgentPlanRunFingerprint";

import type { AgentPlanRun } from "@/definition/AgentPlan";

function runOf(overrides: object = {}): AgentPlanRun {
  return {
    status: "running",
    steps: [
      {
        id: "a",
        status: "running",
        isBlocked: false,
        activation: "x",
        history: [{}],
        branch: "b",
      },
      { id: "b", status: "pending", isBlocked: true },
    ],
    ...overrides,
  } as unknown as AgentPlanRun;
}

describe("planRunVisibleState", () => {
  it("describes the steps with defaults for missing values", () => {
    const state = JSON.parse(planRunVisibleState(runOf())) as unknown[];

    expect(state).toEqual([
      "running",
      null,
      null,
      null,
      [
        ["a", "running", false, "x", 1, "b"],
        ["b", "pending", true, null, 0, null],
      ],
      [],
    ]);
  });

  it("describes loops, iterations and counts", () => {
    const loops = [
      {
        id: "l1",
        status: "running",
        completion: "open",
        count: { effective: 3 },
        iterations: [
          {
            number: 1,
            status: "done",
            nodes: [{ id: "n", status: "done", isBlocked: false }],
          },
        ],
      },
      { id: "l2", status: "x", completion: "y", iterations: [] },
    ];
    const state = JSON.parse(
      planRunVisibleState(
        runOf({ loops, endedAt: "end", controlError: "plan_failed" }),
      ),
    ) as unknown[][];

    expect(state[1]).toBe("end");
    expect(state[2]).toBe("plan_failed");
    expect(state[5]).toEqual([
      [
        "l1",
        "running",
        "open",
        3,
        [[1, "done", [["n", "done", false, null, 0, null]]]],
      ],
      ["l2", "x", "y", null, []],
    ]);
  });
});

describe("planRunStateKey", () => {
  it("returns 16 hexadecimal digits that follow the state", () => {
    const key = planRunStateKey(runOf());

    expect(key).toMatch(/^[0-9a-f]{16}$/u);
    expect(planRunStateKey(runOf())).toBe(key);
    expect(planRunStateKey(runOf({ status: "done" }))).not.toBe(key);
  });
});
