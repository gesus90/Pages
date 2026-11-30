import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";
import { AgentPlanPausedError } from "@/backend/error/AgentPlanPausedError";

import {
  usesImmediateCodexPause,
  waitForCodexResume,
} from "./AgentPlanImmediatePause";
import {
  dispatchPlanLocalNode,
  dispatchPlanLoop,
} from "./AgentPlanNodeDispatch";
import { planNodeOutcome } from "./AgentPlanNodeOutcome";
import { planPauseGate } from "./AgentPlanPauseGate";
import { dispatchRemoteStepWithRetry } from "./AgentPlanRemoteRetry";
import {
  guardPlanWorkDispatch,
  settlePlanWorkResult,
} from "./AgentPlanWorkDispatch";
import { eventStart } from "./branching/AgentPlanBranchSettle";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentPlanImmediatePause", () => ({
  usesImmediateCodexPause: vi.fn(),
  waitForCodexResume: vi.fn(),
}));
vi.mock("./AgentPlanPauseGate", () => ({ planPauseGate: vi.fn() }));
vi.mock("./AgentPlanRemoteRetry", () => ({
  dispatchRemoteStepWithRetry: vi.fn(),
}));
vi.mock("./AgentPlanNodeDispatch", () => ({
  dispatchPlanLocalNode: vi.fn(),
  dispatchPlanLoop: vi.fn(),
}));
vi.mock("./branching/AgentPlanBranchSettle", () => ({ eventStart: vi.fn() }));
vi.mock("./AgentPlanWorkDispatch", () => ({
  guardPlanWorkDispatch: vi.fn(),
  settlePlanWorkResult: vi.fn(),
}));

function activeOf(overrides: Record<string, unknown> = {}): never {
  return stubOf({
    view: {
      id: "run-1",
      status: "running",
      steps: [],
      ...(overrides.view as object),
    },
    snapshot: { steps: [], ...(overrides.snapshot as object) },
    dispatched: new Set<string>(),
  });
}

function inputOf(overrides: Record<string, unknown> = {}): never {
  return stubOf({
    dependencies: {
      runs: {},
      workGate: "gate",
      steps: { run: vi.fn().mockResolvedValue({ status: "succeeded" }) },
      start: { control: vi.fn() },
      ...overrides,
    },
    nodes: "nodes",
    instruction: vi.fn().mockResolvedValue("turn"),
    saveSession: vi.fn(),
  });
}

interface RunOptions {
  readonly eventStart: boolean;
  readonly waitUntilResumed?: () => void;
  readonly awaitDispatch: () => void;
  readonly claimStart: () => void;
  readonly runInstruction: (work: object) => Promise<unknown>;
  readonly save: (session: object) => Promise<void>;
  readonly settle: (result: object) => Promise<unknown>;
}

const node = stubOf({ id: "n1", type: "agent" });
const loopNode = stubOf({ id: "n1", type: "loop" });

function controllerOf(aborted = false): AbortController {
  const controller = new AbortController();
  if (aborted) controller.abort();
  return controller;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(planPauseGate).mockReturnValue(stubOf({ wait: vi.fn() }));
  vi.mocked(settlePlanWorkResult).mockImplementation(
    async (...[, , , result]) => result,
  );
  vi.mocked(eventStart).mockReturnValue(stubOf({ eventStart: true }));
});

describe("planNodeOutcome preparation and remote", () => {
  it("fails a node or group whose preparation failed", async () => {
    const own = activeOf({ snapshot: { preparationFailures: { n1: "own" } } });
    expect(await planNodeOutcome(own, node, controllerOf(), inputOf())).toEqual(
      {
        status: "failed",
        error: "own",
      },
    );
    const group = activeOf({
      snapshot: {
        steps: [{ step: { id: "n1" }, groupId: "g" }],
        preparationFailures: { g: "grouped" },
      },
    });
    expect(
      await planNodeOutcome(group, node, controllerOf(), inputOf()),
    ).toEqual({ status: "failed", error: "grouped" });
  });

  it("does not fail without a recorded failure", async () => {
    const withGroup = activeOf({
      snapshot: {
        steps: [{ step: { id: "n1" }, groupId: "g" }],
        preparationFailures: {},
      },
    });
    vi.mocked(dispatchPlanLocalNode).mockReturnValue(stubOf({ status: "x" }));
    expect(
      await planNodeOutcome(withGroup, node, controllerOf(), inputOf()),
    ).toEqual({ status: "x" });
    const plainGroup = activeOf({
      snapshot: { steps: [{ step: { id: "n1" }, groupId: "g" }] },
    });
    expect(
      await planNodeOutcome(plainGroup, node, controllerOf(), inputOf()),
    ).toEqual({ status: "x" });
  });

  it("guards dispatch of new work only", async () => {
    vi.mocked(dispatchPlanLocalNode).mockReturnValue(stubOf({ status: "x" }));
    await planNodeOutcome(activeOf(), node, controllerOf(), inputOf());
    expect(guardPlanWorkDispatch).toHaveBeenCalledTimes(1);
    const reattached = activeOf({
      view: { steps: [{ id: "n1", session: { instanceId: "i" } }] },
    });
    await planNodeOutcome(
      reattached,
      node,
      controllerOf(),
      inputOf({ localSessions: { has: () => true, hasRun: () => false } }),
    );
    const restoredLoop = activeOf();
    await planNodeOutcome(
      restoredLoop,
      loopNode,
      controllerOf(),
      inputOf({ localSessions: { has: () => false, hasRun: () => true } }),
    );
    expect(guardPlanWorkDispatch).toHaveBeenCalledTimes(1);
  });

  it("does not treat a session of another process as reattaching", async () => {
    vi.mocked(dispatchPlanLocalNode).mockReturnValue(stubOf({ status: "x" }));
    const active = activeOf({
      view: {
        steps: [{ id: "n1", session: { instanceId: "i" } }, { id: "other" }],
      },
    });
    await planNodeOutcome(
      active,
      node,
      controllerOf(),
      inputOf({ localSessions: { has: () => false, hasRun: () => false } }),
    );
    expect(guardPlanWorkDispatch).toHaveBeenCalledTimes(1);
  });
});

