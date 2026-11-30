import { describe, expect, it } from "vitest";

import {
  detectPlanRunTransitions,
  failureReason,
} from "./AgentPlanRunTransitions";

import type { AgentPlanRun } from "@/definition/AgentPlan";

function cast<Target>(value: unknown): Target {
  return value as Target;
}

function runOf(overrides: Record<string, unknown> = {}): AgentPlanRun {
  return cast<never>({ status: "running", steps: [], ...overrides });
}

function step(id: string, status: string, extra: object = {}): object {
  return { id, status, ...extra };
}

describe("failureReason", () => {
  it("names an open closeout by its state", () => {
    expect(failureReason(runOf({ status: "work_done_closeout_open" }))).toBe(
      "work_done_closeout_open",
    );
  });

  it("uses the code of the first failed step", () => {
    const run = runOf({
      steps: [step("a", "failed", { error: "step_failed" })],
      controlError: "other",
    });
    expect(failureReason(run)).toBe("step_failed");
  });

  it("falls back to the control error", () => {
    expect(failureReason(runOf({ controlError: "control_code" }))).toBe(
      "control_code",
    );
    expect(
      failureReason(
        runOf({ steps: [step("a", "failed")], controlError: "control_code" }),
      ),
    ).toBe("control_code");
  });

  it("hides free text and missing causes", () => {
    expect(failureReason(runOf({ controlError: "/path/to file" }))).toBeNull();
    expect(failureReason(runOf())).toBeNull();
  });
});

describe("detectPlanRunTransitions", () => {
  it("reports started top-level steps with their attempt", () => {
    const previous = runOf({
      steps: [step("a", "waiting"), step("b", "waiting"), step("c", "running")],
    });
    const next = runOf({
      steps: [
        step("a", "running"),
        step("b", "running", {
          session: { retry: { attempts: [{}, {}] } },
        }),
        step("c", "running"),
        step("d", "running"),
      ],
    });
    expect(detectPlanRunTransitions(previous, next)).toEqual([
      {
        kind: "steps_started",
        steps: [
          { stepId: "a", loopId: null, iteration: null, attempt: 1 },
          { stepId: "b", loopId: null, iteration: null, attempt: 3 },
        ],
      },
    ]);
  });

  it("reports started loop members of a known or new loop", () => {
    const iteration = (nodes: object[]): object => ({ number: 2, nodes });
    const previous = runOf({
      loops: [
        {
          id: "known",
          iterations: [iteration([step("m", "waiting"), step("n", "running")])],
        },
      ],
    });
    const next = runOf({
      loops: [
        {
          id: "known",
          iterations: [
            iteration([step("m", "running"), step("n", "running")]),
            { number: 3, nodes: [step("m", "running")] },
          ],
        },
        { id: "fresh", iterations: [iteration([step("x", "running")])] },
        { id: "idle", iterations: [iteration([step("y", "waiting")])] },
      ],
    });
    const [transition] = detectPlanRunTransitions(previous, next);
    expect(transition).toEqual({
      kind: "steps_started",
      steps: [
        { stepId: "m", loopId: "known", iteration: 2, attempt: 1 },
        { stepId: "m", loopId: "known", iteration: 3, attempt: 1 },
        { stepId: "x", loopId: "fresh", iteration: 2, attempt: 1 },
      ],
    });
  });

  it("reports a pause once", () => {
    expect(
      detectPlanRunTransitions(runOf(), runOf({ status: "paused" })),
    ).toEqual([{ kind: "run_paused" }]);
    expect(
      detectPlanRunTransitions(
        runOf({ status: "paused" }),
        runOf({ status: "paused" }),
      ),
    ).toEqual([]);
  });

  it("reports the ending of a run with its reason", () => {
    const failed = runOf({ status: "failed", controlError: "boom_code" });
    expect(detectPlanRunTransitions(runOf(), failed)).toEqual([
      { kind: "run_ended", ending: "failed", reason: "boom_code" },
    ]);
    expect(
      detectPlanRunTransitions(runOf(), runOf({ status: "succeeded" })),
    ).toEqual([{ kind: "run_ended", ending: "succeeded", reason: null }]);
  });

  it("reports nothing for an unchanged run", () => {
    expect(detectPlanRunTransitions(runOf(), runOf())).toEqual([]);
  });
});
