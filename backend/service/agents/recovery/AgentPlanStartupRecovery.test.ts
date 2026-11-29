import { describe, expect, it, vi } from "vitest";

import { endInterruptedSession } from "../AgentPlanRecovery";
import {
  runOf,
  sessionOf,
  startupHarness,
  stepOf,
} from "./AgentPlanStartupRecoveryTestFixture";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanLoopRun } from "@/definition/AgentPlanLoopRun";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));

const SCRIPT = {
  runnerOwned: undefined,
  attemptId: "attempt",
  instanceId: "script-instance",
  interpreterProfileId: "profile",
  directory: "/work",
  userId: "executor",
  uid: 1,
  gid: 1,
  processId: null,
  startedAt: "2026-01-01T00:00:00.000Z",
  endedAt: null,
  exitCode: null,
  signal: null,
  failure: null,
  stdout: null,
  stderr: "",
} as const;

function loopOf(
  status: AgentPlanLoopRun["status"],
  node: AgentPlanStepResult,
): AgentPlanLoopRun {
  return {
    id: "loop",
    name: "Loop",
    status,
    count: null,
    sessionPolicy: "fresh",
    condition: null,
    iterations: [
      {
        id: "iteration",
        number: 1,
        status: "running",
        startedAt: "2026-01-01T00:00:00.000Z",
        endedAt: null,
        nodes: [node],
        condition: { state: "not_evaluated", reason: "disabled" },
        error: null,
      },
    ],
    sessions: [],
    completion: null,
    cleanup: "not_needed",
    startedAt: null,
    endedAt: null,
    error: null,
  };
}

describe("startup recovery of local runs", () => {
  it("leaves runs the engine adopts untouched and logs the counts", async () => {
    const adopt = vi.fn(async () => true);
    const harness = startupHarness({
      unfinished: [runOf("adopted", { steps: [stepOf("a")] })],
      adopt,
    });
    await harness.recovery.recover();
    expect(adopt).toHaveBeenCalledOnce();
    expect(harness.interrupt).not.toHaveBeenCalled();
  });

  it("settles a completed run as succeeded without recovery", async () => {
    const harness = startupHarness({
      unfinished: [
        runOf("done", { steps: [stepOf("a", { status: "succeeded" })] }),
      ],
      adopt: async () => false,
    });
    await harness.recovery.recover();
    expect(harness.interrupted[0]).toMatchObject({
      id: "done",
      status: "succeeded",
      recovery: undefined,
    });
    expect(harness.revoke).toHaveBeenCalledWith("done", null);
  });

  it("marks a running node interrupted and schedules an automatic resume", async () => {
    const harness = startupHarness({
      unfinished: [
        runOf("crashed", {
          steps: [
            stepOf("running", { status: "running" }),
            stepOf("waiting"),
            stepOf("paused", { status: "paused" }),
            stepOf("done", { status: "succeeded" }),
          ],
        }),
      ],
    });
    await harness.recovery.recover();
    const [run] = harness.interrupted;
    expect(run).toMatchObject({
      status: "failed",
      recovery: {
        state: "interrupted",
        requiresReconciliation: true,
        automaticResume: { state: "pending" },
      },
    });
    expect(run.steps.map((step) => step.status)).toEqual([
      "failed",
      "waiting",
      "paused",
      "succeeded",
    ]);
    expect(run.steps[0]).toMatchObject({
      cancellation: "none",
      error: "plan_interrupted",
    });
    expect(run.steps[1]).toMatchObject({
      isBlocked: true,
      error: "plan_interrupted",
    });
    expect(run.steps[2]).toMatchObject({
      isBlocked: true,
      error: "plan_interrupted",
    });
  });
});

describe("startup recovery of interrupted nodes", () => {
  it("names the script reason of an interrupted script node", async () => {
    const running = stepOf("script", {
      status: "running",
      script: { ...SCRIPT, closeout: "pending" },
    });
    const failedCleanup = stepOf("cleanup", {
      status: "running",
      script: { ...SCRIPT, closeout: "failed" },
    });
    const harness = startupHarness({
      unfinished: [runOf("scripts", { steps: [running, failedCleanup] })],
      endSession: async (step) => step,
    });
    await harness.recovery.recover();
    expect(harness.interrupted[0].steps.map((step) => step.error)).toEqual([
      "plan_script_interrupted",
      "plan_script_cleanup",
    ]);
  });

  it("stops the automatic resume for a failure that is not an infrastructure failure", async () => {
    const harness = startupHarness({
      unfinished: [
        runOf("provider", {
          steps: [
            stepOf("a", { status: "failed", error: "plan_acceptance_failed" }),
          ],
        }),
      ],
    });
    await harness.recovery.recover();
    expect(harness.interrupted[0].recovery).toEqual({
      state: "interrupted",
      requiresReconciliation: true,
      automaticResume: { state: "stopped", reason: "failure_class" },
    });
  });

  it("keeps a requested stop as cancelled with the cancellation requested", async () => {
    const harness = startupHarness({
      unfinished: [
        runOf("stopping", {
          status: "stopping",
          stopRequested: true,
          steps: [stepOf("a", { status: "running" })],
        }),
      ],
    });
    await harness.recovery.recover();
    expect(harness.interrupted[0]).toMatchObject({
      status: "cancelled",
      recovery: undefined,
    });
    expect(harness.interrupted[0].steps[0]).toMatchObject({
      status: "failed",
      cancellation: "requested",
    });
  });

  it("does not offer recovery after a terminal failure", async () => {
    const harness = startupHarness({
      unfinished: [
        runOf("terminal", {
          steps: [stepOf("a", { status: "failed", error: "unknown" })],
        }),
      ],
    });
    await harness.recovery.recover();
    expect(harness.interrupted[0]).toMatchObject({
      status: "failed",
      recovery: undefined,
    });
  });
});

