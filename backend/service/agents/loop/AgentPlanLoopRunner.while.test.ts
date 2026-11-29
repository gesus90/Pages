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
  stub,
} from "./AgentPlanLoopRunnerTestFixture";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";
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

const whileLoop = makeLoop({
  steps: [agent("a")],
  mode: "while",
  bindings: { while: { kind: "source", nodeId: "flag" } },
  while: { sourceNodeId: "a", outputPath: "$.go" },
});

function parameter(text: string): unknown {
  return {
    id: "flag",
    type: "parameter",
    format: "boolean",
    value: { type: "text", text },
  };
}

function drive(
  script: readonly ScriptedIteration[],
  flagText = "true",
): { double: HostDouble; run: () => Promise<Partial<AgentPlanStepResult>> } {
  const double = createHost(whileLoop);
  double.control.snapshot = stub({
    plan: { nodes: [whileLoop, parameter(flagText)], edges: [] },
    steps: [],
  });
  scriptIterations(iterations, double, script);
  return {
    double,
    run: () => new AgentPlanLoopRunner(stepRunner).run(whileLoop, double.host),
  };
}

function record(double: HostDouble): AgentPlanLoopRun {
  if (!double.control.record) throw new Error("no record");
  return double.control.record;
}

beforeEach(() => {
  vi.clearAllMocks();
  stepRunner.closeGroups.mockResolvedValue(undefined);
});

describe("AgentPlanLoopRunner while loops", () => {
  it("ends without an iteration when the first check is false", async () => {
    const { double, run } = drive([], "false");

    const changes = await run();

    expect(changes.status).toBe("succeeded");
    expect(record(double)).toMatchObject({
      completion: "while_false",
      count: { source: "while", effective: 999 },
    });
    expect(record(double).whileChecks).toMatchObject([
      { before: 1, source: "parameter", value: false },
    ]);
    expect(iterations).not.toHaveBeenCalled();
  });

  it("checks the member result before every later iteration", async () => {
    const { double, run } = drive([
      {
        outcome: "succeeded",
        nodes: [result("a", { status: "succeeded", output: '{"go":true}' })],
      },
      {
        outcome: "succeeded",
        nodes: [result("a", { status: "succeeded", output: '{"go":false}' })],
      },
    ]);

    const changes = await run();

    expect(changes.status).toBe("succeeded");
    expect(record(double).completion).toBe("while_false");
    expect(record(double).whileChecks?.map((check) => check.before)).toEqual([
      1, 2, 3,
    ]);
    expect(record(double).iterations).toHaveLength(2);
  });

  it("fails when the bound boolean is invalid", async () => {
    const { double, run } = drive([], "maybe");

    expect(await run()).toEqual({
      status: "failed",
      error: "plan_loop_while_invalid",
    });
    expect(record(double).whileChecks).toBeUndefined();
  });

  it("fails when the member result is not a boolean", async () => {
    const { run } = drive([
      {
        outcome: "succeeded",
        nodes: [result("a", { status: "succeeded", output: '{"go":"yes"}' })],
      },
    ]);

    expect(await run()).toMatchObject({
      status: "failed",
      error: "plan_loop_while_type",
    });
  });

  it("continues an unfinished iteration without a new check", async () => {
    const { double, run } = drive([
      {
        outcome: "succeeded",
        nodes: [result("a", { status: "succeeded", output: '{"go":false}' })],
      },
    ]);
    double.control.record = startedRecord(whileLoop, {
      count: {
        source: "while",
        parameterId: "flag",
        effective: 999,
        mode: "max",
      },
      iterations: [
        iterationOf(1, [result("a", { status: "paused" })], {
          status: "paused",
        }),
      ],
    });

    await run();

    expect(record(double).whileChecks?.map((check) => check.before)).toEqual([
      2,
    ]);
    expect(record(double).completion).toBe("while_false");
  });
});
