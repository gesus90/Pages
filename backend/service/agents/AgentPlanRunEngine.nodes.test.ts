import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  cast,
  engineOf,
  engineSpies,
  pump,
  resetEngineMocks,
  scenario,
  startRun,
  viewOf,
} from "./AgentPlanRunEngineTestFixture";
import { AgentError } from "@/backend/error/AgentErrors";
import {
  logCaughtError,
  logDiagnostic,
  logEvent,
  withLogContext,
} from "@/backend/logging/Logger";
import { isPlanWriterWaitActive } from "@/definition/AgentPlanRunState";
import { completePlanDrain } from "./AgentPlanDrain";
import { closeIdlePlanGroups } from "./AgentPlanGroupCloseout";
import { runPlanInstruction } from "./AgentPlanInstructionControl";
import { planNodeOutcome } from "./AgentPlanNodeOutcome";
import { planNodeStop } from "./AgentPlanBlockerRules";
import type { AgentPlanRunEngine } from "./AgentPlanRunEngine";
import {
  acquirePlanWriters,
  finalizeScheduledPlanRun,
} from "./AgentPlanRunLifecycle";
import {
  canFinalize,
  canSchedule,
  countRunningPlanRequests,
  isRequestStep,
  patchStep,
  readySteps,
  updateBlocked,
} from "./AgentPlanRunState";
import { settlePlanRun } from "./AgentPlanRunSettle";
import { savePlanSession } from "./AgentPlanSessionPersistence";
import { completedPlanWorkCheckpoint } from "./AgentPlanWorkDispatch";
import {
  isStaleStart,
  settleEventPrompt,
  settlePlanBranching,
  startedStep,
} from "./branching/AgentPlanBranchSettle";
import type { Dictionary } from "./AgentPlanRunEngineTestFixture";

beforeEach(resetEngineMocks);

async function dispatch(
  outcome: unknown,
  options: { view?: Dictionary; engine?: AgentPlanRunEngine } = {},
): Promise<{
  readonly engine: AgentPlanRunEngine;
  readonly active: Dictionary;
}> {
  if (options.view) scenario.view = options.view;
  const engine = options.engine ?? engineOf();
  const active = await startRun(engine);
  vi.mocked(canSchedule).mockReturnValue(true);
  vi.mocked(readySteps).mockReturnValueOnce([{ id: "n" }] as never);
  if (outcome instanceof Error)
    vi.mocked(planNodeOutcome).mockRejectedValue(outcome);
  else vi.mocked(planNodeOutcome).mockResolvedValue(outcome as never);
  await pump(engine);
  await vi.waitFor(() =>
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "agent.step.started" }),
    ),
  );
  await Promise.all([...(active.executions as Set<Promise<void>>)]);
  return { engine, active };
}

describe("scheduling", () => {
  it("settles runs and closes idle groups", async () => {
    const engine = engineOf();
    await startRun(engine);
    vi.mocked(settlePlanRun).mockReturnValueOnce(true).mockReturnValue(false);
    await pump(engine);
    expect(scenario.dependencies.runs.update).toHaveBeenCalledWith(
      scenario.view,
    );
    const options = vi.mocked(closeIdlePlanGroups).mock.calls[0]?.[1];
    expect(options?.steps).toBe("steps");
  });

  it("skips a run whose writers could not be reserved", async () => {
    const engine = engineOf();
    await startRun(engine);
    vi.mocked(canSchedule).mockReturnValue(true);
    vi.mocked(acquirePlanWriters).mockResolvedValue(false);
    vi.mocked(updateBlocked).mockClear();
    await pump(engine);
    expect(updateBlocked).not.toHaveBeenCalled();
  });

  it("persists a branching decision and dispatches the ready steps", async () => {
    const engine = engineOf();
    const active = await startRun(engine);
    vi.mocked(canSchedule).mockReturnValue(true);
    vi.mocked(settlePlanBranching).mockReturnValue(true);
    vi.mocked(readySteps).mockReturnValueOnce([{ id: "n" }] as never);
    vi.mocked(startedStep).mockReturnValue(cast<never>({ started: true }));
    vi.mocked(isRequestStep).mockReturnValue(false);
    (active.view as Dictionary).steps = [
      { id: "n", session: { attemptId: "a1" } },
    ];
    await pump(engine);
    expect(updateBlocked).toHaveBeenCalled();
    expect(patchStep).toHaveBeenCalledWith(active, "n", { started: true });
    expect((active.dispatched as Set<string>).has("n")).toBe(false);
    await vi.waitFor(() => expect(planNodeOutcome).toHaveBeenCalled());
    expect(vi.mocked(withLogContext).mock.calls.at(-1)?.[0]).toMatchObject({
      attemptId: "a1",
      stepId: "n",
    });
  });

  it("names the attempt of a remote execution, or none", async () => {
    const engine = engineOf();
    const active = await startRun(engine);
    vi.mocked(canSchedule).mockReturnValue(true);
    vi.mocked(readySteps).mockReturnValueOnce([{ id: "n" }] as never);
    (active.view as Dictionary).steps = [
      { id: "n", execution: { attemptId: "e1" } },
    ];
    await pump(engine);
    expect(vi.mocked(withLogContext).mock.calls.at(-1)?.[0]).toMatchObject({
      attemptId: "e1",
    });
    (active.view as Dictionary).steps = [];
    vi.mocked(readySteps).mockReturnValueOnce([{ id: "n" }] as never);
    await pump(engine);
    expect(vi.mocked(withLogContext).mock.calls.at(-1)?.[0]).not.toHaveProperty(
      "attemptId",
    );
  });
});