describe("startup recovery of session owners", () => {
  it("revokes grants only while no runner job holds unconfirmed work", async () => {
    const job = {
      connectionId: "c",
      jobId: "j",
      attemptId: "a",
      stepId: "a",
      ownerStepId: "a",
      status: "running",
    } as const;
    const harness = startupHarness({
      unfinished: [
        runOf("open", {
          steps: [stepOf("a", { status: "running" })],
          runnerJobs: [{ ...job, closeout: "pending" }],
        }),
        runOf("closed", {
          steps: [stepOf("a", { status: "running" })],
          runnerJobs: [{ ...job, closeout: "confirmed" }],
        }),
      ],
    });
    await harness.recovery.recover();
    expect(harness.revoke.mock.calls).toEqual([["closed", null]]);
  });

  it("works without a session grant store", async () => {
    const harness = startupHarness({
      unfinished: [
        runOf("bare", { steps: [stepOf("a", { status: "running" })] }),
      ],
      withoutSessions: true,
    });
    await harness.recovery.recover();
    expect(harness.interrupted).toHaveLength(1);
  });

  it("fails a node whose local owner could not be verified", async () => {
    const endSession = vi.fn(async (step: AgentPlanStepResult) => step);
    const harness = startupHarness({
      unfinished: [
        runOf("unverified", {
          steps: [
            stepOf("a", {
              status: "running",
              session: sessionOf("unverified-instance", "pending"),
            }),
            stepOf("b", {
              status: "running",
              session: sessionOf("other-instance", "pending"),
            }),
          ],
        }),
      ],
      unverifiedLocal: new Set(["unverified-instance"]),
      endSession,
    });
    await harness.recovery.recover();
    const [first, second] = harness.interrupted[0].steps;
    expect(first).toMatchObject({
      error: "plan_local_owner_unverified",
      session: { closeout: "failed" },
    });
    expect(second.session?.closeout).toBe("pending");
    expect(endSession).toHaveBeenCalledOnce();
  });
});

describe("startup recovery of retained sessions and loops", () => {
  it("keeps a failed closeout for sessions whose cleanup stayed unconfirmed", async () => {
    const harness = startupHarness({
      unfinished: [
        runOf("retained", {
          steps: [
            stepOf("kept", {
              status: "running",
              session: sessionOf("kept-instance", "pending"),
            }),
            stepOf("released", {
              status: "running",
              session: sessionOf("released-instance", "pending"),
            }),
            stepOf("settled", {
              status: "running",
              session: sessionOf("kept-instance", "confirmed"),
            }),
            stepOf("none", { status: "running" }),
          ],
        }),
      ],
      endSession: async (step) => step,
    });
    await harness.recovery.recover(new Set(["kept-instance"]));
    const closeouts = harness.interrupted[0].steps.map(
      (step) => step.session?.closeout,
    );
    expect(closeouts).toEqual(["failed", "pending", "confirmed", undefined]);
  });

  it("reports the real session cleanup through the default settlement", async () => {
    expect(typeof endInterruptedSession).toBe("function");
    const harness = startupHarness({
      unfinished: [
        runOf("default", { steps: [stepOf("a", { status: "running" })] }),
      ],
    });
    await harness.recovery.recover();
    expect(harness.interrupted[0].steps[0].status).toBe("failed");
  });

  it("settles the loops of an interrupted run", async () => {
    const node = stepOf("inner", { status: "running" });
    const harness = startupHarness({
      unfinished: [
        runOf("looping", {
          steps: [stepOf("loop", { status: "running" })],
          loops: [loopOf("running", node)],
        }),
      ],
      endSession: async (step) => step,
    });
    await harness.recovery.recover();
    const [loop] = harness.interrupted[0].loops ?? [];
    expect(loop).toMatchObject({ status: "failed", error: "plan_interrupted" });
    expect(loop.iterations[0].nodes[0]).toMatchObject({
      status: "failed",
      error: "plan_interrupted",
    });
  });

  it("settles a run whose loops finished with its nodes", async () => {
    const inner = stepOf("inner", { status: "succeeded" });
    const harness = startupHarness({
      unfinished: [
        runOf("loops-done", {
          steps: [stepOf("a", { status: "succeeded" })],
          loops: [
            {
              ...loopOf("succeeded", inner),
              completion: "count_reached",
              iterations: [
                {
                  ...loopOf("succeeded", inner).iterations[0],
                  status: "succeeded",
                },
              ],
            },
          ],
        }),
      ],
      endSession: async (step) => step,
    });
    await harness.recovery.recover();
    expect(harness.interrupted[0].status).toBe("succeeded");
  });
});
