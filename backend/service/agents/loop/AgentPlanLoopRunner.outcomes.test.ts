import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanLoopRunner } from "./AgentPlanLoopRunner";
import {
  agent,
  createHost,
  iterationOf,
  makeLoop,
  result,
  scriptIterations,
  startedRecord,
  stepEntry,
  stub,
} from "./AgentPlanLoopRunnerTestFixture";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanLoop } from "@/definition/AgentPlanLoop";
import type { AgentPlanLoopRun } from "@/definition/AgentPlanLoopRun";
import type { AgentPlanStepRunner } from "../AgentPlanStepRunner";
import type { LoopIterationOutcome } from "./AgentPlanLoopIterationRunner";
import type {
  HostDouble,
  IterationCall,
  ScriptedIteration,
} from "./AgentPlanLoopRunnerTestFixture";

const iterationRun = vi.hoisted(() => vi.fn());

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentPlanLoopIterationRunner", () => ({
  AgentPlanLoopIterationRunner: class {
    public run = iterationRun;
  },
}));

const iterations =
  vi.mocked<(target: IterationCall) => Promise<LoopIterationOutcome>>(
    iterationRun,
  );

const stepRunner = {
  run: vi.fn<AgentPlanStepRunner["run"]>(),
  closeGroups: vi.fn<AgentPlanStepRunner["closeGroups"]>(),
};

const loop = makeLoop({ steps: [agent("a")] });

function record(double: HostDouble): AgentPlanLoopRun {
  if (!double.control.record) throw new Error("no record");
  return double.control.record;
}

function drive(
  script: readonly ScriptedIteration[],
  target: AgentPlanLoop = loop,
): { double: HostDouble; run: () => Promise<Partial<AgentPlanStepResult>> } {
  const double = createHost(target);
  scriptIterations(iterations, double, script);
  return {
    double,
    run: () => new AgentPlanLoopRunner(stepRunner).run(target, double.host),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  stepRunner.closeGroups.mockResolvedValue(undefined);
});

describe("AgentPlanLoopRunner iteration outcomes", () => {
  it("pauses the loop and keeps the iteration for the resume", async () => {
    const { double, run } = drive([
      {
        outcome: "paused",
        nodes: [result("a", { status: "paused" })],
      },
    ]);

    expect(await run()).toEqual({ status: "paused" });

    expect(record(double).status).toBe("paused");
    expect(record(double).iterations[0]?.status).toBe("paused");
    expect(stepRunner.closeGroups).not.toHaveBeenCalled();
  });

  it.each([
    { stopRequested: true, cancellation: "confirmed" },
    { stopRequested: false, cancellation: "not_started" },
  ])(
    "cancels the loop with $cancellation cancellation",
    async ({ stopRequested, cancellation }) => {
      const { double, run } = drive([
        {
          outcome: "cancelled",
          nodes: [result("a", { status: "cancelled" })],
        },
      ]);
      double.control.run = stub<AgentPlanRun>({ id: "run", stopRequested });

      expect(await run()).toEqual({ status: "cancelled", cancellation });

      expect(record(double)).toMatchObject({ status: "cancelled" });
      expect(record(double).iterations[0]).toMatchObject({
        status: "cancelled",
        error: null,
      });
    },
  );

  it("fails with the first failed member of the iteration", async () => {
    const { double, run } = drive([
      {
        outcome: "failed",
        nodes: [result("a", { status: "failed", error: "member_failed" })],
      },
    ]);

    expect(await run()).toEqual({
      status: "failed",
      error: "member_failed",
      failedStepId: "a",
    });

    expect(record(double).iterations[0]).toMatchObject({
      status: "failed",
      error: "member_failed",
    });
    expect(record(double).error).toBe("member_failed");
  });

  it("names a lost group session as a lost loop session", async () => {
    const { run } = drive([
      {
        outcome: "failed",
        nodes: [
          result("a", { status: "failed", error: "plan_group_session_lost" }),
        ],
      },
    ]);

    expect(await run()).toMatchObject({ error: "plan_loop_session_lost" });
  });

  it("fails generically when no member reports why", async () => {
    const { run } = drive([
      { outcome: "failed", nodes: [result("a", { status: "failed" })] },
    ]);

    expect(await run()).toMatchObject({
      error: "plan_step_failed",
      failedStepId: "a",
    });
  });

  it("fails without a member when the iteration vanished", async () => {
    const { run } = drive([{ outcome: "failed", isLost: true }]);

    expect(await run()).toEqual({
      status: "failed",
      error: "plan_step_failed",
    });
  });

  it("completes an iteration that vanished before its condition", async () => {
    const { double, run } = drive([
      { outcome: "succeeded", isLost: true },
      { outcome: "cancelled" },
    ]);

    expect(await run()).toMatchObject({ status: "cancelled" });
    expect(iterations).toHaveBeenCalledTimes(2);
    expect(record(double).iterations[0]?.status).toBe("cancelled");
  });
});

