import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanLoopIterationRunner } from "./AgentPlanLoopIterationRunner";
import {
  agent,
  beginFirstIteration,
  createHost,
  decision,
  flow,
  iterationOf,
  makeLoop,
  result,
  script,
  snapshotOf,
  startedRecord,
  stepEntry,
  stub,
} from "./AgentPlanLoopRunnerTestFixture";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanLoop } from "@/definition/AgentPlanLoop";
import type { AgentPlanScriptRunner } from "../AgentPlanScriptRunner";
import type { AgentPlanStepRunner } from "../AgentPlanStepRunner";
import type { AgentPlanDecisionModel } from "../branching/AgentPlanDecisionModel";
import type { HostDouble } from "./AgentPlanLoopRunnerTestFixture";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("../AgentPlanImmediatePause", () => ({
  usesImmediateCodexPause: vi.fn(() => false),
  waitForCodexResume: vi.fn(() => Promise.resolve()),
}));

type StepRun = AgentPlanStepRunner["run"];

const succeeded = (output: string): Partial<AgentPlanStepResult> => ({
  status: "succeeded",
  output,
});

function entryFor(id: string, provider = "claude_code"): unknown {
  return stepEntry(id, { provider });
}

function setup(
  loop: AgentPlanLoop,
  providers: Readonly<Record<string, string>> = {},
): HostDouble {
  const double = createHost(loop);
  const members = loop.steps.flatMap((member) =>
    member.type === "agent" ? [member.id] : [],
  );
  double.control.snapshot = snapshotOf(loop, {
    steps: members.map((id) => entryFor(id, providers[id])),
  });
  beginFirstIteration(double, loop, [
    ...loop.steps.map((member) => member.id),
    ...(loop.decisions ?? []).map((entry) => entry.id),
  ]);
  return double;
}

function statuses(double: HostDouble): Record<string, string> {
  const nodes = double.control.record?.iterations[0]?.nodes ?? [];
  return Object.fromEntries(nodes.map((node) => [node.id, node.status]));
}

const steps = { run: vi.fn<StepRun>() };

beforeEach(() => {
  vi.clearAllMocks();
  steps.run.mockImplementation((...[, , input]) =>
    Promise.resolve(succeeded(input.step.id)),
  );
});

describe("AgentPlanLoopIterationRunner order", () => {
  it("runs members after their predecessors and waits for the run", async () => {
    const loop = makeLoop({
      steps: [agent("a"), agent("b")],
      edges: [flow("a", "b")],
    });
    const double = setup(loop);
    const waitUntilRunning = vi.fn(() => Promise.resolve());
    const host = { ...double.host, waitUntilRunning };

    const outcome = await new AgentPlanLoopIterationRunner(steps).run({
      loop,
      number: 1,
      host,
    });

    expect(outcome).toBe("succeeded");
    expect(steps.run.mock.calls.map((call) => call[2].step.id)).toEqual([
      "a",
      "b",
    ]);
    expect(statuses(double)).toEqual({ a: "succeeded", b: "succeeded" });
    expect(waitUntilRunning).toHaveBeenCalled();
  });

  it("does not wait for the run once it is stopped", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop);
    const waitUntilRunning = vi.fn(() => Promise.resolve());
    double.control.controller.abort();
    double.control.canDispatch = false;

    const outcome = await new AgentPlanLoopIterationRunner(steps).run({
      loop,
      number: 1,
      host: { ...double.host, waitUntilRunning },
    });

    expect(waitUntilRunning).not.toHaveBeenCalled();
    expect(outcome).toBe("cancelled");
    expect(statuses(double)).toEqual({ a: "cancelled" });
  });

  it("starts ACP agents and scripts together", async () => {
    const loop = makeLoop({
      steps: [agent("a"), agent("b"), script("s")],
    });
    const double = setup(loop);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    steps.run.mockImplementation(async (...[, , input]) => {
      if (input.step.id === "a") await gate;
      return succeeded(input.step.id);
    });
    const scripts = {
      run: vi.fn<AgentPlanScriptRunner["run"]>(() => {
        release();
        return Promise.resolve(succeeded("s"));
      }),
    };
    double.control.snapshot = snapshotOf(loop, {
      steps: [stepEntry("a"), stepEntry("b")],
      scripts: [{ step: { id: "s", bindings: {} } }],
    });

    const outcome = await new AgentPlanLoopIterationRunner(steps, scripts).run({
      loop,
      number: 1,
      host: double.host,
    });

    expect(outcome).toBe("succeeded");
    expect(steps.run).toHaveBeenCalledTimes(2);
    expect(scripts.run).toHaveBeenCalledTimes(1);
  });

  it("lets other runners take their turn one at a time", async () => {
    const loop = makeLoop({ steps: [agent("a"), agent("b")] });
    const double = setup(loop, { a: "openai", b: "openai" });
    let active = 0;
    let most = 0;
    steps.run.mockImplementation(async (...[, , input]) => {
      active += 1;
      most = Math.max(most, active);
      await Promise.resolve();
      active -= 1;
      return succeeded(input.step.id);
    });

    const outcome = await new AgentPlanLoopIterationRunner(steps).run({
      loop,
      number: 1,
      host: double.host,
    });

    expect(outcome).toBe("succeeded");
    expect(most).toBe(1);
    expect(steps.run).toHaveBeenCalledTimes(2);
  });
});

