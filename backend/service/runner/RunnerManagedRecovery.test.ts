import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { planScriptRunSchema } from "@/backend/agents/AgentPlanScriptRunInput";
import { runnerJobSchema } from "@/definition/RunnerProtocol";

import { LOCAL_RUNNER_CONNECTION_ID } from "./LocalRunnerIdentity";
import {
  recoverManagedRunnerRun,
  restoreManagedRunnerClaims,
} from "./RunnerManagedRecovery";
import { projectManagedRunnerJob } from "./RunnerManagedProjection";

import type { Mock } from "vitest";
import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { PlanRunnerJob } from "@/definition/PlanRunnerJob";
import type { RunnerJob } from "@/definition/RunnerProtocol";

function fixture(
  closeout: PlanRunnerJob["closeout"],
  connectionId = randomUUID(),
): {
  run: AgentPlanRun;
  job: RunnerJob;
} {
  const reference: PlanRunnerJob = {
    connectionId,
    jobId: randomUUID(),
    attemptId: randomUUID(),
    stepId: "prepare",
    ownerStepId: "prepare",
    status: "failed",
    closeout,
  };
  const step: AgentPlanStepResult = {
    id: "prepare",
    name: "Prepare",
    status: "failed",
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: "plan_script_cleanup",
    script: planScriptRunSchema.parse({
      runnerOwned: true,
      runnerJob: {
        connectionId: reference.connectionId,
        jobId: reference.jobId,
        attemptId: reference.attemptId,
      },
      attemptId: reference.attemptId,
      instanceId: randomUUID(),
      interpreterProfileId: "node",
      directory: "/fixture",
      userId: "executor",
      uid: 1000,
      gid: 1000,
      processId: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:01:00.000Z",
      exitCode: 0,
      signal: null,
      failure: "cleanup",
      closeout,
      stdout: "ready",
      stderr: "",
    }),
  };
  const run: AgentPlanRun = {
    id: randomUUID(),
    planId: randomUUID(),
    planName: "Fixture",
    planRevision: 1,
    userId: "executor",
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "failed",
    stopRequested: false,
    steps: [step],
    runnerJobs: [reference],
  };
  const job = runnerJobSchema.parse({
    jobId: reference.jobId,
    sessionId: randomUUID(),
    status: "failed",
    plan: {
      managed: true,
      runId: run.id,
      planId: run.planId,
      stepId: reference.stepId,
      ownerStepId: reference.ownerStepId,
      attemptId: reference.attemptId,
      planRevision: 1,
    },
    outcome: { closeout: "failed", output: null, exitCode: 0, signal: null },
  });
  return { run, job };
}

// Script ownership accepts only the identity fields, not the whole run reference.
function withScriptReference(run: AgentPlanRun): AgentPlanRun {
  return {
    ...run,
    steps: run.steps.map((step) => {
      if (!step.script?.runnerJob) return step;
      const { connectionId, jobId, attemptId } = step.script.runnerJob;
      return {
        ...step,
        script: {
          ...step.script,
          runnerJob: { connectionId, jobId, attemptId },
        },
      };
    }),
  };
}

describe("managed closeout recovery", () => {
  it.each([
    [LOCAL_RUNNER_CONNECTION_ID, "failed"],
    [LOCAL_RUNNER_CONNECTION_ID, "pending"],
    [randomUUID(), "failed"],
    [randomUUID(), "pending"],
  ] as const)(
    "never regresses confirmed evidence from %s to %s",
    async (connectionId, closeout) => {
      const { run, job } = fixture("confirmed", connectionId);
      const old = { ...job, outcome: { output: null, closeout } };
      let current = run;
      for (let attempt = 0; attempt < 4; attempt += 1)
        current = await recoverManagedRunnerRun(current, {
          progress: async () => old,
        });
      expect(current).toEqual(run);
    },
  );

  it.each(["failed", "pending"] as const)(
    "does not manufacture confirmation from %s",
    async (closeout) => {
      const { run, job } = fixture(closeout);
      const projected = await recoverManagedRunnerRun(run, {
        progress: async () => ({ ...job, outcome: { output: null, closeout } }),
      });
      expect(projected.runnerJobs?.[0]?.closeout).toBe(closeout);
      expect(projected.steps[0]?.script?.closeout).toBe(closeout);
    },
  );

  it("keeps confirmed unrelated claims when another job is projected", () => {
    const { run, job } = fixture("confirmed");
    const second = { ...job, jobId: randomUUID() };
    const projected = projectManagedRunnerJob(run, {
      connectionId: randomUUID(),
      job: second,
      isDetached: true,
    });
    expect(projected.runnerJobs).toHaveLength(2);
    expect(projected.runnerJobs?.[0]).toEqual(run.runnerJobs?.[0]);
  });
});

