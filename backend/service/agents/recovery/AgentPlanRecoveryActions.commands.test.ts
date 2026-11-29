import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanActiveRunError } from "@/backend/error/AgentPlanActiveRunError";
import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanRecoveryReplayed } from "@/backend/error/AgentPlanRecoveryReplayed";

import {
  STARTED,
  transaction,
  checkpointOf,
  harness,
  releaseRequest,
  restartRequest,
  resumeRequest,
  runOf,
  stepResult,
} from "./AgentPlanRecoveryActionsFixture";
import { compatibleRecoverySessions } from "./AgentPlanRecoverySessions";
import {
  releaseOption,
  restartScriptReview,
} from "./AgentPlanRecoveryPlanning";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type * as PlanningModule from "./AgentPlanRecoveryPlanning";
import type * as SessionsModule from "./AgentPlanRecoverySessions";
import type { prepareRecoveredPlan } from "../AgentPlanContinuation";
import type { AgentPlanRun } from "@/definition/AgentPlan";

const mocks = vi.hoisted(() => ({
  requestRemoteCleanup: vi.fn(async () => {}),
  endLocalProcesses: vi.fn(async () => {}),
  reconcileResources: vi.fn(async () => {}),
  readScopeSince: vi.fn(async () => ({ earliestStart: 0 })),
  checkSessionProcesses: vi.fn(
    async (): Promise<{ confirmed: boolean; failure?: never }> => ({
      confirmed: true,
    }),
  ),
  logCaughtError: vi.fn(),
  cleanupRestartSource: vi.fn(async () => {}),
  prepareRecoveredPlan: vi.fn<typeof prepareRecoveredPlan>(),
}));