describe("AgentPlanLoopIterationRunner dispatching", () => {
  it("stops dispatching when the run can no longer dispatch", async () => {
    const loop = makeLoop({ steps: [agent("a"), agent("b")] });
    const double = setup(loop);
    double.update.mockImplementationOnce((...[, change]) => {
      double.control.record = change(
        double.control.record ?? startedRecord(loop),
      );
      double.control.canDispatch = false;
      return Promise.resolve(double.control.record);
    });
    double.control.isPausing = true;

    const outcome = await new AgentPlanLoopIterationRunner(steps).run({
      loop,
      number: 1,
      host: double.host,
    });

    expect(outcome).toBe("paused");
    expect(statuses(double)).toEqual({ a: "succeeded", b: "waiting" });
  });

  it("reattaches a member that was running when the run resumed", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop);
    double.control.record = startedRecord(loop, {
      iterations: [iterationOf(1, [result("a", { status: "running" })])],
    });

    const outcome = await new AgentPlanLoopIterationRunner(steps).run({
      loop,
      number: 1,
      host: double.host,
    });

    expect(outcome).toBe("succeeded");
    expect(steps.run).toHaveBeenCalledTimes(1);
  });
});

describe("AgentPlanLoopIterationRunner branching", () => {
  it("skips nodes behind dead edges and spreads the skip", async () => {
    const loop = makeLoop({
      steps: [agent("a"), agent("b"), agent("c")],
      edges: [flow("a", "b"), flow("b", "c")],
    });
    const double = setup(loop);
    double.control.record = startedRecord(loop, {
      iterations: [
        iterationOf(1, [
          result("a", { status: "skipped" }),
          result("b"),
          result("c"),
        ]),
      ],
    });

    const outcome = await new AgentPlanLoopIterationRunner(steps).run({
      loop,
      number: 1,
      host: double.host,
    });

    expect(outcome).toBe("succeeded");
    expect(steps.run).not.toHaveBeenCalled();
    expect(statuses(double)).toEqual({
      a: "skipped",
      b: "skipped",
      c: "skipped",
    });
  });

  it("decides a boolean decision from the agent before it", async () => {
    const loop = makeLoop({
      steps: [agent("a"), agent("b")],
      decisions: [decision("d")],
      edges: [
        {
          from: "a",
          to: "d",
          fromPort: "passed-out",
          toPort: "condition-in",
        },
        { from: "d", to: "b", fromPort: "true-out", toPort: "flow-in" },
      ],
    });
    const double = setup(loop);
    double.control.record = startedRecord(loop, {
      iterations: [
        iterationOf(1, [
          result("a", { status: "succeeded", passed: true }),
          result("b"),
          result("d"),
        ]),
      ],
    });

    const outcome = await new AgentPlanLoopIterationRunner(steps).run({
      loop,
      number: 1,
      host: double.host,
    });

    expect(outcome).toBe("succeeded");
    expect(statuses(double)).toMatchObject({ d: "succeeded", b: "succeeded" });
  });

  it("fails a boolean decision that has no value to read", async () => {
    const loop = makeLoop({ steps: [agent("a")], decisions: [decision("d")] });
    const double = setup(loop);

    const outcome = await new AgentPlanLoopIterationRunner(steps).run({
      loop,
      number: 1,
      host: double.host,
    });

    expect(outcome).toBe("failed");
    expect(
      double.control.record?.iterations[0]?.nodes.find((n) => n.id === "d"),
    ).toMatchObject({ status: "failed", error: "plan_decision_input_invalid" });
  });
});