describe("managed job correlation and loop recovery", () => {
  it("never applies a foreign run's job to the source", () => {
    const { run, job } = fixture("confirmed");
    expect(
      projectManagedRunnerJob(run, {
        connectionId: run.runnerJobs?.[0]?.connectionId ?? "",
        job: { ...job, plan: job.plan && { ...job.plan, runId: randomUUID() } },
        isDetached: true,
      }),
    ).toBe(run);
  });

  it("never rebinds a confirmed job to another attempt", () => {
    const { run, job } = fixture("confirmed");
    expect(
      projectManagedRunnerJob(run, {
        connectionId: run.runnerJobs?.[0]?.connectionId ?? "",
        job: {
          ...job,
          plan: job.plan && { ...job.plan, attemptId: randomUUID() },
        },
        isDetached: true,
      }),
    ).toBe(run);
  });

  it("keeps a confirmed loop closeout or recovers it from late stop evidence", async () => {
    const { run: original, job } = fixture("failed");
    const run = withScriptReference(original);
    const loop: AgentPlanRun = {
      ...run,
      steps: [],
      loops: [
        {
          id: "loop",
          name: "Loop",
          status: "failed",
          count: null,
          sessionPolicy: "fresh",
          condition: null,
          iterations: [
            {
              id: "loop#1",
              number: 1,
              status: "failed",
              nodes: run.steps,
              startedAt: run.startedAt,
              endedAt: run.startedAt,
              condition: { state: "not_evaluated", reason: "incomplete" },
              error: "failed",
            },
          ],
          sessions: [],
          completion: null,
          cleanup: "failed",
          startedAt: run.startedAt,
          endedAt: run.startedAt,
          error: "failed",
        },
      ],
    };
    const unconfirmed = await recoverManagedRunnerRun(loop, {
      progress: async () => job,
    });
    expect(unconfirmed.loops?.[0]?.cleanup).toBe("failed");

    const stop = runnerJobSchema.parse({
      ...job,
      historyCursor: 62,
      historyLength: 62,
      cancellation: {
        requestedAt: loop.startedAt,
        receivedAt: loop.startedAt,
        completedAt: loop.startedAt,
        closeout: "confirmed",
      },
    });
    const recovered = await recoverManagedRunnerRun(unconfirmed, {
      progress: async () => stop,
    });
    expect(recovered.status).toBe("failed");
    expect(recovered.runnerJobs?.[0]?.closeout).toBe("confirmed");
    expect(recovered.loops?.[0]).toMatchObject({
      status: "failed",
      cleanup: "confirmed",
      iterations: [
        {
          status: "failed",
          nodes: [{ status: "failed", script: { closeout: "confirmed" } }],
        },
      ],
    });
    await expect(
      recoverManagedRunnerRun(recovered, { progress: async () => job }),
    ).resolves.toEqual(recovered);
  });
});

type Fields = Record<string, unknown>;

function planRun(steps: readonly Fields[], fields: Fields = {}): AgentPlanRun {
  return {
    id: "run",
    status: "failed",
    steps,
    ...fields,
  } as unknown as AgentPlanRun;
}

function jobReference(fields: Fields = {}): Fields {
  return {
    connectionId: "c",
    jobId: "job",
    attemptId: "attempt",
    recordingAttemptId: "recording",
    stepId: "s",
    ownerStepId: "s",
    status: "failed",
    closeout: "pending",
    ...fields,
  };
}

interface Recovery {
  readonly recovered: AgentPlanRun;
  readonly progress: Mock<() => Promise<unknown>>;
}

async function recover(
  run: AgentPlanRun,
  job: unknown = undefined,
): Promise<Recovery> {
  const progress = vi.fn(async () => job);
  const recovered = await recoverManagedRunnerRun(run, {
    progress,
  } as unknown as Parameters<typeof recoverManagedRunnerRun>[1]);
  return { recovered, progress };
}