vi.mock("./AgentPlanRecoveryProcessCleanup", () => ({
  AgentPlanRecoveryProcessCleanup: class {
    public readonly requestRemoteCleanup = mocks.requestRemoteCleanup;
    public readonly endLocalProcesses = mocks.endLocalProcesses;
    public readonly reconcileResources = mocks.reconcileResources;
  },
}));
vi.mock("@/backend/agents/cli/CliProcessScan", () => ({
  readScopeSince: mocks.readScopeSince,
}));
vi.mock("../AgentPlanRecovery", () => ({
  checkSessionProcesses: mocks.checkSessionProcesses,
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logCaughtError,
}));
vi.mock("./AgentPlanRestartCleanup", () => ({
  cleanupRestartSource: mocks.cleanupRestartSource,
}));
vi.mock("../AgentPlanContinuation", () => ({
  prepareRecoveredPlan: mocks.prepareRecoveredPlan,
}));
vi.mock("./AgentPlanRecoveryScripts", () => ({
  closeRecoveryScripts: async (run: AgentPlanRun) => run,
  closeRecoverySessions: async (run: AgentPlanRun) => run,
}));
vi.mock("./AgentPlanRecoverySessions", async (importOriginal) => {
  const original = await importOriginal<typeof SessionsModule>();
  return {
    ...original,
    compatibleRecoverySessions: vi.fn(original.compatibleRecoverySessions),
  };
});
vi.mock("./AgentPlanRecoveryPlanning", async (importOriginal) => {
  const original = await importOriginal<typeof PlanningModule>();
  return {
    ...original,
    releaseOption: vi.fn(original.releaseOption),
    restartScriptReview: vi.fn(original.restartScriptReview),
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.checkSessionProcesses.mockResolvedValue({ confirmed: true });
  mocks.prepareRecoveredPlan.mockImplementation((...args) => args[2]);
});

describe("restart", () => {
  it("returns a replayed or an already continued result without preparing", async () => {
    const { actions, run, spies, prepare } = harness();
    spies.replay.mockResolvedValueOnce(STARTED);
    await expect(actions.restart(restartRequest(run))).resolves.toBe(STARTED);
    spies.continued.mockResolvedValueOnce(STARTED);
    await expect(actions.restart(restartRequest(run))).resolves.toBe(STARTED);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("refuses an unavailable restart", async () => {
    const run = runOf();
    const { actions } = harness({ run, latest: runOf({ planId: run.planId }) });
    await expect(actions.restart(restartRequest(run))).rejects.toMatchObject({
      code: "action_unavailable",
    });
  });

  it("requires a review for scripts with earlier effects", async () => {
    const { actions, run } = harness();
    vi.mocked(restartScriptReview).mockReturnValueOnce(["script-1"]);
    await expect(actions.restart(restartRequest(run))).rejects.toMatchObject({
      code: "review_required",
    });
    vi.mocked(restartScriptReview).mockReturnValueOnce(["script-1"]);
    await expect(
      actions.restart(restartRequest(run, ["script-1"])),
    ).resolves.toMatchObject({ outcome: "started" });
  });

  it("starts the saved plan as a new session run and journals it", async () => {
    const run = runOf({
      steps: [stepResult("one", "failed"), stepResult("two", "paused")],
    });
    const { actions, startRecovered, spies, append } = harness({ run });
    await expect(actions.restart(restartRequest(run))).resolves.toMatchObject({
      outcome: "started",
      runId: "new-run",
    });
    expect(mocks.cleanupRestartSource).toHaveBeenCalledOnce();
    const recovered = startRecovered.mock.calls[0]?.[2];
    expect(recovered).toMatchObject({
      origin: {
        kind: "restart",
        runId: run.id,
        checkpointVersion: null,
        reviewedStepIds: [],
      },
      reused: [],
    });
    expect(spies.record).toHaveBeenCalledOnce();
    expect(append).not.toHaveBeenCalled();
  });

  it("rethrows a preparation failure that is no agent error", async () => {
    const { actions, run, prepare } = harness();
    prepare.mockRejectedValueOnce(new Error("broken"));
    await expect(actions.restart(restartRequest(run))).rejects.toThrow(
      "broken",
    );
  });

  describe("without a dispatchable plan", () => {
    it("cannot reset an engine without logical reset", async () => {
      const { actions, run, prepare } = harness();
      prepare.mockRejectedValueOnce(new AgentError("plan_context_changed"));
      await expect(actions.restart(restartRequest(run))).rejects.toMatchObject({
        code: "action_unavailable",
      });
    });

    it("records the reset, stops the remote work and answers with the replay", async () => {
      const resetLogical = vi.fn(
        async (...args: [string, () => Promise<AgentPlanRun>]) => {
          await args[1]();
        },
      );
      const stop = vi.fn(async () => {});
      const { actions, run, prepare, spies } = harness({
        resetLogical,
        dependencies: {
          remoteExecution: { stop },
        },
      });
      prepare.mockRejectedValue(new AgentError("plan_context_changed"));
      spies.replay.mockResolvedValueOnce(null).mockResolvedValueOnce(STARTED);
      await expect(actions.restart(restartRequest(run))).resolves.toBe(STARTED);
      expect(spies.recordReset).toHaveBeenCalledOnce();
      expect(stop).toHaveBeenCalledWith(run);
    });

    it("fails closed when no reset result was journaled", async () => {
      const resetLogical = vi.fn(async () => {});
      const { actions, run, prepare } = harness({ resetLogical });
      prepare.mockRejectedValue(new AgentError("plan_context_changed"));
      await expect(actions.restart(restartRequest(run))).rejects.toMatchObject({
        code: "checkpoint_invalid",
      });
    });
  });
});

describe("resume", () => {
  it("returns a replayed or an already continued result", async () => {
    const { actions, run, spies, prepare } = harness();
    spies.replay.mockResolvedValueOnce(STARTED);
    await expect(actions.resume(resumeRequest(run))).resolves.toBe(STARTED);
    spies.continued.mockResolvedValueOnce(STARTED);
    await expect(actions.resume(resumeRequest(run))).resolves.toBe(STARTED);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("refuses an unavailable resume", async () => {
    const run = runOf({ status: "succeeded" });
    const { actions } = harness({ run });
    await expect(actions.resume(resumeRequest(run))).rejects.toMatchObject({
      code: "action_unavailable",
    });
  });

  it("takes over reusable results and checkpoints, and releases the leases of the predecessor", async () => {
    const run = runOf({
      endedAt: "2026-01-01T01:00:00.000Z",
      steps: [
        stepResult("done", "succeeded"),
        stepResult("group-1", "succeeded"),
        stepResult("later", "failed"),
      ],
    });
    const releaseForResume = vi.fn(async () => {});
    const { actions, startRecovered, spies, append, dependencies } = harness({
      run,
      checkpoints: [
        checkpointOf("done", run.id),
        checkpointOf("other", run.id),
      ],
      snapshot: {
        plan: { id: run.planId, nodes: [], edges: [] },
        steps: [],
        groups: [{ id: "group-1" }],
      },
      dependencies: {
        resources: {
          reconcile: vi.fn(),
          snapshot: vi.fn(),
          releaseForResume,
        },
      },
    });
    await expect(actions.resume(resumeRequest(run))).resolves.toMatchObject({
      outcome: "started",
    });
    const boundary = mocks.prepareRecoveredPlan.mock.calls[0]?.[0];
    expect(boundary).toMatchObject({
      status: "paused",
      pauseBoundary: {
        pausedAt: run.endedAt,
        completedStepIds: ["done", "group-1"],
        pendingStepIds: ["later"],
      },
    });
    expect(releaseForResume).toHaveBeenCalledWith(run.id);
    expect(spies.releaseChecked).toHaveBeenCalledOnce();
    expect(append).toHaveBeenCalledOnce();
    expect(startRecovered.mock.calls[0]?.[2]).toMatchObject({
      origin: { kind: "resume", checkpointVersion: 7, mode: "new_session" },
    });
    expect(dependencies.resources).toBeDefined();
  });

  it("uses the run start as pause time and skips an absent lease release", async () => {
    const run = runOf();
    const { actions, spies } = harness({ run });
    await actions.resume(resumeRequest(run));
    expect(mocks.prepareRecoveredPlan.mock.calls[0]?.[0]).toMatchObject({
      pauseBoundary: { pausedAt: run.startedAt },
    });
    expect(spies.releaseChecked).toHaveBeenCalledOnce();
  });

  it("settles an automatic continuation without the explicit release", async () => {
    const run = runOf();
    const { actions, startRecovered, spies } = harness({ run });
    await actions.resume(resumeRequest(run, { automaticAttempt: 2 }));
    expect(spies.releaseChecked).toHaveBeenCalledOnce();
    expect(startRecovered.mock.calls[0]?.[2]).toMatchObject({
      origin: { automaticAttempt: 2 },
    });
  });
});

describe("resume sessions", () => {
  it("continues retried sessions natively when the plan allows it", async () => {
    const run = runOf();
    const { actions, startRecovered } = harness({ run });
    vi.mocked(compatibleRecoverySessions).mockReturnValueOnce({
      reused: [],
      retriedStepIds: ["agent"],
      unverifiedStepIds: [],
      resumeSessions: { agent: "session-1" },
      canResumeNatively: true,
    });
    await actions.resume(resumeRequest(run));
    expect(startRecovered.mock.calls[0]?.[1]).toMatchObject({
      recovery: {
        mode: "native_resume",
        resumeSessions: { agent: "session-1" },
      },
    });
  });

  it("rejects a named native resume the sessions do not allow", async () => {
    const run = runOf();
    const { actions, startRecovered } = harness({ run });
    await expect(
      actions.resume(resumeRequest(run, { mode: "native_resume" })),
    ).rejects.toMatchObject({ code: "native_resume_unavailable" });
    expect(startRecovered).not.toHaveBeenCalled();
  });
});

describe("release", () => {
  it("returns a replayed result", async () => {
    const { actions, run, spies } = harness();
    spies.replay.mockResolvedValueOnce(STARTED);
    await expect(actions.release(releaseRequest(run))).resolves.toBe(STARTED);
  });

  it("refuses a release with nothing to release", async () => {
    const { actions, run } = harness();
    await expect(actions.release(releaseRequest(run))).rejects.toMatchObject({
      code: "action_unavailable",
    });
  });

  it("reports an unconfirmed cleanup as such", async () => {
    const { actions, run } = harness({ isReserved: true });
    vi.mocked(releaseOption).mockReturnValueOnce({
      available: false,
      reason: "cleanup_unconfirmed",
    });
    await expect(actions.release(releaseRequest(run))).rejects.toMatchObject({
      code: "cleanup_unconfirmed",
    });
  });

  it("journals the release in the lock transaction", async () => {
    const release = vi.fn(
      async (
        ...args: [
          AgentPlanRun,
          "user_requested",
          (connection: DatabaseTransaction) => Promise<void>,
        ]
      ) => {
        await args[2](transaction);
      },
    );
    const { actions, run, spies } = harness({
      isReserved: true,
      dependencies: { workspaceLocks: { release } },
    });
    await expect(actions.release(releaseRequest(run))).resolves.toMatchObject({
      outcome: "released",
    });
    expect(spies.record).toHaveBeenCalledOnce();
  });

  it("fails closed when the lock release journaled nothing", async () => {
    const { actions, run } = harness({ isReserved: true });
    await expect(actions.release(releaseRequest(run))).rejects.toMatchObject({
      code: "checkpoint_invalid",
    });
  });
});

describe("start", () => {
  it("answers a repeated request inside the transaction with its result", async () => {
    const run = runOf();
    const { actions, spies, append } = harness({ run });
    spies.replay.mockResolvedValueOnce(null).mockResolvedValueOnce(STARTED);
    await expect(actions.resume(resumeRequest(run))).resolves.toBe(STARTED);
    expect(append).not.toHaveBeenCalled();
    expect(new AgentPlanRecoveryReplayed(STARTED).result).toBe(STARTED);
  });

  it("returns the replay found after a failed start", async () => {
    const run = runOf();
    const { actions, startRecovered, spies } = harness({ run });
    startRecovered.mockRejectedValueOnce(new Error("lost"));
    spies.replay.mockResolvedValueOnce(null).mockResolvedValueOnce(STARTED);
    await expect(actions.resume(resumeRequest(run))).resolves.toBe(STARTED);
  });

  it("returns the continuation a concurrent start committed", async () => {
    const run = runOf();
    const { actions, startRecovered, spies } = harness({ run });
    startRecovered.mockRejectedValueOnce(new AgentPlanActiveRunError("other"));
    spies.continued.mockResolvedValueOnce(null).mockResolvedValueOnce(STARTED);
    await expect(actions.resume(resumeRequest(run))).resolves.toBe(STARTED);
  });

  it("rethrows an active-run conflict without a continuation and other failures", async () => {
    const run = runOf();
    const { actions, startRecovered } = harness({ run });
    startRecovered.mockRejectedValueOnce(new AgentPlanActiveRunError("other"));
    await expect(actions.resume(resumeRequest(run))).rejects.toBeInstanceOf(
      AgentPlanActiveRunError,
    );
    startRecovered.mockRejectedValueOnce(new Error("boom"));
    await expect(actions.resume(resumeRequest(run))).rejects.toThrow("boom");
  });

  it("fails closed when the engine never journaled the decision", async () => {
    const run = runOf();
    const { actions, startRecovered } = harness({ run });
    startRecovered.mockResolvedValueOnce(runOf());
    await expect(actions.resume(resumeRequest(run))).rejects.toMatchObject({
      code: "checkpoint_invalid",
    });
  });

  it("calls the caller's journal in the creating transaction", async () => {
    const run = runOf();
    const { actions } = harness({ run });
    const journal = vi.fn(async () => {});
    await actions.resume({ ...resumeRequest(run), journal });
    expect(journal).toHaveBeenCalledOnce();
  });

  it("refuses to journal a command that is no executing decision", () => {
    const run = runOf();
    const { actions } = harness({ run });
    const execution: unknown = Reflect.get(actions, "execution");
    if (typeof execution !== "function") throw new Error("missing method");
    const request = {
      ...releaseRequest(run),
      command: { action: "cancel" as const, idempotencyKey: "k" },
    };
    expect(() =>
      Reflect.apply(execution, actions, [request, STARTED, null]),
    ).toThrow();
  });
});
