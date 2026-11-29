import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanRecoveryReplayed } from "@/backend/error/AgentPlanRecoveryReplayed";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";
import { logCaughtError } from "@/backend/logging/Logger";
import { actionsDouble } from "./AgentPlanRecoveryActionsDouble";
import { AgentPlanRecoveryService } from "./AgentPlanRecoveryService";
import {
  actionResult,
  executingService,
  executionBoundary,
  factsOf,
  failedRun,
  planOf,
  recordOf,
  repositories,
} from "./AgentPlanRecoveryServiceTestFixture";
import { sessionOf } from "./AgentPlanStartupRecoveryTestFixture";

import type { AgentPlanCleanupFailure } from "@/definition/AgentPlanCleanupResource";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanRecoveryCommand } from "@/definition/AgentPlanRecovery";

vi.mock("./AgentPlanRecoveryActions", async () => {
  const double = await import("./AgentPlanRecoveryActionsDouble");
  return { AgentPlanRecoveryActions: double.MockedActions };
});
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const KEY = "command-key";
const FAILURE: AgentPlanCleanupFailure = {
  stepId: "step",
  kind: "local_session",
  reason: "processes_remaining",
};

function appendingService(
  run: AgentPlanRun,
  append: () => Promise<void>,
): AgentPlanRecoveryService {
  return executingService(recordOf(run), {
    cleanupFailures: { append, latest: async () => null },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("view of an executing composition", () => {
  it("combines the checked options of restart, resume and release", async () => {
    const run = failedRun({
      steps: [
        {
          id: "done",
          name: "Done",
          status: "succeeded",
          isBlocked: false,
          cancellation: "none",
          output: null,
          error: null,
        },
        {
          id: "step",
          name: "Step",
          status: "failed",
          isBlocked: false,
          cancellation: "none",
          output: null,
          error: "provider_unavailable",
          script: undefined,
          session: sessionOf("instance", "confirmed"),
        },
      ],
    });
    actionsDouble.facts.mockResolvedValue({
      facts: factsOf(run, { isReserved: true }),
    });
    const view = await executingService(
      recordOf(run, { hasReservation: true }),
    ).view("executor", "run");
    expect(view).toMatchObject({
      planRevision: 1,
      currentPlanRevision: 2,
      continuedBy: null,
      isCleanupUnconfirmed: false,
      restart: { available: true, reviewStepIds: [] },
      release: { available: true },
      resume: {
        available: true,
        modes: [
          { mode: "native_resume", available: false },
          { mode: "new_session", available: true },
        ],
        reusedStepIds: ["done"],
        reviewStepIds: ["step"],
      },
      blockers: [],
    });
    expect(view.nodes[0].modes.map((mode) => mode.mode)).toEqual([
      "live",
      "native_resume",
      "new_session",
    ]);
  });

  it("names a continued run, the adopted revision and unconfirmed cleanup", async () => {
    const run = failedRun(
      {
        continuation: {
          version: 1,
          planRevision: 3,
          adoptedAt: "2026-01-01T00:00:00.000Z",
        },
      },
      { session: sessionOf("instance", "pending") },
    );
    actionsDouble.facts.mockResolvedValue({
      facts: factsOf(run, {
        isReserved: true,
        isEngineActive: true,
        executions: [
          {
            id: "execution",
            runId: "run",
            userId: "executor",
            action: "resume",
            targetRunId: "child",
            origin: null,
            revision: 1,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        plan: planOf({ canEdit: false }),
      }),
    });
    const view = await executingService(recordOf(run)).view("executor", "run");
    expect(view).toMatchObject({
      planRevision: 3,
      continuedBy: "child",
      isCleanupUnconfirmed: true,
      blockers: ["plan_read_only", "run_active"],
    });
  });
});

describe("view of continued and loop runs", () => {
  it("lists loop nodes among the failed nodes with their loop reason", async () => {
    const run = failedRun({
      steps: [{ ...failedRun().steps[0], id: "loop" }],
      loops: [
        {
          id: "loop",
          name: "Loop",
          status: "failed",
          count: null,
          sessionPolicy: "fresh",
          condition: null,
          iterations: [],
          sessions: [],
          completion: null,
          cleanup: "not_needed",
          startedAt: null,
          endedAt: null,
          error: null,
        },
      ],
    });
    actionsDouble.facts.mockResolvedValue({ facts: factsOf(run) });
    const view = await executingService(recordOf(run)).view("executor", "run");
    expect(view.nodes[0].modes[1].reason).toBe("loop_session");
  });
});

describe("explicit availability and stop", () => {
  it("reports the resume availability of the boundary", async () => {
    const option = { available: false, reason: "run_active" } as const;
    actionsDouble.availability.mockResolvedValue(option);
    const service = executingService(recordOf(failedRun()));
    await expect(service.resumeAvailability("executor", "run")).resolves.toBe(
      option,
    );
  });

  it("reports the workflow as unavailable without a boundary", async () => {
    const record = recordOf(failedRun());
    const { recovery, checkpoints } = repositories(record);
    const service = new AgentPlanRecoveryService({
      runs: { run: async () => record.run },
      recovery,
      checkpoints,
    });
    await expect(
      service.resumeAvailability("executor", "run"),
    ).resolves.toEqual({ available: false, reason: "workflow_unavailable" });
    await expect(service.stopRun("executor", "run")).rejects.toMatchObject({
      code: "action_unavailable",
    });
    await expect(
      service.resumeEnded("executor", "run", 2),
    ).rejects.toMatchObject({ code: "action_unavailable" });
    await expect(
      service.automaticResume(async () => "plan_changed", {
        userId: "executor",
        runId: "run",
        automaticAttempt: 1,
      }),
    ).resolves.toBe("workflow_unavailable");
  });

  it("stops through the boundary with the caller's journal", async () => {
    const service = executingService(recordOf(failedRun()));
    await service.stopRun("executor", "run");
    expect(actionsDouble.stop).toHaveBeenCalledWith(
      "executor",
      "run",
      undefined,
    );
  });
});

function command(action: AgentPlanRecoveryCommand["action"]): object {
  return {
    restart: { action, idempotencyKey: KEY, confirmRepeat: true },
    resume: { action, idempotencyKey: KEY, confirmContinue: true },
    release: { action, idempotencyKey: KEY },
    cancel: { action, idempotencyKey: KEY },
    record_repair: {
      action,
      idempotencyKey: KEY,
      stepId: "step",
      instruction:
        "Use the token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789",
    },
    reconcile: {
      action,
      idempotencyKey: KEY,
      stepId: "step",
      decision: "effects_reviewed",
      note: "reviewed",
    },
  }[action];
}

describe("control", () => {
  it.each(["restart", "resume"] as const)(
    "runs %s through the boundary with the revision read before",
    async (action) => {
      actionsDouble[action].mockResolvedValue(actionResult());
      const service = executingService(recordOf(failedRun()));
      await expect(
        service.control("executor", "run", command(action)),
      ).resolves.toEqual(actionResult());
      const [request] = actionsDouble[action].mock.calls[0];
      expect(request).toMatchObject({ userId: "executor", runId: "run" });
      expect(request.command).toMatchObject({ action, expectedRevision: 7 });
    },
  );

  it("releases through the boundary without a journal", async () => {
    actionsDouble.release.mockResolvedValue(actionResult());
    const service = executingService(recordOf(failedRun()));
    await service.control("executor", "run", command("release"));
    expect(actionsDouble.release.mock.calls[0][0].journal).toBeUndefined();
  });

  it("resumes an ended run with the fixed key of its source and revision", async () => {
    actionsDouble.resume.mockResolvedValue(actionResult());
    const service = executingService(recordOf(failedRun()));
    await expect(service.resumeEnded("executor", "run", 4)).resolves.toEqual(
      actionResult(),
    );
    expect(actionsDouble.resume.mock.calls[0][0].command).toMatchObject({
      idempotencyKey: "resume-plan-run-4",
      confirmContinue: true,
    });
  });

  it("records repairs and decisions in the journal after masking secrets", async () => {
    const record = recordOf(failedRun());
    const { recovery, checkpoints } = repositories(record);
    const service = new AgentPlanRecoveryService({
      runs: { run: async () => record.run },
      recovery,
      checkpoints,
    });
    await service.control("executor", "run", command("record_repair"));
    await service.control("executor", "run", command("reconcile"));
    await service.control("executor", "run", command("cancel"));
    const [repair, reconcile, cancel] = vi
      .mocked(recovery.control)
      .mock.calls.map((call) => call[2]);
    expect(repair).toMatchObject({ action: "record_repair" });
    expect(JSON.stringify(repair)).not.toContain("sk-ant-api03");
    expect(reconcile).toMatchObject({ note: "reviewed", expectedRevision: 7 });
    expect(cancel).toMatchObject({ action: "cancel", expectedRevision: 7 });
  });
});

describe("control access and replay", () => {
  it("reads restart and release through the control access when present", async () => {
    actionsDouble.release.mockResolvedValue(actionResult());
    const controlRun = vi.fn(async () => failedRun());
    const run = vi.fn(async () => failedRun());
    const record = recordOf(failedRun());
    const { recovery, checkpoints } = repositories(record);
    const service = new AgentPlanRecoveryService({
      runs: { run, controlRun },
      recovery,
      checkpoints,
      execution: executionBoundary(),
    });
    await service.control("admin", "run", command("release"));
    expect(controlRun).toHaveBeenCalledWith("admin", "run");
    expect(run).not.toHaveBeenCalled();
  });

  it("answers a replayed request with its first result", async () => {
    actionsDouble.restart.mockRejectedValue(
      new AgentPlanRecoveryReplayed(actionResult()),
    );
    const service = executingService(recordOf(failedRun()));
    await expect(
      service.control("executor", "run", command("restart")),
    ).resolves.toEqual(actionResult());
  });

  it("rethrows a failure that carries no cleanup evidence", async () => {
    const failure = new Error("engine unavailable");
    actionsDouble.restart.mockRejectedValue(failure);
    const append = vi.fn(async () => {});
    const service = appendingService(failedRun(), append);
    await expect(
      service.control("executor", "run", command("restart")),
    ).rejects.toBe(failure);
    const plain = new AgentPlanRecoveryError("action_unavailable");
    actionsDouble.restart.mockRejectedValue(plain);
    await expect(
      service.control("executor", "run", command("restart")),
    ).rejects.toBe(plain);
    expect(append).not.toHaveBeenCalled();
  });
});

describe("control audit of cleanup failures", () => {
  it("rethrows cleanup evidence without a repository or for a decision that cannot hold resources", async () => {
    const failure = new AgentPlanRecoveryError("cleanup_unconfirmed", FAILURE);
    actionsDouble.restart.mockRejectedValue(failure);
    await expect(
      executingService(recordOf(failedRun())).control(
        "executor",
        "run",
        command("restart"),
      ),
    ).rejects.toBe(failure);
    const append = vi.fn(async () => {});
    const { recovery, checkpoints } = repositories(recordOf(failedRun()));
    vi.mocked(recovery.control).mockRejectedValue(failure);
    const recording = new AgentPlanRecoveryService({
      runs: { run: async () => failedRun() },
      recovery,
      checkpoints,
      cleanupFailures: { append, latest: async () => null },
    });
    await expect(
      recording.control("executor", "run", command("cancel")),
    ).rejects.toBe(failure);
    expect(append).not.toHaveBeenCalled();
  });

  it.each([
    {
      kind: "script",
      step: { script: scriptRun("script-attempt") },
      attempt: "script-attempt",
    },
    { kind: "execution", step: {}, attempt: null },
  ])(
    "audits the cleanup failure of a $kind attempt",
    async ({ step, attempt }) => {
      const failure = new AgentPlanRecoveryError(
        "cleanup_unconfirmed",
        FAILURE,
      );
      actionsDouble.release.mockRejectedValue(failure);
      const append = vi.fn(async () => {});
      const run = failedRun(
        { continuation: { version: 1, planRevision: 5, adoptedAt: "now" } },
        step,
      );
      await expect(
        appendingService(run, append).control(
          "executor",
          "run",
          command("release"),
        ),
      ).rejects.toBe(failure);
      expect(append).toHaveBeenCalledWith(
        "executor",
        expect.objectContaining({
          ...FAILURE,
          planRevision: 5,
          recoveryRevision: 7,
          action: "release",
          attemptId: attempt,
        }),
      );
    },
  );
});

describe("control audit failures", () => {
  it("audits recovery revision zero when the source carries no revision", async () => {
    const failure = new AgentPlanRecoveryError("cleanup_unconfirmed", FAILURE);
    actionsDouble.release.mockRejectedValue(failure);
    const append = vi.fn(async () => {});
    const record = recordOf(failedRun());
    Reflect.deleteProperty(record, "revision");
    const service = executingService(record, {
      cleanupFailures: { append, latest: async () => null },
    });
    await expect(
      service.control("executor", "run", command("release")),
    ).rejects.toBe(failure);
    expect(append).toHaveBeenCalledWith(
      "executor",
      expect.objectContaining({ recoveryRevision: 0 }),
    );
  });

  it("fails with a fixed diagnostic error when the audit cannot be stored", async () => {
    const failure = new AgentPlanRecoveryError("cleanup_unconfirmed", FAILURE);
    const auditFailure = new Error("audit unavailable");
    actionsDouble.resume.mockRejectedValue(failure);
    const service = appendingService(failedRun(), async () => {
      throw auditFailure;
    });
    await expect(
      service.control("executor", "run", command("resume")),
    ).rejects.toMatchObject({ code: "diagnostic_unavailable" });
    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentPlanCleanupAudit",
      auditFailure,
    );
  });

  it("leaves the attempt open when the step is not unique", async () => {
    const failure = new AgentPlanRecoveryError("cleanup_unconfirmed", FAILURE);
    actionsDouble.release.mockRejectedValue(failure);
    const append = vi.fn(async () => {});
    const first = failedRun().steps[0];
    const run = failedRun({ steps: [first, first] });
    await expect(
      appendingService(run, append).control(
        "executor",
        "run",
        command("release"),
      ),
    ).rejects.toBe(failure);
    expect(append).toHaveBeenCalledWith(
      "executor",
      expect.objectContaining({ attemptId: null }),
    );
  });
});

describe("automatic resume", () => {
  const request = { userId: "executor", runId: "run", automaticAttempt: 2 };

  it("returns the reason when no command may start", async () => {
    const service = executingService(recordOf(failedRun()));
    await expect(
      service.automaticResume(async () => "plan_changed", request),
    ).resolves.toBe("plan_changed");
    expect(actionsDouble.resume).not.toHaveBeenCalled();
  });

  it("resumes with the decided command and its digest", async () => {
    actionsDouble.resume.mockResolvedValue(actionResult());
    const decided = {
      action: "resume",
      idempotencyKey: KEY,
      reviewedStepIds: [],
      confirmContinue: true,
    } as const;
    const service = executingService(recordOf(failedRun()));
    await expect(
      service.automaticResume(async () => decided, request),
    ).resolves.toEqual(actionResult());
    const [started] = actionsDouble.resume.mock.calls[0];
    expect(started).toMatchObject({ ...request, command: decided });
    expect(started.requestDigest).toMatch(/^[a-f0-9]{64}$/u);
  });
});

function scriptRun(
  attemptId: string,
): NonNullable<ReturnType<typeof failedRun>["steps"][number]["script"]> {
  return {
    attemptId,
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
    closeout: "confirmed",
    stdout: null,
    stderr: "",
  };
}