describe("claim restoration", () => {
  it("claims a session by its recording attempt and a script by its attempt", () => {
    const run = planRun(
      [
        { id: "s", session: { attemptId: "recording" } },
        { id: "t", script: { attemptId: "attempt" } },
      ],
      {
        runnerJobs: [
          jobReference(),
          jobReference({ stepId: "t", recordingAttemptId: undefined }),
        ],
      },
    );
    const restored = restoreManagedRunnerClaims(run);
    const claim = { connectionId: "c", jobId: "job", attemptId: "attempt" };
    expect(restored.steps[0]?.session).toMatchObject({
      runnerOwned: true,
      runnerJob: claim,
    });
    expect(restored.steps[1]?.script).toMatchObject({
      runnerOwned: true,
      runnerJob: claim,
    });
  });

  it("leaves unmatched steps and already claimed records alone", () => {
    const claimed = {
      id: "s",
      session: { attemptId: "recording", runnerJob: { jobId: "job" } },
    };
    const unmatched = { id: "u", session: { attemptId: "other" } };
    const bare = { id: "s" };
    const scriptClaimed = {
      id: "s",
      script: { attemptId: "attempt", runnerJob: { jobId: "job" } },
    };
    for (const step of [claimed, unmatched, scriptClaimed]) {
      const run = planRun([step], { runnerJobs: [jobReference()] });
      expect(restoreManagedRunnerClaims(run).steps[0]).toBe(step);
    }
    const noJobs = planRun([bare]);
    expect(restoreManagedRunnerClaims(noJobs).steps[0]).toBe(bare);
    const noRecords = planRun([bare], { runnerJobs: [jobReference()] });
    expect(restoreManagedRunnerClaims(noRecords).steps[0]).toBe(bare);
  });
});

describe("recovery of ended runs", () => {
  it("returns an active run untouched", async () => {
    const run = planRun([], { status: "running" });
    const progress = vi.fn();
    await expect(recoverManagedRunnerRun(run, { progress })).resolves.toBe(run);
    expect(progress).not.toHaveBeenCalled();
  });

  it("collects claims from steps, skips unknown or foreign jobs, and synthesizes cancellations", async () => {
    const run = planRun(
      [
        {
          id: "s",
          status: "succeeded",
          session: {
            runnerJob: { connectionId: "c", jobId: "a", attemptId: "1" },
          },
        },
        {
          id: "t",
          status: "succeeded",
          script: {
            runnerJob: { connectionId: "c", jobId: "b", attemptId: "2" },
          },
        },
        {
          id: "u",
          status: "succeeded",
          session: {
            runnerJob: { connectionId: "c", jobId: "d", attemptId: "3" },
          },
        },
      ],
      { runnerJobs: [jobReference({ jobId: "a", attemptId: "1" })] },
    );
    const progress = vi.fn(
      async (connection: string, runId: string, attempt: string) => {
        if (attempt === "1") return undefined;
        if (attempt === "2") return { jobId: "other" };
        return {
          jobId: "d",
          status: "failed",
          plan: undefined,
          cancellation: { closeout: "confirmed" },
        };
      },
    );
    const recovered = await recoverManagedRunnerRun(run, {
      progress,
    } as unknown as Parameters<typeof recoverManagedRunnerRun>[1]);
    expect(progress).toHaveBeenCalledTimes(3);
    expect(recovered.steps).toEqual(run.steps);
  });

  it("projects a job without any closeout as still pending", async () => {
    const run = planRun([], { runnerJobs: [jobReference()] });
    const progress = vi.fn(async () => ({ jobId: "job" }));
    const recovered = await recoverManagedRunnerRun(run, {
      progress,
    } as unknown as Parameters<typeof recoverManagedRunnerRun>[1]);
    expect(recovered.runnerJobs).toEqual(run.runnerJobs);
  });
});

describe("closing steps no worker ever claimed", () => {
  it("closes an unstarted runner-owned session as not needed", async () => {
    const run = planRun([
      {
        id: "s",
        status: "failed",
        session: { runnerOwned: true, startedAt: null, endedAt: "ended" },
      },
      {
        id: "t",
        status: "failed",
        session: { runnerOwned: true, startedAt: null },
      },
    ]);
    const { recovered } = await recover(run);
    expect(recovered.steps[0]?.session).toMatchObject({
      closeout: "not_needed",
      endedAt: "ended",
    });
    expect(recovered.steps[1]?.session?.endedAt).toEqual(expect.any(String));
  });

  it("confirms an unclaimed script on the local runner or a remote target", async () => {
    const run = planRun(
      [
        {
          id: "s",
          status: "failed",
          script: {
            runnerOwned: true,
            attemptId: "a",
            failure: "own",
            endedAt: "ended",
          },
        },
        {
          id: "t",
          status: "failed",
          execution: { target: { kind: "remote", connectionId: "remote" } },
          script: { runnerOwned: true, attemptId: "b" },
        },
        { id: "done", status: "succeeded" },
      ],
      { loops: undefined },
    );
    const { recovered, progress } = await recover(run);
    expect(progress.mock.calls.map((call) => call.at(0))).toEqual([
      LOCAL_RUNNER_CONNECTION_ID,
      "remote",
    ]);
    expect(recovered.steps[0]?.script).toMatchObject({
      closeout: "confirmed",
      failure: "own",
      endedAt: "ended",
    });
    expect(recovered.steps[1]?.script).toMatchObject({
      closeout: "confirmed",
      failure: "interrupted",
    });
    expect(recovered.steps[1]?.script?.endedAt).toEqual(expect.any(String));
  });
});