describe("scheduling limits", () => {
  it("holds back requests beyond the capacity of two", async () => {
    const engine = engineOf();
    await startRun(engine);
    vi.mocked(canSchedule).mockReturnValue(true);
    vi.mocked(readySteps).mockReturnValueOnce([{ id: "n" }] as never);
    vi.mocked(isRequestStep).mockReturnValue(true);
    vi.mocked(countRunningPlanRequests).mockReturnValue(2);
    vi.mocked(patchStep).mockClear();
    await pump(engine);
    expect(patchStep).not.toHaveBeenCalled();
    vi.mocked(countRunningPlanRequests).mockReturnValue(1);
    vi.mocked(readySteps).mockReturnValueOnce([{ id: "n" }] as never);
    await pump(engine);
    expect(patchStep).toHaveBeenCalled();
  });

  it("finalizes a finished run", async () => {
    const engine = engineOf();
    await startRun(engine);
    vi.mocked(canFinalize).mockReturnValue(true);
    await pump(engine);
    expect(finalizeScheduledPlanRun).toHaveBeenCalled();
    expect(engine.isActive("run")).toBe(false);
  });

  it("wakes up again while a writer wait is active", async () => {
    vi.useFakeTimers();
    try {
      const engine = engineOf();
      await startRun(engine);
      vi.mocked(isPlanWriterWaitActive).mockReturnValue(true);
      await pump(engine);
      await pump(engine);
      const before = vi.mocked(completePlanDrain).mock.calls.length;
      await vi.advanceTimersByTimeAsync(1000);
      expect(vi.mocked(completePlanDrain).mock.calls.length).toBeGreaterThan(
        before,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("logs a failing scheduled pump", async () => {
    const engine = engineOf();
    await startRun(engine);
    vi.mocked(completePlanDrain).mockRejectedValue(new Error("pump"));
    await engine.resetLogical("run", async () => scenario.view as never);
    await vi.waitFor(() => expect(logCaughtError).toHaveBeenCalled());
  });
});

describe("node execution", () => {
  it("records a successful node with its checkpoint", async () => {
    const archive = { complete: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(completedPlanWorkCheckpoint).mockReturnValue(
      "checkpoint" as never,
    );
    const engine = engineOf({ archive });
    const { active } = await dispatch({ status: "succeeded" }, { engine });
    expect(scenario.dependencies.runs.update).toHaveBeenCalledWith(
      active.view,
      "checkpoint",
    );
    expect(settleEventPrompt).toHaveBeenCalledWith(active, "n");
    expect(archive.complete).toHaveBeenCalledWith(active.view, active.snapshot);
    const completed = vi
      .mocked(logEvent)
      .mock.calls.find(([entry]) => entry.event === "agent.step.completed");
    expect(completed?.[0]).toMatchObject({
      level: "info",
      metadata: { status: "succeeded", queries: 1 },
    });
  });

  it("stops a failed node by the blocker rules without an archive", async () => {
    vi.mocked(planNodeStop).mockReturnValue("stop" as never);
    await dispatch({ status: "failed", error: "boom" });
    expect(patchStep).toHaveBeenLastCalledWith(
      expect.anything(),
      "n",
      expect.objectContaining({ failureStop: "stop" }),
    );
    expect(settleEventPrompt).not.toHaveBeenCalled();
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ level: "error" }),
    );
  });

  it("does not settle the event prompt of a paused node", async () => {
    await dispatch({ status: "paused" });
    expect(settleEventPrompt).not.toHaveBeenCalled();
  });

  it("turns an unexpected failure into a failed node", async () => {
    await dispatch(new Error("unexpected"));
    expect(patchStep).toHaveBeenLastCalledWith(
      expect.anything(),
      "n",
      expect.objectContaining({ status: "failed", error: "plan_step_failed" }),
    );
    vi.mocked(patchStep).mockClear();
    await dispatch(new AgentError("plan_access_denied"));
    expect(patchStep).toHaveBeenLastCalledWith(
      expect.anything(),
      "n",
      expect.objectContaining({ error: "plan_access_denied" }),
    );
  });
});

describe("node results that no longer apply", () => {
  it("drops the result of a stopped run", async () => {
    await dispatch(
      { status: "succeeded" },
      { view: viewOf({ stopRequested: true }) },
    );
    expect(patchStep).not.toHaveBeenCalledWith(
      expect.anything(),
      "n",
      expect.objectContaining({ status: "succeeded" }),
    );
  });

  it("drops the result of a node detached from the runner", async () => {
    const { AgentPlanRunnerDetachedError } =
      await import("./AgentPlanRunnerDetach");
    const engine = engineOf();
    const active = await startRun(engine);
    vi.mocked(canSchedule).mockReturnValue(true);
    vi.mocked(readySteps).mockReturnValueOnce([{ id: "n" }] as never);
    vi.mocked(planNodeOutcome).mockImplementation((async (
      running: unknown,
      node: unknown,
      controller: AbortController,
    ) => {
      controller.abort(new AgentPlanRunnerDetachedError());
      return { status: "succeeded" };
    }) as never);
    await pump(engine);
    await Promise.all([...(active.executions as Set<Promise<void>>)]);
    expect(scenario.dependencies.runs.update).not.toHaveBeenCalledWith(
      expect.anything(),
      undefined,
    );
    expect(logEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ event: "agent.step.completed" }),
    );
  });

  it("drops the result of a start that was replaced", async () => {
    vi.mocked(isStaleStart).mockReturnValue(true);
    await dispatch({ status: "succeeded" });
    expect(settleEventPrompt).not.toHaveBeenCalled();
  });

  it("cancels a paused node whose run was stopped meanwhile", async () => {
    const reads = [false, false, true];
    const stopping = viewOf();
    Object.defineProperty(stopping, "stopRequested", {
      get: () => reads.shift() ?? true,
    });
    await dispatch({ status: "paused" }, { view: stopping });
    expect(patchStep).toHaveBeenLastCalledWith(
      expect.anything(),
      "n",
      expect.objectContaining({
        status: "cancelled",
        cancellation: "not_started",
      }),
    );
  });

  it("restores the view when the progress cannot be saved", async () => {
    const engine = engineOf();
    const active = await startRun(engine);
    const original = active.view;
    vi.mocked(canSchedule).mockReturnValue(true);
    vi.mocked(readySteps).mockReturnValueOnce([{ id: "n" }] as never);
    const controller = new AbortController();
    scenario.dependencies.runs.update
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error("db"));
    (active.controllers as Map<string, AbortController>).set(
      "other",
      controller,
    );
    await pump(engine);
    await Promise.all([...(active.executions as Set<Promise<void>>)]);
    await vi.waitFor(() => expect(logDiagnostic).toHaveBeenCalled());
    expect(active.view).toBe(original);
    expect(active.hasPersistenceFailure).toBe(true);
    expect(controller.signal.aborted).toBe(true);
  });

  it("hands the session store and instructions to the node outcome", async () => {
    await dispatch({ status: "succeeded" });
    const options = vi.mocked(planNodeOutcome).mock.calls[0]?.[3];
    await options?.saveSession("session" as never);
    expect(savePlanSession).toHaveBeenCalledWith(
      expect.anything(),
      "n",
      "session",
      expect.objectContaining({ runs: scenario.dependencies.runs }),
    );
    vi.mocked(runPlanInstruction).mockReturnValue(
      Promise.resolve("turn") as never,
    );
    await expect(options?.instruction("work" as never)).resolves.toBe("turn");
    expect(options?.nodes).toBeDefined();
    expect(engineSpies.loopArguments[0]?.[1]).toEqual({
      scripts: "scripts",
      decisions: "decisions",
    });
  });
});