describe("planNodeOutcome remote steps", () => {
  it("observes a restored remote step", async () => {
    const remote = { step: { id: "n1" } };
    const observe = vi.fn().mockResolvedValue({ status: "observed" });
    const active = activeOf({
      view: { steps: [{ id: "n1", remote: {} }] },
      snapshot: { remoteSteps: [remote] },
    });
    expect(
      await planNodeOutcome(
        active,
        node,
        controllerOf(),
        inputOf({ remoteExecution: { observe } }),
      ),
    ).toEqual({ status: "observed" });
    expect(guardPlanWorkDispatch).not.toHaveBeenCalled();
    expect(observe).toHaveBeenCalledWith(
      expect.anything(),
      remote,
      expect.any(AbortSignal),
    );
  });

  it("dispatches to a remote retry when one exists", async () => {
    vi.mocked(dispatchRemoteStepWithRetry).mockReturnValue(
      Promise.resolve({ status: "remote" }) as never,
    );
    const remoteExecution = {};
    expect(
      await planNodeOutcome(
        activeOf(),
        node,
        controllerOf(),
        inputOf({ remoteExecution }),
      ),
    ).toEqual({ status: "remote" });
    const options = vi.mocked(dispatchRemoteStepWithRetry).mock.calls[0]?.[0];
    expect(options?.service).toBe(remoteExecution);
    await options?.settle?.(stubOf({ status: "s" }));
    expect(settlePlanWorkResult).toHaveBeenCalled();
  });

  it("dispatches without remote execution", async () => {
    vi.mocked(dispatchRemoteStepWithRetry).mockReturnValue(undefined as never);
    vi.mocked(dispatchPlanLocalNode).mockReturnValue(
      Promise.resolve({ status: "local" }) as never,
    );
    expect(
      await planNodeOutcome(activeOf(), node, controllerOf(), inputOf()),
    ).toEqual({ status: "local" });
    expect(
      vi.mocked(dispatchRemoteStepWithRetry).mock.calls[0]?.[0],
    ).toBeUndefined();
  });

  it("falls through a restored remote step without remote execution", async () => {
    const active = activeOf({
      view: { steps: [{ id: "n1", remote: {} }] },
      snapshot: { remoteSteps: [{ step: { id: "n1" } }] },
    });
    vi.mocked(dispatchPlanLocalNode).mockReturnValue(stubOf({ status: "x" }));
    expect(
      await planNodeOutcome(active, node, controllerOf(), inputOf()),
    ).toEqual({ status: "x" });
  });

  it("ignores a remote record without a snapshot entry", async () => {
    const active = activeOf({ view: { steps: [{ id: "n1" }] } });
    vi.mocked(dispatchPlanLocalNode).mockReturnValue(stubOf({ status: "x" }));
    await planNodeOutcome(active, node, controllerOf(), inputOf());
    expect(guardPlanWorkDispatch).toHaveBeenCalled();
  });
});

