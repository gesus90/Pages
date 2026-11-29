import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanPausedError } from "@/backend/error/AgentPlanPausedError";
import { logCaughtError } from "@/backend/logging/Logger";

import {
  usesImmediateCodexPause,
  waitForCodexResume,
} from "../AgentPlanImmediatePause";
import { AgentPlanLoopIterationRunner } from "./AgentPlanLoopIterationRunner";
import {
  agent,
  beginFirstIteration,
  createHost,
  iterationOf,
  makeLoop,
  result,
  script,
  snapshotOf,
  startedRecord,
  stepEntry,
  stub,
} from "./AgentPlanLoopRunnerTestFixture";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanLoop } from "@/definition/AgentPlanLoop";
import type { AgentPlanLoopRun } from "@/definition/AgentPlanLoopRun";
import type { AgentPlanScriptRunner } from "../AgentPlanScriptRunner";
import type { AgentPlanStepRunner } from "../AgentPlanStepRunner";
import type { HostDouble } from "./AgentPlanLoopRunnerTestFixture";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("../AgentPlanImmediatePause", () => ({
  usesImmediateCodexPause: vi.fn(() => false),
  waitForCodexResume: vi.fn(() => Promise.resolve()),
}));

const succeeded: Partial<AgentPlanStepResult> = {
  status: "succeeded",
  output: "done",
};

const steps = { run: vi.fn<AgentPlanStepRunner["run"]>() };
const scripts = { run: vi.fn<AgentPlanScriptRunner["run"]>() };

function setup(
  loop: AgentPlanLoop,
  snapshot: Record<string, unknown> = {},
): HostDouble {
  const double = createHost(loop);
  double.control.snapshot = snapshotOf(loop, {
    steps: [stepEntry("a")],
    scripts: [{ step: { id: "s", bindings: {} } }],
    ...snapshot,
  });
  beginFirstIteration(
    double,
    loop,
    loop.steps.map((member) => member.id),
  );
  return double;
}

function runLoop(
  loop: AgentPlanLoop,
  double: HostDouble,
): ReturnType<AgentPlanLoopIterationRunner["run"]> {
  return new AgentPlanLoopIterationRunner(steps, scripts).run({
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

/** Keeps the record only for the write that marks the member running, as if the engine lost the rest. */
function loseRecordAfterStart(double: HostDouble): () => AgentPlanLoopRun {
  let saved: AgentPlanLoopRun | undefined;
  double.update.mockImplementation((...[, change]) => {
    const base = saved ?? double.control.record;
    if (!base) throw new Error("no record");
    saved = change(base);
    double.control.record = undefined;
    return Promise.resolve(saved);
  });
  return () => {
    if (!saved) throw new Error("nothing was written");
    return saved;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  steps.run.mockResolvedValue(succeeded);
  scripts.run.mockResolvedValue(succeeded);
});

describe("AgentPlanLoopIterationRunner agent members", () => {
  it("fails a member that the snapshot does not know", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop, { steps: [] });

    const outcome = await runLoop(loop, double);

    expect(outcome).toBe("failed");
    expect(nodeOf(double, "a")).toMatchObject({
      status: "failed",
      error: "plan_binding_invalid",
    });
  });

  it("fails a member whose iteration is gone", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop);
    const written = loseRecordAfterStart(double);

    await runLoop(loop, double);

    expect(steps.run).not.toHaveBeenCalled();
    expect(written().iterations[0]?.nodes[0]).toMatchObject({
      status: "failed",
      error: "plan_binding_invalid",
    });
  });

  it("hands the iteration and the run view to the step runner", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop);

    await runLoop(loop, double);

    const [run, , input, control] = steps.run.mock.calls[0] ?? [];
    expect(run?.steps.map((entry) => entry.id)).toEqual(["a"]);
    expect(input?.step.id).toBe("a");
    expect(control?.iteration).toBe(1);
    expect(control?.signal).toBe(double.host.signal);
    expect(control?.waitUntilResumed).toBeUndefined();
  });
});

