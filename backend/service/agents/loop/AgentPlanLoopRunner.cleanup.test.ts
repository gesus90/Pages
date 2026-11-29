import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { AgentPlanLoopRunner } from "./AgentPlanLoopRunner";
import {
  agent,
  createHost,
  makeLoop,
  result,
  scriptIterations,
  snapshotOf,
  stepEntry,
  stub,
} from "./AgentPlanLoopRunnerTestFixture";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanGroup } from "@/definition/AgentPlanGroup";
import type { AgentPlanLoop } from "@/definition/AgentPlanLoop";
import type { AgentPlanLoopRun } from "@/definition/AgentPlanLoopRun";
import type { AgentPlanStepRunner } from "../AgentPlanStepRunner";
import type { LoopIterationOutcome } from "./AgentPlanLoopIterationRunner";
import type {
  HostDouble,
  IterationCall,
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

type Closeout = NonNullable<AgentPlanStepResult["session"]>["closeout"];

function sessionNode(closeout: Closeout): AgentPlanStepResult {
  return result("a", {
    status: "succeeded",
    output: "ok",
    session: stub<NonNullable<AgentPlanStepResult["session"]>>({
      closeout,
      events: [],
      instanceId: "instance",
      sessionId: "session",
    }),
  });
}

function group(
  id: string,
  members: readonly string[],
  loops?: readonly AgentPlanLoop[],
): AgentPlanGroup {
  return stub<AgentPlanGroup>({
    id,
    type: "group",
    name: id,
    steps: members.map((member) => agent(member)),
    loops,
  });
}

function record(double: HostDouble): AgentPlanLoopRun {
  if (!double.control.record) throw new Error("no record");
  return double.control.record;
}

/** Runs a loop of one successful iteration whose node ends with the given closeout. */
async function finish(
  target: AgentPlanLoop,
  node: AgentPlanStepResult,
  snapshot: Record<string, unknown> = {},
  iterationsCount = 1,
): Promise<{
  double: HostDouble;
  changes: Partial<AgentPlanStepResult>;
}> {
  const double = createHost(target);
  double.control.snapshot = snapshotOf(target, {
    steps: [stepEntry("a")],
    ...snapshot,
  });
  scriptIterations(
    iterations,
    double,
    Array.from({ length: iterationsCount }, () => ({
      outcome: "succeeded" as const,
      nodes: [node],
    })),
  );
  const changes = await new AgentPlanLoopRunner(stepRunner).run(
    target,
    double.host,
  );
  return { double, changes };
}

beforeEach(() => {
  vi.clearAllMocks();
  stepRunner.closeGroups.mockResolvedValue(undefined);
});

describe("AgentPlanLoopRunner cleanup", () => {
  it("confirms the cleanup of a loop that held sessions", async () => {
    const target = makeLoop({ steps: [agent("a")], runs: 1 });

    const { double, changes } = await finish(target, sessionNode("confirmed"));

    expect(changes.status).toBe("succeeded");
    expect(record(double)).toMatchObject({
      cleanup: "confirmed",
      completion: "count_reached",
    });
    expect(record(double).sessions).toMatchObject([
      { nodeId: "a", policy: "fresh", state: "not_retained" },
    ]);
  });

  it.each(["failed", "pending"] as const)(
    "fails a loop whose session closeout is %s",
    async (closeout) => {
      const target = makeLoop({ steps: [agent("a")], runs: 1 });

      const { double, changes } = await finish(target, sessionNode(closeout));

      expect(changes).toEqual({
        status: "failed",
        error: "plan_closeout_failed",
      });
      expect(record(double)).toMatchObject({
        status: "failed",
        completion: null,
        cleanup: "failed",
        error: "plan_closeout_failed",
      });
    },
  );

  it("keeps the failure of a loop whose cleanup failed as well", async () => {
    const target = makeLoop({ steps: [agent("a")], runs: 1 });
    const double = createHost(target);
    double.control.snapshot = snapshotOf(target, { steps: [stepEntry("a")] });
    scriptIterations(iterations, double, [
      {
        outcome: "failed",
        nodes: [
          {
            ...sessionNode("failed"),
            status: "failed",
            error: "member_failed",
          },
        ],
      },
    ]);

    const changes = await new AgentPlanLoopRunner(stepRunner).run(
      target,
      double.host,
    );

    expect(changes).toMatchObject({
      status: "failed",
      error: "plan_closeout_failed",
      failedStepId: "a",
    });
  });

  it("leaves a loop without sessions without cleanup", async () => {
    const target = makeLoop({ steps: [agent("a")], runs: 1 });

    const { double } = await finish(
      target,
      result("a", { status: "succeeded" }),
    );

    expect(record(double).cleanup).toBe("not_needed");
  });

  it("leaves the cleanup to the outer group that owns the loop", async () => {
    const target = makeLoop({ steps: [agent("a")], runs: 1 });
    const owner = group("outer", ["x"], [target]);

    const { double } = await finish(target, sessionNode("pending"), {
      groups: [owner],
    });

    expect(record(double)).toMatchObject({
      status: "succeeded",
      cleanup: "not_needed",
      completion: "count_reached",
    });
    expect(stepRunner.closeGroups).not.toHaveBeenCalled();
  });

  it("does not treat a group without this loop as its owner", async () => {
    const target = makeLoop({ steps: [agent("a")], runs: 1 });
    const other = makeLoop({ id: "other", steps: [] });

    const { double } = await finish(target, sessionNode("confirmed"), {
      groups: [group("g", ["x"]), group("h", ["y"], [other])],
    });

    expect(record(double).cleanup).toBe("confirmed");
  });
});

describe("AgentPlanLoopRunner session keys", () => {
  it("closes one session per group and iteration of a fresh loop", async () => {
    const target = makeLoop({
      steps: [group("g", ["a"]), agent("b")],
      runs: 2,
      sessionPolicy: "fresh",
    });

    await finish(
      target,
      sessionNode("confirmed"),
      {
        groups: [group("g", ["a"]), group("elsewhere", ["z"])],
      },
      2,
    );

    expect(stepRunner.closeGroups.mock.calls).toEqual([
      ["run", "loop/g#1"],
      ["run", "loop/g#2"],
    ]);
  });

  it("closes the sessions of the agents and groups of a reusing loop", async () => {
    const target = makeLoop({
      steps: [group("g", ["a"]), agent("b"), agent("c")],
      runs: 1,
      sessionPolicy: "reuse",
    });

    await finish(target, sessionNode("confirmed"), {
      groups: [group("g", ["a"])],
    });

    expect(stepRunner.closeGroups.mock.calls).toEqual([
      ["run", "loop/b"],
      ["run", "loop/c"],
      ["run", "loop/g"],
    ]);
  });

  it("closes the sessions of a loop in a snapshot without groups", async () => {
    const target = makeLoop({
      steps: [agent("a")],
      runs: 1,
      sessionPolicy: "reuse",
    });

    await finish(target, sessionNode("confirmed"));

    expect(stepRunner.closeGroups.mock.calls).toEqual([["run", "loop/a"]]);
  });

  it("goes on when a session cannot be closed", async () => {
    const target = makeLoop({
      steps: [agent("a"), agent("b")],
      runs: 1,
      sessionPolicy: "reuse",
    });
    stepRunner.closeGroups.mockRejectedValueOnce(new Error("close failed"));

    const { changes } = await finish(target, sessionNode("confirmed"));

    expect(stepRunner.closeGroups).toHaveBeenCalledTimes(2);
    expect(logCaughtError).toHaveBeenCalledTimes(1);
    expect(changes.status).toBe("succeeded");
  });
});

describe("AgentPlanLoopRunner lost end write", () => {
  it("fails a loop that would have succeeded when its end cannot be written", async () => {
    const target = makeLoop({ steps: [agent("a")], runs: 1 });
    const double = createHost(target);
    scriptIterations(iterations, double, [{ outcome: "succeeded" }]);
    let calls = 0;
    const write = double.update.getMockImplementation();
    double.update.mockImplementation((id, change) => {
      calls += 1;
      // Beginning and completing the iteration, then the end of the loop.
      return calls >= 4
        ? Promise.reject(new Error("write failed"))
        : (write?.(id, change) ?? Promise.reject(new Error("no write")));
    });

    const changes = await new AgentPlanLoopRunner(stepRunner).run(
      target,
      double.host,
    );

    expect(changes).toEqual({ status: "failed", error: "plan_step_failed" });
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("reports a failure as it is when its end cannot be written", async () => {
    const target = makeLoop({ steps: [agent("a")], runs: 1 });
    const double = createHost(target);
    double.control.canDispatch = false;
    const write = double.update.getMockImplementation();
    let calls = 0;
    double.update.mockImplementation((id, change) => {
      calls += 1;
      return calls > 1
        ? Promise.reject(new Error("write failed"))
        : (write?.(id, change) ?? Promise.reject(new Error("no write")));
    });

    const changes = await new AgentPlanLoopRunner(stepRunner).run(
      target,
      double.host,
    );

    expect(changes).toEqual({ status: "failed", error: "plan_step_failed" });
  });
});
