import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanLoopIterationRunner } from "./AgentPlanLoopIterationRunner";
import {
  agent,
  createHost,
  decision,
  flow,
  iterationOf,
  makeLoop,
  result,
  snapshotOf,
  startedRecord,
  stepEntry,
} from "./AgentPlanLoopRunnerTestFixture";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanLoop } from "@/definition/AgentPlanLoop";
import type { AgentPlanDecisionModel } from "../branching/AgentPlanDecisionModel";
import type { AgentPlanStepRunner } from "../AgentPlanStepRunner";
import type { HostDouble } from "./AgentPlanLoopRunnerTestFixture";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("../AgentPlanImmediatePause", () => ({
  usesImmediateCodexPause: vi.fn(() => false),
  waitForCodexResume: vi.fn(() => Promise.resolve()),
}));

const steps = { run: vi.fn<AgentPlanStepRunner["run"]>() };

const loop = makeLoop({
  steps: [agent("a"), agent("b"), agent("c")],
  edges: [flow("a", "b"), flow("b", "c")],
});

function setup(nodes: readonly AgentPlanStepResult[]): HostDouble {
  const double = createHost(loop);
  double.control.snapshot = snapshotOf(loop, { steps: [] });
  double.control.record = startedRecord(loop, {
    iterations: [iterationOf(1, nodes)],
  });
  return double;
}

function runLoop(
  double: HostDouble,
): ReturnType<AgentPlanLoopIterationRunner["run"]> {
  return new AgentPlanLoopIterationRunner(steps).run({
    loop,
    number: 1,
    host: double.host,
  });
}

function nodeOf(double: HostDouble, id: string): AgentPlanStepResult {
  const node = double.control.record?.iterations[0]?.nodes.find(
    (entry) => entry.id === id,
  );
  if (!node) throw new Error(`no node ${id}`);
  return node;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AgentPlanLoopIterationRunner settling a failed iteration", () => {
  it("blocks what waits behind a failed member and names it", async () => {
    const double = setup([
      result("a", { status: "failed", error: "plan_step_failed" }),
      result("b"),
      result("c"),
    ]);

    const outcome = await runLoop(double);

    expect(outcome).toBe("failed");
    expect(nodeOf(double, "b")).toMatchObject({
      status: "waiting",
      isBlocked: true,
      error: "plan_dependency_failed",
      blockedByStepId: "a",
    });
    expect(nodeOf(double, "c").blockedByStepId).toBe("a");
    expect(nodeOf(double, "a").status).toBe("failed");
  });

  it("names the inner step a failed member reports", async () => {
    const double = setup([
      result("a", { status: "failed", failedStepId: "inner" }),
      result("b", { status: "paused" }),
      result("c", { status: "succeeded" }),
    ]);

    await runLoop(double);

    expect(nodeOf(double, "b").blockedByStepId).toBe("inner");
    expect(nodeOf(double, "c").status).toBe("succeeded");
  });

  it("leaves a waiting node without a failed predecessor unnamed", async () => {
    const double = setup([
      result("a", { status: "succeeded" }),
      result("b", { status: "failed" }),
      result("c", { status: "waiting" }),
    ]);
    double.control.record = startedRecord(loop, {
      iterations: [
        iterationOf(1, [
          result("a", { status: "waiting" }),
          result("b", { status: "failed" }),
          result("c", { status: "waiting" }),
        ]),
      ],
    });

    await runLoop(double);

    expect(nodeOf(double, "a")).toMatchObject({
      isBlocked: true,
      blockedByStepId: undefined,
    });
    expect(nodeOf(double, "c").blockedByStepId).toBe("b");
  });

  it("fails an iteration that stands still without a pause", async () => {
    const double = setup([
      result("a", { status: "succeeded" }),
      result("b"),
      result("c"),
    ]);
    double.control.canDispatch = false;

    const outcome = await runLoop(double);

    expect(outcome).toBe("failed");
    expect(nodeOf(double, "b").error).toBe("plan_dependency_failed");
  });

  it("pauses an iteration that stands still during a pause", async () => {
    const double = setup([result("a"), result("b"), result("c")]);
    double.control.canDispatch = false;
    double.control.isPausing = true;
    const before = double.control.record;

    const outcome = await runLoop(double);

    expect(outcome).toBe("paused");
    expect(double.control.record).toBe(before);
    expect(double.update).not.toHaveBeenCalled();
  });
});

describe("AgentPlanLoopIterationRunner settling a cancelled iteration", () => {
  it("cancels what never started and keeps what finished", async () => {
    const double = setup([
      result("a", { status: "succeeded" }),
      result("b", { status: "cancelled" }),
      result("c", { status: "paused", isBlocked: true }),
    ]);

    const outcome = await runLoop(double);

    expect(outcome).toBe("cancelled");
    expect(nodeOf(double, "a").status).toBe("succeeded");
    expect(nodeOf(double, "c")).toMatchObject({
      status: "cancelled",
      cancellation: "not_started",
      isBlocked: false,
    });
  });
});

describe("AgentPlanLoopIterationRunner vanishing records", () => {
  it.each(Array.from({ length: 14 }, (_, index) => index + 1))(
    "survives a record that vanishes at read %i",
    async (vanishAt) => {
      const double = setup([
        result("a", { status: "succeeded" }),
        result("b"),
        result("c"),
      ]);
      let reads = 0;
      const host = {
        ...double.host,
        current: (loopId: string) => {
          reads += 1;
          return reads === vanishAt ? undefined : double.host.current(loopId);
        },
      };
      steps.run.mockResolvedValue({ status: "succeeded", output: "ok" });
      double.control.snapshot = snapshotOf(loop, {
        steps: [stepEntry("b"), stepEntry("c")],
      });

      const outcome = await new AgentPlanLoopIterationRunner(steps).run({
        loop,
        number: 1,
        host,
      });

      expect(["succeeded", "failed", "cancelled"]).toContain(outcome);
    },
  );

  it("hands a model decision the results of a vanished iteration", async () => {
    const decided: AgentPlanLoop = makeLoop({
      decisions: [decision("d", { mode: "model" })],
    });
    const double = createHost(decided);
    double.control.record = startedRecord(decided, {
      iterations: [iterationOf(1, [result("d")])],
    });
    let reads = 0;
    const host = {
      ...double.host,
      current: (loopId: string) => {
        reads += 1;
        return reads > 5 ? undefined : double.host.current(loopId);
      },
    };
    const decisions = {
      run: vi.fn<AgentPlanDecisionModel["run"]>(() =>
        Promise.resolve({ status: "succeeded" }),
      ),
    };

    await new AgentPlanLoopIterationRunner(steps, undefined, decisions).run({
      loop: decided,
      number: 1,
      host,
    });

    expect(decisions.run.mock.calls[0]?.[0].results.size).toBe(0);
  });
});
