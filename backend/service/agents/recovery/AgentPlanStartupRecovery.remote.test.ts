import { describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";
import { recoverPlanStartup } from "./AgentPlanStartupRecovery";
import {
  remoteStep,
  runOf,
  startupHarness,
  stepOf,
} from "./AgentPlanStartupRecoveryTestFixture";

import type { PlanDependencies } from "../AgentPlanService";
import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));

const REMOTE_PROGRESS = {
  jobId: "00000000-0000-4000-8000-000000000002",
  sessionId: "00000000-0000-4000-8000-000000000003",
  status: "completed",
  startedAt: null,
  endedAt: null,
  closeout: "confirmed",
} as const;

function closedRemote(id: string): AgentPlanStepResult {
  return remoteStep(id, { status: "succeeded", remote: REMOTE_PROGRESS });
}

function failedCloseoutRun(): AgentPlanRun {
  return runOf("closeout", {
    steps: [
      closedRemote("work"),
      stepOf("close", { status: "failed", role: "closeout", error: "x" }),
      stepOf("after"),
    ],
  });
}

const EDGES = {
  plan: {
    edges: [{ from: "close", to: "after", fromPort: "out", toPort: "in" }],
  },
};

describe("startup recovery of remote runs", () => {
  it("keeps a run whose remote job is still running as it is", async () => {
    const harness = startupHarness({
      unfinished: [
        runOf("remote", { steps: [remoteStep("job", { status: "running" })] }),
      ],
    });
    await harness.recovery.recover();
    expect(harness.interrupt).not.toHaveBeenCalled();
    expect(harness.revoke).not.toHaveBeenCalled();
  });

  it("interrupts only the local processes of a mixed run", async () => {
    const harness = startupHarness({
      unfinished: [
        runOf("mixed", {
          steps: [
            remoteStep("job", { status: "running" }),
            stepOf("local", { status: "running" }),
            stepOf("grouped", { status: "running", groupId: "group" }),
            stepOf("idle"),
          ],
        }),
      ],
      endSession: async (step) => step,
    });
    await harness.recovery.recover();
    expect(harness.revoke.mock.calls).toEqual([
      ["mixed", "local"],
      ["mixed", "group"],
    ]);
    expect(harness.interrupted).toHaveLength(1);
    expect(harness.interrupted[0].steps.map((step) => step.status)).toEqual([
      "running",
      "failed",
      "failed",
      "waiting",
    ]);
  });

  it("works without a session grant store for a mixed run", async () => {
    const harness = startupHarness({
      unfinished: [
        runOf("mixed", {
          steps: [
            remoteStep("job", { status: "running" }),
            stepOf("local", { status: "running" }),
          ],
        }),
      ],
      withoutSessions: true,
    });
    await harness.recovery.recover();
    expect(harness.interrupted).toHaveLength(1);
  });
});

describe("startup recovery of stopped and closing remote runs", () => {
  it("fails the unproven jobs of a stopped remote run and settles it", async () => {
    const harness = startupHarness({
      unfinished: [
        runOf("stopped", {
          status: "stopping",
          stopRequested: true,
          steps: [remoteStep("job", { status: "running" }), stepOf("idle")],
        }),
      ],
    });
    await harness.recovery.recover();
    const [settled] = harness.interrupted;
    expect(settled.status).toBe("failed");
    expect(settled.steps[0]).toMatchObject({
      status: "failed",
      cancellation: "requested",
      error: "plan_stop_unconfirmed",
    });
  });

  it("keeps the other steps of a stopped remote run as they are", async () => {
    const harness = startupHarness({
      unfinished: [
        runOf("stopped", {
          status: "stopping",
          stopRequested: true,
          steps: [closedRemote("job")],
        }),
      ],
    });
    await harness.recovery.recover();
    expect(harness.interrupted[0].status).toBe("cancelled");
  });

  it("blocks the steps behind a failed closeout using the stored snapshot", async () => {
    const snapshot = vi.fn(async () => EDGES);
    const harness = startupHarness({
      unfinished: [failedCloseoutRun()],
      snapshot,
    });
    await harness.recovery.recover();
    expect(snapshot).toHaveBeenCalledWith("closeout");
    expect(harness.interrupted).toHaveLength(1);
  });

  it("settles a failed closeout when no snapshot can be read", async () => {
    const harness = startupHarness({ unfinished: [failedCloseoutRun()] });
    await harness.recovery.recover();
    expect(harness.interrupted).toHaveLength(1);
    expect(logCaughtError).not.toHaveBeenCalled();
  });

  it("logs a failed snapshot read and settles anyway", async () => {
    const failure = new Error("snapshot unavailable");
    const harness = startupHarness({
      unfinished: [failedCloseoutRun()],
      snapshot: async () => {
        throw failure;
      },
    });
    await harness.recovery.recover();
    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentPlanStartupRecovery",
      failure,
    );
    expect(harness.interrupted).toHaveLength(1);
  });

  it("does not read a snapshot while a control error is set or nothing failed", async () => {
    const snapshot = vi.fn(async () => EDGES);
    const harness = startupHarness({
      unfinished: [
        {
          ...failedCloseoutRun(),
          id: "controlled",
          controlError: "plan_step_failed",
        },
        runOf("clean", { steps: [closedRemote("work")] }),
        runOf("not-closeout", {
          steps: [closedRemote("work"), stepOf("bad", { status: "failed" })],
        }),
      ],
      snapshot,
    });
    await harness.recovery.recover();
    expect(snapshot).not.toHaveBeenCalled();
  });
});

describe("recoverPlanStartup", () => {
  function dependencies(
    engine: Partial<
      Pick<PlanDependencies["engine"], "adopt" | "unverifiedLocalSessions">
    >,
    unfinished: readonly AgentPlanRun[],
    interrupt: (run: AgentPlanRun) => Promise<void>,
  ): PlanDependencies {
    const candidate = {
      engine,
      runs: { unfinished: async () => unfinished, interrupt },
    };
    if (!isPlanDependencies(candidate))
      throw new Error("The fixture does not describe the dependencies");
    return candidate;
  }

  /** Narrows the partial fixture to the dependencies the recovery reads. */
  function isPlanDependencies(value: object): value is PlanDependencies {
    return "engine" in value && "runs" in value;
  }

  it("adopts runs through the engine and passes the unverified owners", async () => {
    const adopt = vi.fn(async () => true);
    const interrupt = vi.fn(async () => {});
    await recoverPlanStartup(
      dependencies(
        { adopt, unverifiedLocalSessions: () => new Set(["session"]) },
        [runOf("adopted", { steps: [stepOf("a")] })],
        interrupt,
      ),
      new Set(),
    );
    expect(adopt).toHaveBeenCalledOnce();
    expect(interrupt).not.toHaveBeenCalled();
  });

  it("treats an engine without adoption as adopting nothing", async () => {
    const interrupt = vi.fn(async () => {});
    await recoverPlanStartup(
      dependencies(
        {},
        [runOf("plain", { steps: [stepOf("a", { status: "running" })] })],
        interrupt,
      ),
      new Set(),
    );
    expect(interrupt).toHaveBeenCalledOnce();
  });
});
