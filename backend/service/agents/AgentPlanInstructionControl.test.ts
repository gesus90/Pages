import { describe, expect, it, vi } from "vitest";

import { AgentPlanPausedError } from "@/backend/error/AgentPlanPausedError";
import { SerialQueue } from "@/backend/concurrency/SerialQueue";
import { emptyAgentPlan } from "@/definition/AgentPlan";

import {
  restorePlanInstruction,
  runPlanInstruction,
} from "./AgentPlanInstructionControl";

import type { PlanSessionTurn } from "@/backend/agents/AgentPlanExecution";
import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { PlanInstructionControl } from "./AgentPlanInstructionControl";
import type { ActivePlanRun } from "./AgentPlanRunState";

function stepResult(
  id: string,
  status: AgentPlanStepResult["status"],
): AgentPlanStepResult {
  return {
    id,
    name: id,
    status,
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
  };
}

function activeFixture(overrides: Partial<AgentPlanRun> = {}): ActivePlanRun {
  return {
    groupCloseout: "open",
    hasPersistenceFailure: false,
    view: {
      id: "run",
      planId: "plan",
      planName: "Plan",
      planRevision: 1,
      userId: "owner",
      startedAt: "2026-01-01T00:00:00.000Z",
      status: "running",
      stopRequested: false,
      steps: [stepResult("waiting", "waiting"), stepResult("live", "running")],
      ...overrides,
    },
    snapshot: {
      plan: {
        ...emptyAgentPlan(),
        id: "plan",
        ownerId: "owner",
        projectId: "project",
        revision: 1,
      },
      steps: [],
    },
    dispatched: new Set(),
    controllers: new Map(),
    executions: new Set(),
  };
}

function turn(overrides: Partial<PlanSessionTurn> = {}): PlanSessionTurn {
  return {
    output: "done",
    sessionId: "session",
    failure: null,
    errorCode: null,
    endedAt: "2026-01-01T00:00:01.000Z",
    permissionDenials: 0,
    effective: {},
    events: [],
    ...overrides,
  };
}

function persistenceFixture(update = vi.fn(async () => {})): {
  writes: SerialQueue;
  runs: { update: typeof update };
  settled: ReturnType<typeof vi.fn<() => Promise<void>>>;
} {
  return {
    writes: new SerialQueue(),
    runs: { update },
    settled: vi.fn(async () => {}),
  };
}

describe("runPlanInstruction", () => {
  it("registers the controller while the work runs and removes it afterwards", async () => {
    const active = activeFixture();
    const persistence = persistenceFixture();
    let seen: PlanInstructionControl | null = null;
    const result = await runPlanInstruction(
      active,
      persistence,
      async (control) => {
        seen = control;
        expect(active.controllers.size).toBe(1);
        control.claimStart();
        control.claimStart();
        expect(active.dispatched.size).toBe(1);
        return turn();
      },
    );
    expect(result.output).toBe("done");
    expect(seen).not.toBeNull();
    expect(active.controllers.size).toBe(0);
    expect(active.dispatched.size).toBe(0);
    expect(persistence.runs.update).not.toHaveBeenCalled();
    expect(persistence.settled).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "not running", overrides: { status: "paused" as const } },
    { name: "stopping", overrides: { stopRequested: true } },
  ])("refuses a run that is $name", async ({ overrides }) => {
    const active = activeFixture(overrides);
    const work = vi.fn(async () => turn());
    await expect(
      runPlanInstruction(active, persistenceFixture(), work),
    ).rejects.toMatchObject({ code: "plan_run_unavailable" });
    expect(work).not.toHaveBeenCalled();
  });

  it("refuses to claim the start of a run that no longer runs", async () => {
    const active = activeFixture();
    await expect(
      runPlanInstruction(active, persistenceFixture(), async (control) => {
        active.view = { ...active.view, status: "paused" };
        control.claimStart();
        return turn();
      }),
    ).rejects.toBeInstanceOf(AgentPlanPausedError);
    expect(active.dispatched.size).toBe(0);
  });

  it.each([
    { name: "a failure", failed: turn({ failure: "failed" }) },
    { name: "an error code", failed: turn({ errorCode: "plan_step_failed" }) },
  ])("pauses the run after a turn with $name", async ({ failed }) => {
    const active = activeFixture();
    const persistence = persistenceFixture();
    await runPlanInstruction(active, persistence, async () => failed);
    expect(active.view.status).toBe("pausing");
    expect(active.view.controlError).toBe("plan_step_failed");
    expect(active.view.steps.map((step) => step.status)).toEqual([
      "paused",
      "running",
    ]);
    expect(persistence.runs.update).toHaveBeenCalledWith(active.view);
  });

  it("keeps the run of a stopped plan unchanged when its turn fails", async () => {
    const active = activeFixture();
    const persistence = persistenceFixture();
    await runPlanInstruction(active, persistence, async () => {
      active.view = { ...active.view, stopRequested: true };
      return turn({ failure: "cancelled" });
    });
    expect(active.view.status).toBe("running");
    expect(persistence.runs.update).toHaveBeenCalledTimes(1);
  });
});

