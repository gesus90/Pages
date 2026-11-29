import { describe, expect, it, vi } from "vitest";

import { SerialQueue } from "@/backend/concurrency/SerialQueue";

import {
  planStackResult,
  planStackRunOf,
  triggerOuterPlanStack,
  triggeredPlanStackView,
} from "./AgentPlanStackTrigger";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanStack } from "@/definition/AgentPlanStack";
import type { ActivePlanRun } from "../AgentPlanRunState";

const STACK: AgentPlanStack = {
  id: "stack",
  type: "stack",
  name: "Stack",
  x: 0,
  y: 0,
  entries: [{ id: "a", type: "task", taskId: "t1" }],
};

function run(extra: Partial<AgentPlanRun> = {}): AgentPlanRun {
  return { status: "running", ...extra } as unknown as AgentPlanRun;
}

function active(view: AgentPlanRun): ActivePlanRun {
  return {
    view,
    controllers: new Map(),
    hasPersistenceFailure: false,
  } as unknown as never;
}

describe("planStackRunOf", () => {
  it("finds a recorded stack or nothing", () => {
    const record = { id: "stack" } as unknown as never;

    expect(planStackRunOf({ stacks: [record] }, "stack")).toBe(record);
    expect(planStackRunOf({}, "stack")).toBeUndefined();
  });
});

describe("triggeredPlanStackView", () => {
  it("hands over the next entry and replaces the stack record", () => {
    const first = triggeredPlanStackView(run(), STACK, {
      loopId: null,
      iteration: null,
    });
    const second = triggeredPlanStackView(first.view, STACK, {
      loopId: null,
      iteration: null,
    });

    expect(first.handover).toStrictEqual({
      entryId: "a",
      position: 1,
      total: 1,
    });
    expect(second.handover.entryId).toBeNull();
    expect(second.view.stacks).toHaveLength(1);
  });
});

describe("planStackResult", () => {
  it("succeeds with the handover", () => {
    const handover = { entryId: null, position: 0, total: 0 };

    expect(planStackResult(handover)).toStrictEqual({
      status: "succeeded",
      output: null,
      error: null,
      stack: handover,
    });
  });
});

describe("triggerOuterPlanStack", () => {
  it("cancels a stopped run and pauses a non-running one", async () => {
    const dependencies = {
      writes: new SerialQueue(),
      runs: { update: vi.fn() },
      authorize: vi.fn(),
    };

    await expect(
      triggerOuterPlanStack(
        active(run({ stopRequested: true })),
        STACK,
        dependencies,
      ),
    ).resolves.toStrictEqual({
      status: "cancelled",
      cancellation: "not_started",
    });
    await expect(
      triggerOuterPlanStack(
        active(run({ status: "paused" })),
        STACK,
        dependencies,
      ),
    ).resolves.toStrictEqual({ status: "paused" });
    expect(dependencies.authorize).not.toHaveBeenCalled();
  });

  it("stores the handover of a running run", async () => {
    const update = vi.fn().mockResolvedValue(undefined);
    const live = active(run());

    const result = await triggerOuterPlanStack(live, STACK, {
      writes: new SerialQueue(),
      runs: { update },
      authorize: vi.fn().mockResolvedValue(undefined),
    });

    expect(result.stack?.entryId).toBe("a");
    expect(update).toHaveBeenCalledWith(live.view);
    expect(live.view.stacks).toHaveLength(1);
  });

  it("rolls back, aborts running work and rethrows when storing fails", async () => {
    const before = run();
    const live = active(before);
    const abort = vi.fn();
    live.controllers.set("x", { abort } as unknown as never);
    const failure = new Error("store");

    await expect(
      triggerOuterPlanStack(live, STACK, {
        writes: new SerialQueue(),
        runs: { update: vi.fn().mockRejectedValue(failure) },
        authorize: vi.fn().mockResolvedValue(undefined),
      }),
    ).rejects.toBe(failure);

    expect(live.view).toBe(before);
    expect(live.hasPersistenceFailure).toBe(true);
    expect(abort).toHaveBeenCalledOnce();
  });
});
