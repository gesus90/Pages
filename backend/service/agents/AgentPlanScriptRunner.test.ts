import { beforeEach, describe, expect, it, vi } from "vitest";

import { removePlanTemporaryStep } from "@/backend/agents/PlanRunTemporaryDirectory";
import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanPausedError } from "@/backend/error/AgentPlanPausedError";

import { AgentPlanScriptRunner } from "./AgentPlanScriptRunner";
import {
  executeOwnedScript,
  settleUnstartedScript,
} from "./AgentPlanScriptOwner";
import { planStackScriptInput } from "./stack/AgentPlanStackInputs";
import { removeScriptResources } from "./AgentPlanScriptResources";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanSnapshot } from "./AgentPlanSnapshot";
import type { AgentPlanScriptSnapshot } from "./AgentPlanScriptPreparation";

/** Narrows a deliberately partial test double to the type the code under test expects. */
function cast<T>(value: unknown): T {
  return value as T;
}

const wait = vi.fn();

vi.mock("@/backend/agents/PlanRunTemporaryDirectory", () => ({
  removePlanTemporaryStep: vi.fn(),
}));
vi.mock("./AgentPlanPauseGate", () => ({
  planPauseGate: () => ({ wait }),
}));
vi.mock("./AgentPlanScriptOwner", () => ({
  executeOwnedScript: vi.fn(),
  settleUnstartedScript: vi.fn(),
}));
vi.mock("./AgentPlanScriptResources", () => ({
  removeScriptResources: vi.fn(),
  scriptRuntimeDirectory: vi.fn(() => "resources"),
}));
vi.mock("./stack/AgentPlanStackInputs", () => ({
  planStackScriptInput: vi.fn(),
}));
vi.mock("./AgentPlanScriptInputs", () => ({
  scriptInputJson: vi.fn(() => "input-json"),
}));
vi.mock("./AgentPlanScriptResult", () => ({
  assessPlanScriptResult: vi.fn((script: unknown, result: unknown) => result),
}));

const preparation = { readTask: vi.fn(), reauthorize: vi.fn() };
const delegate = { run: vi.fn() };

function runnerOf(): AgentPlanScriptRunner {
  return new AgentPlanScriptRunner(preparation as never, delegate as never);
}

function scriptOf(outputs: readonly object[] = [{}]): AgentPlanScriptSnapshot {
  return {
    step: { id: "step", outputs, timeoutSeconds: 5 },
    interpreter: { path: "/bin/sh" },
  } as unknown as AgentPlanScriptSnapshot;
}

function recordOf(overrides: object = {}): object {
  return {
    closeout: "pending",
    instanceId: "instance",
    temporaryScope: "scope",
    failure: null,
    stdout: "out",
    ...overrides,
  };
}

function runOf(script: object | undefined): AgentPlanRun {
  return {
    id: "run",
    userId: "user",
    steps: [{ id: "step", script }],
  } as unknown as AgentPlanRun;
}

function snapshotOf(version = 2): AgentPlanSnapshot {
  return {
    runnerProtocolVersion: version,
    plan: { id: "plan" },
  } as unknown as AgentPlanSnapshot;
}

function controlOf(signal = new AbortController().signal): {
  readonly signal: AbortSignal;
  readonly claimStart: () => void;
  readonly save: () => Promise<void>;
} {
  return { signal, claimStart: vi.fn(), save: vi.fn() };
}

function execute(
  record: object | undefined,
  options: { script?: AgentPlanScriptSnapshot; signal?: AbortSignal } = {},
): ReturnType<AgentPlanScriptRunner["run"]> {
  return runnerOf().run(
    runOf(record),
    snapshotOf(),
    options.script ?? scriptOf(),
    controlOf(options.signal),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(planStackScriptInput).mockImplementation((script) =>
    Promise.resolve(script),
  );
  vi.mocked(executeOwnedScript).mockImplementation(({ record }) =>
    Promise.resolve({ ...record, closeout: "confirmed" }),
  );
});

describe("AgentPlanScriptRunner.run delegation", () => {
  it.each([
    ["no earlier attempt", undefined, 2],
    ["the first protocol", recordOf(), 1],
    ["a finished attempt", recordOf({ closeout: "confirmed" }), 2],
    ["a runner job", recordOf({ runnerJob: {} }), 2],
    ["a runner owner", recordOf({ runnerOwned: true }), 2],
  ])("delegates with %s", async (label, record, version) => {
    delegate.run.mockResolvedValue({ status: "succeeded" });
    const result = await runnerOf().run(
      runOf(record),
      snapshotOf(version),
      scriptOf(),
      controlOf(),
    );
    expect(result).toEqual({ status: "succeeded" });
    expect(executeOwnedScript).not.toHaveBeenCalled();
  });
});

