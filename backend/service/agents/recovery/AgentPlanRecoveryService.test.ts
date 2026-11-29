import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";
import { logCaughtError } from "@/backend/logging/Logger";
import { actionsDouble } from "./AgentPlanRecoveryActionsDouble";
import { AgentPlanRecoveryService } from "./AgentPlanRecoveryService";
import { sessionOf } from "./AgentPlanStartupRecoveryTestFixture";
import {
  executingService,
  executionBoundary,
  failedRun,
  factsOf,
  planOf,
  readableOf,
  recordOf,
  repositories,
} from "./AgentPlanRecoveryServiceTestFixture";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type {
  AgentPlanContinuationCapabilities,
  AgentPlanRecoveryView,
} from "@/definition/AgentPlanRecovery";
import type { AgentPlanRecoveryRecord } from "@/backend/database/repositories/agent/AgentPlanRecoveryRepository";

vi.mock("./AgentPlanRecoveryActions", async () => {
  const double = await import("./AgentPlanRecoveryActionsDouble");
  return { AgentPlanRecoveryActions: double.MockedActions };
});
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function failedStep(
  id: string,
  capabilities: AgentPlanContinuationCapabilities | undefined,
): AgentPlanStepResult {
  return {
    id,
    name: id,
    status: "failed",
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: "plan_interrupted",
    session: {
      ...sessionOf(id, "confirmed"),
      continuationCapabilities: capabilities,
    },
  };
}

const NOT_ALLOWED = new AgentError("plan_access_denied");

