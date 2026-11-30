import { beforeEach, expect, it, vi } from "vitest";

import { withGroupResults } from "./AgentPlanGroupResults";
import { readPlanSnapshot } from "./AgentPlanSnapshot";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";

const progressOf = vi.hoisted(() => vi.fn());

vi.mock("@/definition/AgentPlanGroupProgress", () => ({
  planGroupProgress: progressOf,
}));

function result(
  id: string,
  status: AgentPlanStepResult["status"],
  extra: Partial<AgentPlanStepResult> = {},
): AgentPlanStepResult {
  return {
    id,
    name: `name-${id}`,
    status,
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
    ...extra,
  };
}

function runOf(steps: readonly AgentPlanStepResult[]): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    planName: "Plan",
    planRevision: 1,
    userId: "user",
    startedAt: "2026-01-01T00:00:00Z",
    status: "running",
    stopRequested: false,
    steps,
  };
}

const group = (id: string, members: readonly string[]): object => ({
  id,
  name: `group-${id}`,
  type: "group",
  steps: members.map((member) => ({ id: member, type: "agent" })),
  nodes: [],
});

function snapshotOf(options: {
  readonly groups?: readonly object[];
  readonly steps?: readonly object[];
}): ReturnType<typeof readPlanSnapshot> {
  return readPlanSnapshot({
    plan: { id: "plan", nodes: [], edges: [] },
    groups: options.groups,
    steps: options.steps ?? [],
  });
}

beforeEach(() => {
  progressOf.mockReset();
});

it("returns the run unchanged when the snapshot has no groups", () => {
  const run = runOf([result("a", "succeeded")]);
  expect(withGroupResults(run, snapshotOf({})).steps).toEqual(run.steps);
});

it("derives a failed group from its failed member and replaces a stale entry", () => {
  progressOf.mockReturnValue({ state: "failed", error: "boom" });
  const run = runOf([
    result("a", "failed"),
    result("b", "cancelled", { cancellation: "confirmed" }),
    result("g", "waiting"),
    result("other", "succeeded"),
  ]);
  const derived = withGroupResults(
    run,
    snapshotOf({ groups: [group("g", ["a", "b"])] }),
  );
  expect(derived.steps.map((step) => step.id)).toEqual([
    "a",
    "b",
    "other",
    "g",
  ]);
  expect(derived.steps.at(-1)).toEqual({
    id: "g",
    name: "group-g",
    status: "failed",
    isBlocked: false,
    cancellation: "confirmed",
    failedStepId: "a",
    output: "name-a",
    error: "boom",
  });
});

it("maps blocked and unavailable states to waiting and flags them blocked", () => {
  const snapshot = snapshotOf({
    groups: [group("g1", ["a"]), group("g2", ["b"]), group("g3", ["c"])],
  });
  progressOf
    .mockReturnValueOnce({ state: "blocked", error: null })
    .mockReturnValueOnce({ state: "unavailable", error: null })
    .mockReturnValueOnce({ state: "completed", error: null });
  const derived = withGroupResults(runOf([]), snapshot);
  expect(
    derived.steps.map((step) => [step.status, step.isBlocked, step.output]),
  ).toEqual([
    ["waiting", true, null],
    ["waiting", true, null],
    ["succeeded", false, null],
  ]);
});

it("keeps groups inside loops out of the outer graph", () => {
  const snapshot = snapshotOf({
    groups: [group("g", ["a"])],
    steps: [{ step: { id: "a" }, loopId: "loop" }, { step: { id: "b" } }],
  });
  const derived = withGroupResults(runOf([result("a", "waiting")]), snapshot);
  expect(derived.steps.map((step) => step.id)).toEqual(["a"]);
  expect(progressOf).not.toHaveBeenCalled();
});