describe("AgentPlanScriptRunner.run legacy owner", () => {
  it("runs the owned script and cleans up after a confirmed close", async () => {
    const result = await execute(recordOf());
    expect(result).toMatchObject({
      status: "succeeded",
      cancellation: "none",
      output: "out",
      error: null,
    });
    expect(executeOwnedScript).toHaveBeenCalledWith(
      expect.objectContaining({ program: "/bin/sh", input: "input-json" }),
    );
    expect(removeScriptResources).toHaveBeenCalledWith("instance", "scope");
    expect(removePlanTemporaryStep).toHaveBeenCalledWith({
      runId: "run",
      stepId: "step",
    });
    expect(preparation.reauthorize).toHaveBeenCalledTimes(2);
  });

  it("reads tickets for the stack input", async () => {
    vi.mocked(planStackScriptInput).mockImplementation(
      async (script, input) => {
        await input.readTask("task");
        return script;
      },
    );
    await execute(recordOf());
    expect(preparation.readTask).toHaveBeenCalledWith(
      "user",
      { id: "plan" },
      "task",
    );
  });

  it("keeps the temporary step of a paused run", async () => {
    const controller = new AbortController();
    vi.mocked(executeOwnedScript).mockImplementation(({ record }) => {
      controller.abort(new AgentPlanPausedError());
      return Promise.resolve(cast<never>({ ...record, closeout: "confirmed" }));
    });
    await execute(recordOf(), { signal: controller.signal });
    expect(removeScriptResources).toHaveBeenCalled();
    expect(removePlanTemporaryStep).not.toHaveBeenCalled();
  });

  it("keeps the resources of an unconfirmed close", async () => {
    vi.mocked(executeOwnedScript).mockImplementation(({ record }) =>
      Promise.resolve(cast<never>({ ...record, closeout: "pending" })),
    );
    await execute(recordOf());
    expect(removeScriptResources).not.toHaveBeenCalled();
  });

  it.each([
    [
      { failure: null },
      { status: "succeeded", error: null, cancellation: "none" },
    ],
    [
      { failure: "cancelled" },
      {
        status: "cancelled",
        error: "plan_script_cancelled",
        cancellation: "confirmed",
      },
    ],
    [
      { failure: "cancelled", closeout: "pending" },
      { status: "cancelled", cancellation: "requested" },
    ],
    [{ failure: "exit" }, { status: "failed", error: "plan_script_exit" }],
    [
      { failure: null, closeout: "failed" },
      { status: "failed", error: "plan_script_cleanup" },
    ],
  ])("maps the record %j to a result", async (overrides, expected) => {
    vi.mocked(executeOwnedScript).mockImplementation(({ record }) =>
      Promise.resolve(
        cast<never>({
          ...record,
          closeout: "confirmed",
          ...overrides,
        }),
      ),
    );
    await expect(execute(recordOf())).resolves.toMatchObject(expected);
  });

  it("has no output for a script without outputs", async () => {
    const result = await execute(recordOf(), { script: scriptOf([]) });
    expect(result.output).toBeNull();
  });
});

describe("AgentPlanScriptRunner.run refusals", () => {
  function fail(error: unknown): void {
    vi.mocked(executeOwnedScript).mockRejectedValue(error);
  }

  it("fails without a record when preparation fails", async () => {
    vi.mocked(planStackScriptInput).mockRejectedValue(new Error("boom"));
    await expect(execute(recordOf())).resolves.toEqual({
      status: "failed",
      error: "plan_script_spawn",
    });
    expect(settleUnstartedScript).not.toHaveBeenCalled();
  });

  it("names an engine error by its code", async () => {
    vi.mocked(planStackScriptInput).mockRejectedValue(
      new AgentError("plan_context_changed"),
    );
    await expect(execute(recordOf())).resolves.toMatchObject({
      error: "plan_context_changed",
    });
  });

  it("settles an unstarted script after a failure", async () => {
    const settled = recordOf({ closeout: "confirmed" });
    vi.mocked(settleUnstartedScript).mockResolvedValue(settled as never);
    fail(new Error("spawn"));
    await expect(execute(recordOf())).resolves.toMatchObject({
      status: "failed",
      error: "plan_script_spawn",
      script: settled,
    });
  });

  it("reports a failed cleanup", async () => {
    vi.mocked(executeOwnedScript).mockImplementation(({ record }) => {
      Object.assign(record, { closeout: "failed" });
      return Promise.reject(new Error("spawn"));
    });
    await expect(execute(recordOf())).resolves.toMatchObject({
      status: "failed",
      error: "plan_script_cleanup",
    });
    expect(settleUnstartedScript).not.toHaveBeenCalled();
  });

  it.each([
    ["a pending settle", () => Promise.resolve(recordOf())],
    ["a failing settle", () => Promise.reject(new Error("x"))],
  ])("fails the cleanup after %s", async (label, settle) => {
    vi.mocked(settleUnstartedScript).mockImplementation(settle as never);
    fail(new Error("spawn"));
    const result = await execute(recordOf());
    expect(result).toMatchObject({
      status: "failed",
      error: "plan_script_cleanup",
      script: { closeout: "failed", failure: "cleanup" },
    });
  });

  it("keeps an earlier failure of the record", async () => {
    vi.mocked(settleUnstartedScript).mockRejectedValue(new Error("x"));
    fail(new Error("spawn"));
    const result = await execute(recordOf({ failure: "exit" }));
    expect(result.script).toMatchObject({ failure: "exit" });
  });

  describe("with a settled record", () => {
    beforeEach(() => {
      vi.mocked(settleUnstartedScript).mockResolvedValue(
        recordOf({ closeout: "confirmed" }) as never,
      );
    });

    it("pauses on a pause error", async () => {
      fail(new AgentPlanPausedError());
      await expect(execute(recordOf())).resolves.toMatchObject({
        status: "paused",
      });
    });

    it("pauses when the signal carries a pause", async () => {
      const controller = new AbortController();
      controller.abort(new AgentPlanPausedError());
      fail(new Error("spawn"));
      await expect(
        execute(recordOf(), { signal: controller.signal }),
      ).resolves.toMatchObject({ status: "paused" });
    });

    it("cancels when the signal was aborted", async () => {
      const controller = new AbortController();
      controller.abort();
      fail(new Error("spawn"));
      await expect(
        execute(recordOf(), { signal: controller.signal }),
      ).resolves.toMatchObject({
        status: "cancelled",
        cancellation: "not_started",
      });
    });
  });
});