function recordingService(
  record: AgentPlanRecoveryRecord,
  options: {
    readonly run?: (userId: string, id: string) => Promise<AgentPlanRun>;
    readonly withoutControl?: boolean;
    readonly cleanup?: AgentPlanRecoveryView["latestCleanupFailure"] | Error;
  } = {},
): AgentPlanRecoveryService {
  const { recovery, checkpoints } = repositories(record);
  const cleanup = options.cleanup;
  return new AgentPlanRecoveryService({
    runs: {
      run: options.run ?? (async () => record.run),
      ...(options.withoutControl ? {} : { controlRun: async () => record.run }),
    },
    recovery,
    checkpoints,
    ...(cleanup === undefined
      ? {}
      : {
          cleanupFailures: {
            append: async () => {},
            latest: async () => {
              if (cleanup instanceof Error) throw cleanup;
              return cleanup;
            },
          },
        }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("view without an execution boundary", () => {
  it("offers recording only and names the unavailable workflow", async () => {
    const run = failedRun({ origin: undefined });
    const service = recordingService(recordOf(run));
    const view = await service.view("executor", "run");
    expect(view).toMatchObject({
      runId: "run",
      planId: "plan",
      revision: 7,
      planRevision: 1,
      currentPlanRevision: 1,
      state: "recoverable",
      origin: null,
      continuedBy: null,
      isCleanupUnconfirmed: false,
      cleanupResources: [],
      latestCleanupFailure: null,
      stepNames: { step: "Step" },
      blockers: ["workflow_unavailable", "context_not_verified"],
      restart: { available: false, reason: "workflow_unavailable" },
      release: { available: false, reason: "workflow_unavailable" },
      allowedActions: ["record_repair", "reconcile", "cancel"],
    });
    expect(view.nodes[0]).toMatchObject({
      stepId: "step",
      canRecordRepair: true,
      sideEffects: "unknown",
      failureClass: "provider",
    });
    expect(view.resume).toMatchObject({ available: false, modes: [] });
  });

  it("reports unconfirmed cleanup only for a run that still holds a reservation", async () => {
    const run = failedRun(
      {},
      {
        session: sessionOf("instance", "pending"),
      },
    );
    const held = await recordingService(
      recordOf(run, { hasReservation: true }),
    ).view("executor", "run");
    expect(held.isCleanupUnconfirmed).toBe(true);
    expect(held.cleanupResources).toEqual([
      { stepId: "step", kind: "local_session", closeout: "pending" },
    ]);
    const released = await recordingService(recordOf(run)).view(
      "executor",
      "run",
    );
    expect(released.isCleanupUnconfirmed).toBe(false);
    expect(released.cleanupResources).toEqual([]);
  });

  it.each([
    [{ stopRequested: true }, "cancelled"],
    [{ status: "cancelled" as const }, "cancelled"],
    [{ status: "running" as const, recovery: undefined }, "running"],
    [{ recovery: undefined }, "failed_terminal"],
    [
      {
        recovery: {
          state: "interrupted" as const,
          requiresReconciliation: true,
        },
      },
      "interrupted",
    ],
  ])("derives the state of %j", async (changes, state) => {
    const view = await recordingService(recordOf(failedRun(changes))).view(
      "executor",
      "run",
    );
    expect(view.state).toBe(state);
  });
});

describe("view of nodes and actions without an execution boundary", () => {
  it("marks reviewed side effects and mode reasons from the recorded capabilities", async () => {
    const run = failedRun({
      steps: [
        failedStep("a", { canResume: true, canLoad: false, adapter: "x" }),
        failedStep("b", { canResume: false, canLoad: false, adapter: "x" }),
        failedStep("c", undefined),
        { ...failedStep("d", undefined), status: "succeeded" },
      ],
    });
    const record = recordOf(run, {
      agentStepIds: ["a", "b", "c"],
      attempts: [
        {
          id: "attempt",
          runId: "run",
          userId: "executor",
          stepId: "a",
          action: "reconcile",
          text: null,
          status: "recorded",
          revision: 1,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    const view = await recordingService(record).view("executor", "run");
    expect(view.nodes.map((node) => node.sideEffects)).toEqual([
      "reviewed",
      "unknown",
      "unknown",
    ]);
    expect(view.nodes.map((node) => node.modes[1].reason)).toEqual([
      "workflow_unavailable",
      "native_capability_unavailable",
      "capabilities_unknown",
    ]);
  });

  it("offers only cancel when no failed agent step exists, and nothing when no repair is possible", async () => {
    const control = await recordingService(
      recordOf(failedRun(), { agentStepIds: [] }),
    ).view("executor", "run");
    expect(control.allowedActions).toEqual(["cancel"]);
    const ended = await recordingService(
      recordOf(failedRun({ recovery: undefined })),
    ).view("executor", "run");
    expect(ended.allowedActions).toEqual([]);
    expect(ended.nodes[0].canRecordRepair).toBe(false);
  });

  it("names the plan revision a continuation adopted", async () => {
    const run = failedRun({
      planRevision: 4,
      continuation: {
        version: 1,
        planRevision: 2,
        adoptedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    const view = await recordingService(recordOf(run)).view("executor", "run");
    expect(view).toMatchObject({ planRevision: 2, currentPlanRevision: 4 });
  });
});

describe("access of the view", () => {
  it("reads only the control state when the history may not be read", async () => {
    const record = recordOf(failedRun());
    const view = await recordingService(record, {
      run: async () => {
        throw NOT_ALLOWED;
      },
    }).view("executor", "run");
    expect(view).toMatchObject({
      runId: "run",
      stepNames: {},
      nodes: [],
      allowedActions: [],
      checkpoint: null,
      resume: { available: false, reason: "workflow_unavailable" },
      blockers: ["workflow_unavailable"],
    });
  });

  it("falls back to content_access_required when nothing else blocks the resume", async () => {
    const run = failedRun();
    const service = executingService(recordOf(run));
    actionsDouble.facts.mockResolvedValue({ facts: factsOf(run) });
    const view = await service.view("executor", "run");
    expect(actionsDouble.facts).toHaveBeenCalledWith("executor", "run", true);
    expect(view.resume.available).toBe(true);
    actionsDouble.facts.mockResolvedValue({ facts: factsOf(run) });
    const hidden = await executingService(recordOf(run), {
      run: async () => {
        throw NOT_ALLOWED;
      },
    }).view("executor", "run");
    expect(hidden.resume).toMatchObject({
      available: false,
      reason: "content_access_required",
    });
    expect(hidden.blockers).toEqual(["content_access_required"]);
  });

  it("filters the nothing-to-release reason from the blockers of the control view", async () => {
    const run = failedRun();
    actionsDouble.facts.mockResolvedValue({
      facts: factsOf(run, { plan: planOf({ canEdit: false }) }),
    });
    const view = await executingService(recordOf(run), {
      run: async () => {
        throw NOT_ALLOWED;
      },
    }).view("executor", "run");
    expect(view.blockers).toEqual(["plan_read_only"]);
  });

  it("rethrows a refusal when no control access exists", async () => {
    await expect(
      recordingService(recordOf(failedRun()), {
        withoutControl: true,
        run: async () => {
          throw NOT_ALLOWED;
        },
      }).view("executor", "run"),
    ).rejects.toBe(NOT_ALLOWED);
  });

  it("rethrows an unexpected failure of the run read", async () => {
    const failure = new Error("storage unavailable");
    await expect(
      recordingService(recordOf(failedRun()), {
        run: async () => {
          throw failure;
        },
      }).view("executor", "run"),
    ).rejects.toBe(failure);
  });
});

describe("cleanup failure of the view", () => {
  const stored = {
    id: "failure",
    createdAt: "2026-01-01T00:00:00.000Z",
    planId: "plan",
    runId: "run",
    planRevision: 1,
    recoveryRevision: 7,
    action: "release" as const,
    attemptId: null,
    stepId: "step",
    kind: "local_session" as const,
    reason: "scan_unavailable" as const,
  };

  it("includes the latest stored failure", async () => {
    const view = await recordingService(recordOf(failedRun()), {
      cleanup: stored,
    }).view("executor", "run");
    expect(view.latestCleanupFailure).toEqual(stored);
  });

  it("reports no failure when none is stored", async () => {
    const view = await recordingService(recordOf(failedRun()), {
      cleanup: null,
    }).view("executor", "run");
    expect(view.latestCleanupFailure).toBeNull();
  });

  it("logs a failed read and answers with a fixed diagnostic error", async () => {
    const failure = new Error("audit unavailable");
    await expect(
      recordingService(recordOf(failedRun()), { cleanup: failure }).view(
        "executor",
        "run",
      ),
    ).rejects.toMatchObject({ code: "diagnostic_unavailable" });
    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentPlanCleanupAudit",
      failure,
    );
  });
});

describe("view of a run another executor started", () => {
  function teamService(
    record: AgentPlanRecoveryRecord,
    team: {
      readable?: boolean;
      hidden?: readonly string[];
      control?: () => Promise<AgentPlanRun>;
      withActions?: boolean;
    },
  ): AgentPlanRecoveryService {
    const { recovery, checkpoints } = repositories(record);
    const { readable = true, hidden = [], control, withActions } = team;
    return new AgentPlanRecoveryService({
      runs: {
        run: async () => record.run,
        ...(readable
          ? { readableRun: async () => readableOf(record.run, hidden) }
          : {}),
        ...(control ? { controlRun: control } : {}),
      },
      recovery,
      checkpoints,
      ...(withActions ? { execution: executionBoundary() } : {}),
    });
  }

  it("denies a reader without a readable run", async () => {
    await expect(
      teamService(recordOf(failedRun()), { readable: false }).view(
        "reader",
        "run",
      ),
    ).rejects.toMatchObject({ code: "access_denied" });
  });

  it("shows the control state when content is hidden", async () => {
    const view = await teamService(recordOf(failedRun()), {
      hidden: ["prompts"],
    }).view("reader", "run");
    expect(view).toMatchObject({ nodes: [], stepNames: {} });
  });

  it("shows the full state without any action", async () => {
    const view = await teamService(recordOf(failedRun()), {}).view(
      "reader",
      "run",
    );
    expect(view.allowedActions).toEqual([]);
    expect(view.stepNames).toEqual({ step: "Step" });
  });

  it("offers recording only to a reader who may not control the run", async () => {
    const view = await teamService(recordOf(failedRun()), {
      withActions: true,
      control: async () => {
        throw NOT_ALLOWED;
      },
    }).view("reader", "run");
    expect(view.restart.reason).toBe("workflow_unavailable");
    expect(actionsDouble.facts).not.toHaveBeenCalled();
  });

  it("rethrows other refusals of the control check", async () => {
    const other = new AgentError("plan_invalid");
    await expect(
      teamService(recordOf(failedRun()), {
        withActions: true,
        control: async () => {
          throw other;
        },
      }).view("reader", "run"),
    ).rejects.toBe(other);
    const failure = new Error("storage");
    await expect(
      teamService(recordOf(failedRun()), {
        withActions: true,
        control: async () => {
          throw failure;
        },
      }).view("reader", "run"),
    ).rejects.toBe(failure);
  });

  it("lets an administrator restart and release but never resume", async () => {
    const run = failedRun();
    actionsDouble.facts.mockResolvedValue({ facts: factsOf(run) });
    const view = await teamService(recordOf(run), {
      withActions: true,
      control: async () => run,
    }).view("admin", "run");
    expect(actionsDouble.facts).toHaveBeenCalledWith("admin", "run", false);
    expect(view.restart.available).toBe(true);
    expect(view.resume.available).toBe(false);
    expect(view.allowedActions).toEqual([]);
  });

  it("checks the facts of a reader without a control check on the service", async () => {
    const run = failedRun();
    actionsDouble.facts.mockResolvedValue({ facts: factsOf(run) });
    const view = await teamService(recordOf(run), { withActions: true }).view(
      "admin",
      "run",
    );
    expect(view.restart.available).toBe(true);
  });
});

describe("checkpoint", () => {
  it("reads through the readable run when the service has one", async () => {
    const record = recordOf(failedRun());
    const { recovery, checkpoints } = repositories(record);
    const readableRun = vi.fn(async () => readableOf(record.run));
    const service = new AgentPlanRecoveryService({
      runs: { run: async () => record.run, readableRun },
      recovery,
      checkpoints,
    });
    await expect(service.checkpoint("reader", "run", 2)).resolves.toBeNull();
    expect(readableRun).toHaveBeenCalledWith("reader", "run");
    expect(checkpoints.find).toHaveBeenCalledWith("run", 2);
  });

  it("falls back to the executor read and the newest version", async () => {
    const service = recordingService(recordOf(failedRun()));
    await expect(service.checkpoint("executor", "run")).resolves.toBeNull();
  });

  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2])(
    "rejects the version %s",
    async (version) => {
      await expect(
        recordingService(recordOf(failedRun())).checkpoint(
          "executor",
          "run",
          version,
        ),
      ).rejects.toBeInstanceOf(AgentPlanRecoveryError);
    },
  );
});