describe("closing loop members no worker ever claimed", () => {
  it("replaces steps inside loop iterations too", async () => {
    const member = {
      id: "m",
      status: "failed",
      script: { runnerOwned: true, attemptId: "a" },
    };
    const run = planRun([], {
      loops: [
        {
          id: "loop",
          sessions: [],
          cleanup: "pending",
          iterations: [{ nodes: [member] }],
        },
      ],
    });
    const { recovered } = await recover(run);
    expect(
      recovered.loops?.[0]?.iterations[0]?.nodes[0]?.script?.closeout,
    ).toBe("confirmed");
  });

  it.each([
    [
      "a succeeded step",
      { id: "s", status: "succeeded", script: { runnerOwned: true } },
    ],
    [
      "a step with an open runner job",
      {
        id: "s",
        status: "failed",
        script: { runnerOwned: true, attemptId: "a" },
      },
    ],
    [
      "a started session",
      {
        id: "x",
        status: "failed",
        session: { runnerOwned: true, startedAt: "now" },
      },
    ],
    ["a step without records", { id: "x", status: "failed" }],
    [
      "a script no runner owns",
      { id: "x", status: "failed", script: { attemptId: "a" } },
    ],
    [
      "a script with a claim",
      {
        id: "x",
        status: "failed",
        script: {
          runnerOwned: true,
          runnerJob: { jobId: "z", connectionId: "c", attemptId: "a" },
        },
      },
    ],
    [
      "a confirmed script",
      {
        id: "x",
        status: "failed",
        script: { runnerOwned: true, closeout: "confirmed" },
      },
    ],
  ])("keeps %s", async (label, step) => {
    const run = planRun([step], {
      runnerJobs: [
        jobReference({ stepId: "s", jobId: "z", closeout: "pending" }),
      ],
    });
    const { recovered } = await recover(run);
    expect(recovered.steps[0]?.session).toEqual((step as Fields).session);
    expect(recovered.steps[0]?.script?.closeout).toEqual(
      ((step as Fields).script as Fields | undefined)?.closeout,
    );
  });

  it("keeps a script whose job the runner still knows", async () => {
    const step = {
      id: "s",
      status: "failed",
      script: { runnerOwned: true, attemptId: "a" },
    };
    const { recovered } = await recover(planRun([step]), { jobId: "known" });
    expect(recovered.steps[0]).toBe(step);
  });
});

describe("a stop journaled beside the runner report", () => {
  function stopped(
    closeout: "confirmed" | "failed",
  ): RunnerJob["cancellation"] {
    // Recovery reads only the closeout of a journaled stop.
    const cancellation: unknown = { closeout };
    return cancellation as RunnerJob["cancellation"];
  }

  it.each(["failed", "pending"] as const)(
    "confirms the end of a job whose report left cleanup %s",
    async (reported) => {
      const { run, job } = fixture(reported);
      const recovered = await recoverManagedRunnerRun(run, {
        progress: async () => ({
          ...job,
          outcome: { output: null, closeout: reported },
          cancellation: stopped("confirmed"),
        }),
      });

      expect(recovered.runnerJobs?.[0]?.closeout).toBe("confirmed");
      expect(recovered.steps[0]?.script?.closeout).toBe("confirmed");
    },
  );

  it("changes nothing for a job with neither report nor stop", async () => {
    const { run } = fixture("pending");
    const { job } = fixture("pending");
    const recovered = await recoverManagedRunnerRun(run, {
      progress: async () => ({
        ...job,
        jobId: run.runnerJobs?.[0]?.jobId ?? "",
        plan: job.plan && {
          ...job.plan,
          runId: run.id,
          attemptId: run.runnerJobs?.[0]?.attemptId ?? "",
        },
        outcome: undefined,
      }),
    });

    expect(recovered.runnerJobs?.[0]?.closeout).toBe("pending");
  });

  it.each(["confirmed", "failed"] as const)(
    "takes a %s stop as the result of a job without a report",
    async (closeout) => {
      const { run, job } = fixture("pending");
      const recovered = await recoverManagedRunnerRun(run, {
        progress: async () => ({
          ...job,
          outcome: undefined,
          cancellation: stopped(closeout),
        }),
      });

      expect(recovered.runnerJobs?.[0]?.closeout).toBe(closeout);
    },
  );
});
