import { describe, expect, it } from "vitest";

import type { AgentPlanJumpRun } from "@/definition/AgentPlanJump";

import {
  endValues,
  jumpFailure,
  jumpOutcome,
  jumpOutputs,
  jumpRunView,
} from "./AgentPlanInvocationOutcome";

const text = (
  value: string,
): { readonly type: "text"; readonly text: string } => ({
  type: "text",
  text: value,
});

function record(overrides: object = {}): never {
  return stub<never>({
    id: "i1",
    targetPlanId: "tp",
    entryNodeId: "e",
    wait: "result",
    state: "running",
    targetRunId: "tr",
    targetStatus: null,
    start: "done",
    deadlineAt: "d",
    handover: "h",
    failureReason: null,
    outcome: null,
    ...overrides,
  });
}

const node = stub<never>({ id: "j", target: { planName: "Target" } });
const plan = (port?: string): never =>
  stub<never>({
    edges: port
      ? [{ from: "j", fromPort: port }]
      : [{ from: "x", fromPort: "y" }],
  });

describe("jumpRunView", () => {
  it("shows where the call stands", () => {
    expect(jumpRunView(record({ state: "signalled" }), node)).toMatchObject({
      invocationId: "i1",
      targetPlanName: "Target",
      targetStatus: "running",
      hasSignal: true,
      reason: null,
    });
  });

  it("derives the target status of a call without a run", () => {
    const view = (overrides: object): AgentPlanJumpRun =>
      jumpRunView(record(overrides), stub<never>({ id: "j" }));

    expect(view({ targetStatus: "failed" }).targetStatus).toBe("failed");
    expect(view({ start: "pending" }).targetStatus).toBe("queued");
    expect(view({ targetRunId: null }).targetStatus).toBe("none");
    expect(view({}).targetPlanName).toBe("");
  });
});

describe("jumpOutputs", () => {
  it("adds run id and reason to the values of the outcome", () => {
    expect(
      jumpOutputs(
        record({ outcome: { values: { v: text("x") } }, failureReason: "why" }),
      ),
    ).toEqual({
      v: text("x"),
      "run-id-out": text("tr"),
      "reason-out": text("why"),
    });
  });

  it("falls back to the call id and an empty reason", () => {
    expect(jumpOutputs(record({ targetRunId: null }))).toEqual({
      "run-id-out": text("i1"),
      "reason-out": text(""),
    });
  });
});

describe("jumpOutcome", () => {
  it("succeeds on the normal exit", () => {
    expect(jumpOutcome(record({ state: "done" }), node, plan())).toMatchObject({
      status: "succeeded",
      output: null,
      error: null,
      branch: undefined,
    });
  });

  it("routes a failure through a connected output", () => {
    expect(
      jumpOutcome(record({ state: "failed" }), node, plan("error-out")),
    ).toMatchObject({ status: "succeeded", branch: "error" });
    expect(
      jumpOutcome(record({ state: "timed_out" }), node, plan("timeout-out")),
    ).toMatchObject({ status: "succeeded", branch: "timeout" });
  });

  it("fails the node without a connected output", () => {
    expect(
      jumpOutcome(
        record({ state: "failed", failureReason: "boom" }),
        node,
        plan(),
      ),
    ).toMatchObject({ status: "failed", error: "boom" });
    expect(
      jumpOutcome(record({ state: "failed" }), node, plan()),
    ).toMatchObject({
      error: "plan_jump_target_failed",
    });
    expect(
      jumpOutcome(record({ state: "timed_out" }), node, plan()),
    ).toMatchObject({
      status: "failed",
      error: "plan_jump_timeout",
    });
  });

  it("cancels with a cancelled call", () => {
    expect(
      jumpOutcome(record({ state: "cancelled" }), node, plan()),
    ).toMatchObject({
      status: "cancelled",
      cancellation: "requested",
    });
  });
});

describe("endValues", () => {
  it("reads the returned values of the reached end", () => {
    const returned = { a: text("x") };

    expect(
      endValues(
        stub<never>({
          steps: [
            { status: "failed", returned: { b: text("no") } },
            { status: "succeeded" },
            { status: "succeeded", returned },
          ],
        }),
      ),
    ).toBe(returned);
    expect(endValues(stub<never>({ steps: [] }))).toEqual({});
  });
});

describe("jumpFailure", () => {
  it("fails or routes with the code", () => {
    const failed = jumpFailure(plan(), node, "plan_x");
    expect(failed).toMatchObject({ status: "failed", error: "plan_x" });
    expect(failed.jumpOutputs).toEqual({
      "run-id-out": text(""),
      "reason-out": text("plan_x"),
    });
    expect(jumpFailure(plan("error-out"), node, "plan_x")).toMatchObject({
      status: "succeeded",
      branch: "error",
    });
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