describe("runPlanInstruction with a throwing turn", () => {
  it("persists the failure of a dispatched turn that throws", async () => {
    const active = activeFixture();
    const persistence = persistenceFixture();
    await expect(
      runPlanInstruction(active, persistence, async (control) => {
        control.claimStart();
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(active.view.status).toBe("pausing");
    expect(persistence.runs.update).toHaveBeenCalledTimes(1);
  });

  it("does not persist when a turn that was never dispatched throws", async () => {
    const active = activeFixture();
    const persistence = persistenceFixture();
    await expect(
      runPlanInstruction(active, persistence, async () => {
        throw new Error("early");
      }),
    ).rejects.toThrow("early");
    expect(persistence.runs.update).not.toHaveBeenCalled();
  });

  it("does not persist when a dispatched turn throws after a stop", async () => {
    const active = activeFixture();
    const persistence = persistenceFixture();
    await expect(
      runPlanInstruction(active, persistence, async (control) => {
        control.claimStart();
        active.view = { ...active.view, stopRequested: true };
        throw new Error("stopped");
      }),
    ).rejects.toThrow("stopped");
    expect(persistence.runs.update).not.toHaveBeenCalled();
  });

  it("marks the persistence failure and rethrows the repository error", async () => {
    const active = activeFixture();
    const persistence = persistenceFixture(
      vi.fn(async () => {
        throw new Error("write failed");
      }),
    );
    await expect(
      runPlanInstruction(active, persistence, async () =>
        turn({ failure: "failed" }),
      ),
    ).rejects.toThrow("write failed");
    expect(active.hasPersistenceFailure).toBe(true);
    expect(persistence.settled).toHaveBeenCalledTimes(1);
  });
});

describe("restorePlanInstruction", () => {
  it("tracks the pending turn and releases it afterwards", async () => {
    const active = activeFixture();
    const persistence = persistenceFixture();
    const pending = Promise.resolve(turn());
    const restoring = restorePlanInstruction(active, persistence, {
      instanceId: "instance",
      pending,
    });
    expect(active.dispatched.has("instruction/instance")).toBe(true);
    expect(active.controllers.has("instruction/instance")).toBe(true);
    await restoring;
    expect(active.dispatched.size).toBe(0);
    expect(active.controllers.size).toBe(0);
    expect(persistence.runs.update).not.toHaveBeenCalled();
    expect(persistence.settled).toHaveBeenCalledTimes(1);
  });

  it("pauses the run after a failed pending turn", async () => {
    const active = activeFixture();
    const persistence = persistenceFixture();
    await restorePlanInstruction(active, persistence, {
      instanceId: "instance",
      pending: Promise.resolve(turn({ failure: "timeout" })),
    });
    expect(active.view.status).toBe("pausing");
    expect(persistence.runs.update).toHaveBeenCalledTimes(1);
  });

  it("persists and rethrows a rejected pending turn", async () => {
    const active = activeFixture();
    const persistence = persistenceFixture();
    await expect(
      restorePlanInstruction(active, persistence, {
        instanceId: "instance",
        pending: Promise.reject(new Error("lost")),
      }),
    ).rejects.toThrow("lost");
    expect(persistence.runs.update).toHaveBeenCalledTimes(1);
  });

  it("does not persist a rejected pending turn of a stopped run", async () => {
    const active = activeFixture({ stopRequested: true });
    const persistence = persistenceFixture();
    await expect(
      restorePlanInstruction(active, persistence, {
        instanceId: "instance",
        pending: Promise.reject(new Error("lost")),
      }),
    ).rejects.toThrow("lost");
    expect(persistence.runs.update).not.toHaveBeenCalled();
  });
});