describe("planNodeOutcome steps", () => {
  const stepActive = (overrides: Record<string, unknown> = {}): never =>
    activeOf({ snapshot: { steps: [{ step: { id: "n1" } }] }, ...overrides });

  it("cancels a step that was stopped before it started", async () => {
    expect(
      await planNodeOutcome(
        stepActive({ view: { stopRequested: true } }),
        node,
        controllerOf(),
        inputOf(),
      ),
    ).toEqual({ status: "cancelled", cancellation: "not_started" });
    expect(
      await planNodeOutcome(stepActive(), node, controllerOf(true), inputOf()),
    ).toEqual({ status: "cancelled", cancellation: "not_started" });
  });

  it("runs a step with its callbacks", async () => {
    vi.mocked(usesImmediateCodexPause).mockReturnValue(true);
    const input = inputOf() as unknown as {
      dependencies: { steps: { run: ReturnType<typeof vi.fn> } };
      instruction: ReturnType<typeof vi.fn>;
      saveSession: ReturnType<typeof vi.fn>;
    };
    const active = stepActive();
    const controller = controllerOf();
    expect(
      await planNodeOutcome(active, node, controller, input as never),
    ).toEqual({ status: "succeeded" });
    const options = input.dependencies.steps.run.mock
      .calls[0]?.[3] as RunOptions;
    expect(options.eventStart).toBe(true);
    options.waitUntilResumed?.();
    expect(waitForCodexResume).toHaveBeenCalled();
    const getView = vi.mocked(waitForCodexResume).mock.calls[0]?.[0];
    expect(getView?.()).toBe((active as unknown as { view: unknown }).view);
    (active as unknown as { dispatched: Set<string> }).dispatched.add("n1");
    options.awaitDispatch();
    expect(
      (active as unknown as { dispatched: Set<string> }).dispatched.has("n1"),
    ).toBe(false);
    options.claimStart();
    options.claimStart();
    expect(
      (active as unknown as { dispatched: Set<string> }).dispatched.has("n1"),
    ).toBe(true);
    await options.runInstruction({ work: 1 });
    expect(input.instruction).toHaveBeenCalledWith({ work: 1 });
    await options.save({ s: 1 });
    expect(input.saveSession).toHaveBeenCalledWith({ s: 1 });
    await options.settle({ status: "s" });
    expect(settlePlanWorkResult).toHaveBeenCalled();
  });

  it("runs without immediate pause and refuses a start while paused", async () => {
    vi.mocked(usesImmediateCodexPause).mockReturnValue(false);
    const input = inputOf() as unknown as {
      dependencies: { steps: { run: ReturnType<typeof vi.fn> } };
    };
    const active = stepActive({ view: { status: "paused" } });
    await planNodeOutcome(active, node, controllerOf(), input as never);
    const options = input.dependencies.steps.run.mock
      .calls[0]?.[3] as RunOptions;
    expect(options.waitUntilResumed).toBeUndefined();
    expect(() => options.claimStart()).toThrow(AgentPlanPausedError);
  });

  it("runs a reattaching step even when stop was requested", async () => {
    vi.mocked(usesImmediateCodexPause).mockReturnValue(false);
    const active = stepActive({
      view: {
        stopRequested: true,
        steps: [{ id: "n1", session: { instanceId: "i" } }],
      },
    });
    const input = inputOf({
      localSessions: { has: () => true, hasRun: () => false },
      steps: { run: vi.fn().mockResolvedValue({ status: "ran" }) },
    });
    expect(await planNodeOutcome(active, node, controllerOf(), input)).toEqual({
      status: "ran",
    });
  });
});

describe("planNodeOutcome control nodes", () => {
  it("runs a control node", async () => {
    const input = inputOf();
    const active = activeOf();
    expect(await planNodeOutcome(active, node, controllerOf(), input)).toEqual({
      status: "succeeded",
      output: null,
      error: null,
    });
    expect(
      (active as unknown as { dispatched: Set<string> }).dispatched.has("n1"),
    ).toBe(true);
  });

  it("dispatches loops, restored or new", async () => {
    vi.mocked(dispatchPlanLoop).mockResolvedValue(stubOf({ status: "loop" }));
    expect(
      await planNodeOutcome(activeOf(), loopNode, controllerOf(), inputOf()),
    ).toEqual({ status: "loop" });
    expect(
      await planNodeOutcome(
        activeOf(),
        loopNode,
        controllerOf(true),
        inputOf({ localSessions: { has: () => false, hasRun: () => true } }),
      ),
    ).toEqual({ status: "loop" });
  });

  it("maps cancellation, pause and failures", async () => {
    expect(
      await planNodeOutcome(
        activeOf({ view: { stopRequested: true } }),
        node,
        controllerOf(),
        inputOf(),
      ),
    ).toEqual({ status: "cancelled", cancellation: "not_started" });
    expect(
      await planNodeOutcome(
        activeOf({ view: { status: "paused" } }),
        node,
        controllerOf(),
        inputOf(),
      ),
    ).toEqual({ status: "paused" });
    const failing = (error: unknown): never =>
      inputOf({
        start: { control: vi.fn().mockRejectedValue(error) },
      });
    expect(
      await planNodeOutcome(
        activeOf(),
        node,
        controllerOf(),
        failing(new AgentError("plan_closeout_failed")),
      ),
    ).toEqual({ status: "failed", error: "plan_closeout_failed" });
    expect(
      await planNodeOutcome(
        activeOf(),
        node,
        controllerOf(),
        failing(new AgentExecutionError("timeout")),
      ),
    ).toEqual({ status: "failed", error: "timeout" });
    expect(
      await planNodeOutcome(
        activeOf(),
        node,
        controllerOf(),
        failing(new AgentPlanCancelledError()),
      ),
    ).toEqual({ status: "cancelled", cancellation: "not_started" });
    expect(
      await planNodeOutcome(
        activeOf(),
        node,
        controllerOf(),
        failing(new Error("x")),
      ),
    ).toEqual({ status: "failed", error: "plan_step_failed" });
  });
});