describe("AgentPlanLoopIterationRunner model decisions", () => {
  it("asks the model of a model decision", async () => {
    const loop = makeLoop({
      steps: [agent("a")],
      decisions: [decision("d", { mode: "model" })],
    });
    const double = setup(loop);
    const decisions = {
      run: vi.fn<AgentPlanDecisionModel["run"]>(() =>
        Promise.resolve(succeeded("answer")),
      ),
    };

    const outcome = await new AgentPlanLoopIterationRunner(
      steps,
      undefined,
      decisions,
    ).run({ loop, number: 1, host: double.host });

    expect(outcome).toBe("succeeded");
    expect(decisions.run).toHaveBeenCalledTimes(1);
    expect(decisions.run.mock.calls[0]?.[0].decision.id).toBe("d");
  });

  it("fails a model decision without a decision model", async () => {
    const loop = makeLoop({
      decisions: [decision("d", { mode: "model" })],
    });
    const double = setup(loop);

    const outcome = await new AgentPlanLoopIterationRunner(steps).run({
      loop,
      number: 1,
      host: double.host,
    });

    expect(outcome).toBe("failed");
  });
});

const stack = {
  id: "s",
  type: "stack",
  name: "Stack",
  entries: [{ id: "entry", type: "task", taskId: "t" }],
};

function stackSetup(): { loop: AgentPlanLoop; double: HostDouble } {
  const loop = makeLoop({ steps: [agent("a")], edges: [] });
  const double = setup(loop);
  double.control.snapshot = stub({
    plan: { nodes: [loop, stack], edges: [flow("s", "a")] },
    steps: [stepEntry("a")],
  });
  double.control.record = startedRecord(loop, {
    iterations: [iterationOf(1, [result("s"), result("a")])],
  });
  return { loop, double };
}

describe("AgentPlanLoopIterationRunner stacks", () => {
  it("triggers a stack of the loop and runs what follows its entry", async () => {
    const { loop, double } = stackSetup();

    const outcome = await new AgentPlanLoopIterationRunner(steps).run({
      loop,
      number: 1,
      host: double.host,
    });

    expect(outcome).toBe("succeeded");
    expect(double.triggerStack).toHaveBeenCalledWith("loop", {
      number: 1,
      stackId: "s",
    });
    expect(steps.run).toHaveBeenCalledTimes(1);
  });

  it("skips what follows a used-up stack", async () => {
    const { loop, double } = stackSetup();
    double.control.stackEntry = null;

    const outcome = await new AgentPlanLoopIterationRunner(steps).run({
      loop,
      number: 1,
      host: double.host,
    });

    expect(outcome).toBe("succeeded");
    expect(steps.run).not.toHaveBeenCalled();
    expect(statuses(double).a).toBe("skipped");
  });
});

describe("AgentPlanLoopIterationRunner without an iteration", () => {
  it("succeeds when the record holds no iteration", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = createHost(loop);

    const outcome = await new AgentPlanLoopIterationRunner(steps).run({
      loop,
      number: 1,
      host: double.host,
    });

    expect(outcome).toBe("succeeded");
    expect(steps.run).not.toHaveBeenCalled();
  });
});