describe("AgentPlanLoopIterationRunner agent member turns", () => {
  it("lets a codex plan wait for the resume of the run", async () => {
    vi.mocked(usesImmediateCodexPause).mockReturnValueOnce(true);
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop);
    steps.run.mockImplementation(async (...[, , , control]) => {
      await control.waitUntilResumed?.();
      return succeeded;
    });

    await runLoop(loop, double);

    const [read, signal] = vi.mocked(waitForCodexResume).mock.calls[0] ?? [];
    expect(read?.()).toBe(double.control.run);
    expect(signal).toBe(double.host.signal);
  });

  it("claims the start once and refuses it while the run cannot dispatch", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop);
    const claims: string[] = [];
    steps.run.mockImplementation(async (...[, , , control]) => {
      control.claimStart?.();
      control.claimStart?.();
      double.control.canDispatch = false;
      try {
        control.claimStart?.();
        claims.push("repeated");
      } catch (error: unknown) {
        claims.push(String(error));
      }
      return succeeded;
    });

    await runLoop(loop, double);

    expect(claims).toEqual(["repeated"]);
  });

  it("refuses the claim of a start while the run is paused", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop);
    steps.run.mockImplementation(async (...[, , , control]) => {
      double.control.canDispatch = false;
      control.claimStart?.();
      return succeeded;
    });

    await runLoop(loop, double);

    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentPlanLoopIterationRunner",
      expect.any(AgentPlanPausedError),
    );
    expect(nodeOf(double, "a")).toMatchObject({ error: "plan_step_failed" });
  });

  it("writes the session of a turn and survives a failed write", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop);
    const session = stub<NonNullable<AgentPlanStepResult["session"]>>({
      closeout: "pending",
      events: [],
    });
    steps.run.mockImplementation(async (...[, , , control]) => {
      await control.save(session);
      double.update.mockRejectedValueOnce(new Error("write failed"));
      await control.save(session);
      return succeeded;
    });

    const outcome = await runLoop(loop, double);

    expect(outcome).toBe("succeeded");
    expect(nodeOf(double, "a").session).toBe(session);
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });

  it("fails a member whose runner throws", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop);
    steps.run.mockRejectedValue(new Error("boom"));

    const outcome = await runLoop(loop, double);

    expect(outcome).toBe("failed");
    expect(nodeOf(double, "a")).toMatchObject({
      status: "failed",
      error: "plan_step_failed",
    });
  });
});

describe("AgentPlanLoopIterationRunner member results", () => {
  it("cancels a member that failed while the run was being stopped", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop);
    double.control.run = stub<AgentPlanRun>({ id: "run", stopRequested: true });
    steps.run.mockResolvedValue({
      status: "failed",
      error: "plan_step_failed",
    });

    const outcome = await runLoop(loop, double);

    expect(outcome).toBe("cancelled");
    expect(nodeOf(double, "a")).toMatchObject({
      status: "cancelled",
      cancellation: "confirmed",
      error: null,
    });
  });

  it("keeps the failure of a member when the run is not stopped", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop);
    steps.run.mockResolvedValue({
      status: "failed",
      error: "plan_step_failed",
    });

    await runLoop(loop, double);

    expect(nodeOf(double, "a").status).toBe("failed");
  });
});

describe("AgentPlanLoopIterationRunner preparation failures", () => {
  it.each([
    {
      name: "of the member",
      snapshot: { preparationFailures: { a: "member_code" } },
      code: "member_code",
    },
    {
      name: "of its group",
      snapshot: {
        steps: [stepEntry("a", { groupId: "g" })],
        preparationFailures: { g: "group_code" },
      },
      code: "group_code",
    },
  ])("fails a member for the failure $name", async ({ snapshot, code }) => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop, snapshot);

    const outcome = await runLoop(loop, double);

    expect(outcome).toBe("failed");
    expect(nodeOf(double, "a").error).toBe(code);
    expect(steps.run).not.toHaveBeenCalled();
  });

  it("runs a member of a group without a failure", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop, {
      steps: [stepEntry("a", { groupId: "g" })],
      preparationFailures: { other: "code" },
    });

    expect(await runLoop(loop, double)).toBe("succeeded");
  });
});