describe("AgentPlanLoopRunner stops", () => {
  it("cancels a stopped loop without running members", async () => {
    const { double, run } = drive([]);
    double.control.controller.abort();

    expect(await run()).toEqual({
      status: "cancelled",
      cancellation: "not_started",
    });
  });

  it("lets running members finish after a stop", async () => {
    const { double, run } = drive([{ outcome: "cancelled" }]);
    double.control.controller.abort();
    double.control.canDispatch = false;
    double.control.record = startedRecord(loop, {
      iterations: [iterationOf(1, [result("a", { status: "running" })])],
    });

    expect(await run()).toMatchObject({ status: "cancelled" });
    expect(iterations).toHaveBeenCalledTimes(1);
  });

  it("pauses a loop that can no longer dispatch during a pause", async () => {
    const { double, run } = drive([]);
    double.control.canDispatch = false;
    double.control.isPausing = true;

    expect(await run()).toEqual({ status: "paused" });
    expect(record(double).status).toBe("paused");
  });

  it("fails a loop that can no longer dispatch without a pause", async () => {
    const { double, run } = drive([]);
    double.control.canDispatch = false;

    expect(await run()).toEqual({
      status: "failed",
      error: "plan_step_failed",
    });
  });

  it("continues running members although the run cannot dispatch", async () => {
    const { double, run } = drive([{ outcome: "paused" }]);
    double.control.canDispatch = false;
    double.control.record = startedRecord(loop, {
      iterations: [iterationOf(1, [result("a", { status: "running" })])],
    });

    expect(await run()).toEqual({ status: "paused" });
  });
});

describe("AgentPlanLoopRunner failed stack entries", () => {
  const stackLoop = makeLoop({ steps: [agent("a")], runs: 2 });

  function stackedRun(
    entryType: string,
    delivery: { entryId: string } | null,
  ): AgentPlanRun {
    return stub<AgentPlanRun>({
      id: "run",
      stacks: [
        {
          id: "s",
          deliveries:
            delivery === null
              ? []
              : [{ loopId: "loop", iteration: 1, ...delivery }],
        },
        { id: "other", deliveries: [] },
      ],
      entryType,
    });
  }

  function stacked(
    entryType: string,
    delivery: { entryId: string } | null,
    nodes: readonly AgentPlanStepResult[],
  ): { double: HostDouble; run: () => Promise<Partial<AgentPlanStepResult>> } {
    const { double, run } = drive(
      [{ outcome: "failed", nodes }, { outcome: "succeeded" }],
      stackLoop,
    );
    double.control.snapshot = stub({
      plan: {
        nodes: [
          stackLoop,
          {
            id: "s",
            type: "stack",
            name: "Stack",
            entries: [{ id: "e1", type: entryType }],
          },
        ],
        edges: [
          { from: "s", to: "a", fromPort: "flow-out", toPort: "flow-in" },
        ],
      },
      steps: [stepEntry("a")],
    });
    double.control.run = stackedRun(entryType, delivery);
    return { double, run };
  }

  it("goes on with the next entry and reports the failed one in the end", async () => {
    const { double, run } = stacked("asset", { entryId: "e1" }, [
      result("a", { status: "failed", error: "asset_refused" }),
    ]);

    expect(await run()).toEqual({
      status: "failed",
      error: "plan_stack_entries_failed",
      failedStepId: "a",
    });

    expect(
      record(double).iterations.map((entry) => entry.entryFailure),
    ).toEqual([true, undefined]);
    expect(record(double).completion).toBeNull();
  });

  it("names no member when the failed entry left none failed", async () => {
    const { run } = stacked("asset", { entryId: "e1" }, [
      result("a", { status: "succeeded" }),
    ]);

    expect(await run()).toEqual({
      status: "failed",
      error: "plan_stack_entries_failed",
    });
  });

  it.each([
    { name: "a ticket entry", type: "task", delivery: { entryId: "e1" } },
    { name: "an unknown delivery", type: "asset", delivery: { entryId: "zz" } },
    { name: "no delivery", type: "asset", delivery: null },
  ])("ends the loop for $name", async ({ type, delivery }) => {
    const { double, run } = stacked(type, delivery, [
      result("a", { status: "failed", error: "member_failed" }),
    ]);

    expect(await run()).toMatchObject({
      status: "failed",
      error: "member_failed",
    });
    expect(record(double).iterations).toHaveLength(1);
  });

  it("ends the loop for a stackless run", async () => {
    const { double, run } = stacked("asset", { entryId: "e1" }, [
      result("a", { status: "failed", error: "member_failed" }),
    ]);
    double.control.run = stub<AgentPlanRun>({ id: "run" });

    expect(await run()).toMatchObject({ status: "failed" });
  });
});
