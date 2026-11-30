import { describe, expect, it } from "vitest";

import { markDetachedCloseoutBlocks } from "./AgentPlanDetachedBlocks";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanScriptRun } from "@/definition/AgentPlanScript";

const scriptRecord: AgentPlanScriptRun = {
  attemptId: "attempt",
  instanceId: "instance",
  interpreterProfileId: "profile",
  directory: "scratch",
  userId: "user",
  uid: 1,
  gid: 1,
  processId: null,
  startedAt: "2026-01-01T00:00:00Z",
  endedAt: null,
  exitCode: null,
  signal: null,
  failure: null,
  closeout: "confirmed",
  stdout: null,
  stderr: "",
};

function step(
  id: string,
  overrides: Partial<AgentPlanStepResult> = {},
): AgentPlanStepResult {
  return {
    id,
    name: id,
    status: "waiting",
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
    ...overrides,
  };
}

function run(
  steps: readonly AgentPlanStepResult[],
  overrides: Partial<AgentPlanRun> = {},
): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    planRevision: 1,
    planName: "Fixture",
    userId: "user",
    startedAt: "2026-01-01T00:00:00Z",
    status: "running",
    stopRequested: false,
    steps,
    ...overrides,
  };
}

const edge = { from: "a", to: "b", fromPort: "out", toPort: "in" };
const closeout = step("a", { status: "failed", role: "closeout" });
const snapshot = { plan: { edges: [edge] } };

describe("markDetachedCloseoutBlocks", () => {
  it("returns runs that are not open, stopped, errored or running", () => {
    const base = run([closeout, step("b")]);
    const candidates: readonly AgentPlanRun[] = [
      { ...base, status: "failed" as const },
      { ...base, stopRequested: true },
      { ...base, controlError: "plan_step_failed" },
      run([closeout, step("b", { status: "running" })]),
      run([
        step("a", {
          status: "failed",
          role: "closeout",
          script: { ...scriptRecord, closeout: "failed" },
        }),
        step("b"),
      ]),
    ];
    for (const candidate of candidates)
      expect(markDetachedCloseoutBlocks(candidate, snapshot)).toBe(candidate);
  });

  it("returns runs without failed steps or with a failed non-closeout step", () => {
    const none = run([step("b")]);
    const other = run([step("a", { status: "failed" }), step("b")]);
    expect(markDetachedCloseoutBlocks(none, snapshot)).toBe(none);
    expect(markDetachedCloseoutBlocks(other, snapshot)).toBe(other);
  });

  it("returns the run for malformed snapshots", () => {
    const base = run([closeout, step("b")], { status: "pausing" });
    const snapshots: readonly unknown[] = [
      null,
      "text",
      {},
      { plan: null },
      { plan: {} },
      { plan: { edges: "x" } },
      { plan: { edges: [null] } },
      { plan: { edges: [{ from: "a" }] } },
      { plan: { edges: [{ ...edge, from: 1 }] } },
      { plan: { edges: [{ ...edge, to: 1 }] } },
      { plan: { edges: [{ ...edge, fromPort: 1 }] } },
      { plan: { edges: [{ ...edge, toPort: 1 }] } },
    ];
    for (const value of snapshots)
      expect(markDetachedCloseoutBlocks(base, value)).toBe(base);
  });

  it("blocks waiting descendants of the failed closeout", () => {
    const base = run([
      closeout,
      step("b", { status: "paused" }),
      step("c"),
      step("d", { isBlocked: true }),
      step("e", { status: "succeeded" }),
    ]);
    const result = markDetachedCloseoutBlocks(base, snapshot);
    expect(result.steps[1]).toMatchObject({
      isBlocked: true,
      error: "plan_dependency_failed",
      blockedByStepId: "a",
    });
    expect(result.steps[2]).toBe(base.steps[2]);
    expect(result.steps[3]).toBe(base.steps[3]);
    expect(result.steps[4]).toBe(base.steps[4]);
  });

  it("names the failed inner step when one is recorded", () => {
    const base = run([
      step("a", { status: "failed", role: "closeout", failedStepId: "inner" }),
      step("b"),
    ]);
    expect(markDetachedCloseoutBlocks(base, snapshot).steps[1]).toMatchObject({
      blockedByStepId: "inner",
    });
  });

  it("returns the run when no waiting step is reachable", () => {
    const base = run([closeout, step("z")]);
    expect(markDetachedCloseoutBlocks(base, snapshot)).toBe(base);
  });
});
