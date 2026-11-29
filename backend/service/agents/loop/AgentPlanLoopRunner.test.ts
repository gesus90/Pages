import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { AgentPlanLoopRunner } from "./AgentPlanLoopRunner";
import {
  agent,
  createHost,
  iterationOf,
  makeLoop,
  result,
  scriptIterations,
  snapshotOf,
  startedRecord,
  stepEntry,
  stub,
} from "./AgentPlanLoopRunnerTestFixture";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanLoop } from "@/definition/AgentPlanLoop";
import type { AgentPlanLoopRun } from "@/definition/AgentPlanLoopRun";
import type { AgentPlanStepRunner } from "../AgentPlanStepRunner";
import type {
  HostDouble,
  IterationCall,
  ScriptedIteration,
} from "./AgentPlanLoopRunnerTestFixture";
import type { LoopIterationOutcome } from "./AgentPlanLoopIterationRunner";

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

function runnerFor(): AgentPlanLoopRunner {
  return new AgentPlanLoopRunner(stepRunner);
}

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
  return { double, run: () => runnerFor().run(target, double.host) };
}

beforeEach(() => {
  vi.clearAllMocks();
  stepRunner.closeGroups.mockResolvedValue(undefined);
});

describe("AgentPlanLoopRunner counting", () => {
  it("runs the counted iterations and reports the reached count", async () => {
    const { double, run } = drive([
      { outcome: "succeeded" },
      { outcome: "succeeded" },
    ]);

    const changes = await run();

    expect(changes).toEqual({ status: "succeeded", output: null, error: null });
    expect(double.authorize).toHaveBeenCalledTimes(1);
    expect(record(double)).toMatchObject({
      status: "succeeded",
      completion: "count_reached",
      cleanup: "not_needed",
      error: null,
      count: { source: "value", effective: 2 },
    });
    expect(record(double).iterations.map((entry) => entry.status)).toEqual([
      "succeeded",
      "succeeded",
    ]);
  });

  it("waits for the run before every iteration", async () => {
    const { double } = drive([
      { outcome: "succeeded" },
      { outcome: "succeeded" },
    ]);
    const waitUntilRunning = vi.fn(() => Promise.resolve());

    await runnerFor().run(loop, { ...double.host, waitUntilRunning });

    expect(waitUntilRunning).toHaveBeenCalledTimes(3);
  });

  it("does not wait for a stopped run", async () => {
    const { double } = drive([]);
    const waitUntilRunning = vi.fn(() => Promise.resolve());
    double.control.controller.abort();

    const changes = await runnerFor().run(loop, {
      ...double.host,
      waitUntilRunning,
    });

    expect(waitUntilRunning).not.toHaveBeenCalled();
    expect(changes).toEqual({
      status: "cancelled",
      cancellation: "not_started",
    });
  });

  it("continues a resumed loop with the count it resolved", async () => {
    const { double, run } = drive([{ outcome: "succeeded" }]);
    double.control.record = startedRecord(loop, {
      status: "paused",
      iterations: [
        iterationOf(1, [result("a", { status: "succeeded" })], {
          status: "succeeded",
        }),
      ],
    });

    await run();

    expect(double.authorize).not.toHaveBeenCalled();
    expect(record(double).iterations).toHaveLength(2);
    expect(record(double).completion).toBe("count_reached");
  });

  it("ends before any iteration for a bound count of zero", async () => {
    const { double, run } = drive([]);
    double.control.record = startedRecord(loop, {
      count: { source: "stack", parameterId: "s", effective: 0, mode: "max" },
    });

    const changes = await run();

    expect(changes.status).toBe("succeeded");
    expect(record(double).completion).toBe("count_reached");
  });
});