describe("AgentPlanLoopIterationRunner script members", () => {
  it("runs a script with the claim and the save of its record", async () => {
    const loop = makeLoop({ steps: [script("s")] });
    const double = setup(loop);
    const record = stub<NonNullable<AgentPlanStepResult["script"]>>({});
    const claims: string[] = [];
    scripts.run.mockImplementation(async (...[, , input, control]) => {
      control.claimStart?.();
      double.control.canDispatch = false;
      try {
        control.claimStart?.();
      } catch (error: unknown) {
        claims.push(error instanceof AgentPlanPausedError ? "paused" : "other");
      }
      await control.save(record);
      return { ...succeeded, output: input.step.id };
    });

    const outcome = await runLoop(loop, double);

    expect(outcome).toBe("succeeded");
    expect(claims).toEqual(["paused"]);
    expect(nodeOf(double, "s")).toMatchObject({ script: record, output: "s" });
  });

  it("refuses the claim of a script start after a stop", async () => {
    const loop = makeLoop({ steps: [script("s")] });
    const double = setup(loop);
    scripts.run.mockImplementation((...[, , , control]) => {
      double.control.controller.abort();
      control.claimStart?.();
      return Promise.resolve(succeeded);
    });

    const outcome = await runLoop(loop, double);

    expect(outcome).toBe("failed");
    expect(nodeOf(double, "s").error).toBe("plan_step_failed");
  });

  it("fails a script without an interpreter", async () => {
    const loop = makeLoop({ steps: [script("s")] });
    const double = setup(loop);

    const outcome = await new AgentPlanLoopIterationRunner(steps).run({
      loop,
      number: 1,
      host: double.host,
    });

    expect(outcome).toBe("failed");
    expect(nodeOf(double, "s").error).toBe(
      "plan_script_interpreter_unavailable",
    );
  });

  it("fails a script the snapshot does not know", async () => {
    const loop = makeLoop({ steps: [script("s")] });
    const double = setup(loop, { scripts: undefined });

    await runLoop(loop, double);

    expect(nodeOf(double, "s").error).toBe(
      "plan_script_interpreter_unavailable",
    );
  });

  it("fails a script whose iteration is gone", async () => {
    const loop = makeLoop({ steps: [script("s")] });
    const double = setup(loop);
    const written = loseRecordAfterStart(double);

    await runLoop(loop, double);

    expect(scripts.run).not.toHaveBeenCalled();
    expect(written().iterations[0]?.nodes[0]?.error).toBe(
      "plan_binding_invalid",
    );
  });

  it("fails a script whose runner throws", async () => {
    const loop = makeLoop({ steps: [script("s")] });
    const double = setup(loop);
    scripts.run.mockRejectedValue(new Error("boom"));

    await runLoop(loop, double);

    expect(nodeOf(double, "s")).toMatchObject({
      status: "failed",
      error: "plan_step_failed",
    });
  });
});

describe("AgentPlanLoopIterationRunner lost writes", () => {
  it("runs a member again whose result write failed", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop);
    const write = double.update.getMockImplementation();
    let calls = 0;
    double.update.mockImplementation((id, change) => {
      calls += 1;
      return calls === 2
        ? Promise.reject(new Error("write failed"))
        : (write?.(id, change) ?? Promise.reject(new Error("no write")));
    });

    const outcome = await runLoop(loop, double);

    expect(outcome).toBe("succeeded");
    expect(steps.run).toHaveBeenCalledTimes(2);
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });

  it("fails a node that is still running although nothing runs it", async () => {
    const loop = makeLoop({ steps: [agent("a")] });
    const double = setup(loop);
    double.control.record = startedRecord(loop, {
      iterations: [
        iterationOf(1, [
          result("a", { status: "succeeded" }),
          result("x", { status: "running" }),
        ]),
      ],
    });

    const outcome = await runLoop(loop, double);

    expect(outcome).toBe("failed");
    expect(nodeOf(double, "x")).toMatchObject({
      status: "failed",
      error: "plan_step_failed",
    });
  });
});