describe("AgentPlanLoopRunner iteration names", () => {
  it("names the nodes of an iteration after their snapshots", async () => {
    const withNames = makeLoop({
      steps: [agent("a")],
      decisions: [
        stub({ id: "d", type: "decision" }),
        stub({ id: "n", type: "decision", name: "Named" }),
      ],
      runs: 1,
    });
    const { double, run } = drive([{ outcome: "succeeded" }], withNames);
    double.control.snapshot = stub({
      plan: {
        nodes: [
          withNames,
          { id: "s", type: "stack", name: "Stack", entries: [] },
        ],
        edges: [
          { from: "s", to: "a", fromPort: "flow-out", toPort: "flow-in" },
        ],
      },
      steps: [stepEntry("a", { name: "Agent A" })],
      scripts: [{ step: { id: "x", name: "Script X" } }],
    });
    let names: readonly string[] = [];
    iterations.mockImplementationOnce((target) => {
      names =
        target.host
          .current(target.loop.id)
          ?.iterations[0]?.nodes.map((node) => node.name) ?? [];
      return Promise.resolve("succeeded");
    });

    await run();

    expect(names).toEqual(["Agent A", "Decision", "Named", "Stack"]);
  });

  it("names the nodes of a snapshot without scripts", async () => {
    const { double, run } = drive([
      { outcome: "succeeded" },
      { outcome: "succeeded" },
    ]);
    double.control.snapshot = snapshotOf(loop, {
      steps: [stepEntry("a")],
      scripts: undefined,
    });

    expect((await run()).status).toBe("succeeded");
  });
});

describe("AgentPlanLoopRunner end condition", () => {
  const conditional = makeLoop({
    steps: [agent("a")],
    runs: 5,
    condition: {
      isEnabled: true,
      sourceNodeId: "a",
      outputPath: "$.end",
      operator: "equals",
      expected: { type: "boolean", value: true },
    },
  });

  it("ends early once the condition is met", async () => {
    const { double, run } = drive(
      [
        {
          outcome: "succeeded",
          nodes: [result("a", { output: '{"end":false}' })],
        },
        {
          outcome: "succeeded",
          nodes: [result("a", { output: '{"end":true}' })],
        },
      ],
      conditional,
    );

    const changes = await run();

    expect(changes.status).toBe("succeeded");
    expect(record(double)).toMatchObject({
      completion: "condition_met",
      condition: { isActive: true },
    });
    expect(record(double).iterations).toHaveLength(2);
  });

  it("fails the loop when the condition cannot be evaluated", async () => {
    const { double, run } = drive(
      [{ outcome: "succeeded", nodes: [result("a", { output: "no json" })] }],
      conditional,
    );

    const changes = await run();

    expect(changes).toEqual({
      status: "failed",
      error: "plan_loop_output_missing",
      failedStepId: undefined,
    });
    expect(record(double).iterations[0]).toMatchObject({
      status: "failed",
      error: "plan_loop_output_missing",
    });
  });

  it("goes on while the count is not reached and the condition is false", async () => {
    const { double, run } = drive(
      [
        {
          outcome: "succeeded",
          nodes: [result("a", { output: '{"end":false}' })],
        },
      ],
      makeLoop({ ...conditional, runs: 1 }),
    );

    await run();

    expect(record(double).completion).toBe("count_reached");
  });

  it("resumes an unfinished iteration before it counts", async () => {
    const { double, run } = drive(
      [
        {
          outcome: "succeeded",
          nodes: [result("a", { output: '{"end":true}' })],
        },
      ],
      conditional,
    );
    double.control.record = startedRecord(conditional, {
      condition: {
        isActive: true,
        sourceNodeId: "a",
        outputPath: "$.end",
        expected: { type: "boolean", value: true },
      },
      iterations: [
        iterationOf(1, [result("a", { status: "paused" })], {
          status: "paused",
        }),
      ],
    });

    await run();

    expect(record(double).iterations).toHaveLength(1);
    expect(record(double).iterations[0]?.status).toBe("succeeded");
  });
});

describe("AgentPlanLoopRunner failures to start", () => {
  it("starts the loop failing with an error that is not an agent error", async () => {
    const { double, run } = drive([]);
    double.authorize.mockRejectedValue(new Error("denied"));

    expect(await run()).toEqual({
      status: "failed",
      error: "plan_step_failed",
    });
    expect(record(double).status).toBe("failed");
  });

  it("fails with the code of an agent error", async () => {
    const { run } = drive(
      [],
      makeLoop({ steps: [agent("a")], runsSource: "parameter" }),
    );

    expect(await run()).toEqual({
      status: "failed",
      error: "plan_loop_runs_unavailable",
    });
  });

  it("falls back to a generic failure for an error without a code", async () => {
    class CodelessError extends AgentError {
      public constructor() {
        super("plan_step_failed");
        Object.defineProperty(this, "code", { value: undefined });
      }
    }
    const { double, run } = drive([]);
    double.authorize.mockRejectedValue(new CodelessError());

    expect(await run()).toEqual({
      status: "failed",
      error: "plan_step_failed",
    });
    expect(record(double).error).toBeNull();
  });
});
