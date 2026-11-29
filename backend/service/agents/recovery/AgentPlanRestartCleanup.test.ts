import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanRecoveryExecutionRepository } from "@/backend/database/repositories/agent/AgentPlanRecoveryExecutionRepository";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";
import { settleManagedLocalOwner } from "@/backend/agents/local/LocalOwnerControl";

import { checkSessionProcesses } from "../AgentPlanRecovery";
import { cleanupPlanStartOwner } from "../AgentPlanStartCleanup";
import {
  closeRecoveryScripts,
  closeRecoverySessions,
} from "./AgentPlanRecoveryScripts";
import {
  cleanupRestartSource,
  retryRestartCleanup,
} from "./AgentPlanRestartCleanup";
import {
  scenarioIteration,
  scenarioLoop,
  scenarioLoopSession,
  scenarioPlan,
  scenarioRun,
  scenarioScript,
  scenarioSession,
  scenarioStep,
} from "./RecoveryCleanupScenarioFixture";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AcpResourceScheduler } from "../AcpResourceScheduler";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanReleasedProcess } from "@/definition/AgentPlanResourceRelease";
import type { RecoveryActionDependencies } from "./AgentPlanRecoveryActions";

vi.mock("@/backend/agents/local/LocalOwnerControl", () => ({
  settleManagedLocalOwner: vi.fn(),
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("../AgentPlanRecovery", () => ({
  checkSessionProcesses: vi.fn(),
}));
vi.mock("../AgentPlanStartCleanup", () => ({
  cleanupPlanStartOwner: vi.fn(),
}));
vi.mock("./AgentPlanRecoveryScripts", () => ({
  closeRecoveryScripts: vi.fn(),
  closeRecoverySessions: vi.fn(),
}));

const JOB_ID = "00000000-0000-4000-8000-000000000004";

function createExecutions(hasProof: boolean): {
  readonly executions: AgentPlanRecoveryExecutionRepository;
  readonly retire: ReturnType<typeof vi.fn>;
} {
  const unavailable = async (): Promise<never> => {
    throw new Error("Outside this test's boundary");
  };
  const transaction: DatabaseTransaction = {
    execute: unavailable,
    query: async () => [],
  };
  const executions = new AgentPlanRecoveryExecutionRepository({
    query: transaction.query,
    transaction: async <Result>(
      work: (connection: DatabaseTransaction) => Promise<Result>,
    ): Promise<Result> => work(transaction),
  });
  vi.spyOn(executions, "hasRestartProof").mockResolvedValue(hasProof);
  const retire = vi.fn(async () => {});
  vi.spyOn(executions, "retireForRestart").mockImplementation(retire);
  return { executions, retire };
}

function createDependencies(
  overrides: Partial<RecoveryActionDependencies> = {},
  hasProof = false,
): {
  readonly dependencies: RecoveryActionDependencies;
  readonly retire: ReturnType<typeof vi.fn>;
} {
  const { executions, retire } = createExecutions(hasProof);
  const unavailable = async (): Promise<never> => {
    throw new Error("Outside this test's boundary");
  };
  return {
    retire,
    dependencies: {
      workspaceLocks: { release: unavailable },
      runs: { run: unavailable },
      access: { require: async () => scenarioPlan() },
      preparation: { prepare: unavailable },
      engine: { startRecovered: unavailable },
      planRuns: {
        latest: async () => null,
        hasReservation: async () => false,
        release: unavailable,
      },
      checkpoints: { list: async () => [], append: unavailable },
      executions,
      ...overrides,
    },
  };
}

function released(
  instanceId: string,
  confirmed: boolean,
): AgentPlanReleasedProcess {
  return { instanceId, processId: null, kind: "local_session", confirmed };
}

async function failureOf(
  work: Promise<void>,
): Promise<AgentPlanRecoveryError | Error> {
  const error: unknown = await work.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof Error)) throw new Error("Expected a failure");
  return error;
}

beforeEach(() => {
  vi.mocked(settleManagedLocalOwner).mockReset().mockResolvedValue(true);
  vi.mocked(logCaughtError).mockReset();
  vi.mocked(logEvent).mockReset();
  vi.mocked(cleanupPlanStartOwner).mockReset().mockResolvedValue([]);
  vi.mocked(checkSessionProcesses)
    .mockReset()
    .mockResolvedValue({ confirmed: true, failure: null });
  vi.mocked(closeRecoveryScripts)
    .mockReset()
    .mockImplementation(async (run) => run);
  vi.mocked(closeRecoverySessions)
    .mockReset()
    .mockImplementation(async (run) => run);
});

describe("retryRestartCleanup", () => {
  it("returns the first success and retries a failing phase", async () => {
    expect(await retryRestartCleanup("phase", async () => 1)).toBe(1);
    const work = vi
      .fn<() => Promise<number>>()
      .mockRejectedValueOnce(new Error("first"))
      .mockRejectedValueOnce(new Error("second"))
      .mockResolvedValue(3);
    expect(await retryRestartCleanup("phase", work)).toBe(3);
    expect(work).toHaveBeenCalledTimes(3);
    expect(logCaughtError).not.toHaveBeenCalled();
  });

  it("keeps a named cleanup failure and hides every other error", async () => {
    const named = new AgentPlanRecoveryError("cleanup_unconfirmed", {
      stepId: "x",
      kind: "local_script",
      reason: "processes_remaining",
    });
    const kept = vi.fn(async () => {
      throw named;
    });
    await expect(retryRestartCleanup("phase", kept)).rejects.toBe(named);
    expect(kept).toHaveBeenCalledTimes(3);
    expect(logCaughtError).not.toHaveBeenCalled();

    for (const cause of [
      new Error("storage"),
      new AgentPlanRecoveryError("cleanup_unconfirmed"),
    ]) {
      const error = await failureOf(
        retryRestartCleanup("phase", async () => {
          throw cause;
        }).then(() => undefined),
      );
      expect(error).toMatchObject({
        code: "cleanup_unconfirmed",
        cleanupFailure: {
          stepId: "phase",
          kind: "local_session",
          reason: "resource_cleanup_failed",
        },
      });
    }
    expect(logCaughtError).toHaveBeenCalledTimes(2);
  });
});

describe("cleanupRestartSource", () => {
  const run = scenarioRun();

  it("retires a run without any engine, lease or owner dependency", async () => {
    const { dependencies, retire } = createDependencies();
    await cleanupRestartSource(dependencies, run);
    expect(retire).toHaveBeenCalledWith(run);
    expect(cleanupPlanStartOwner).toHaveBeenCalledWith(run, [], undefined);
  });

  it("stops an active engine, settles unproven owners and releases leases", async () => {
    const isActive = vi
      .fn<(runId: string) => Promise<boolean>>()
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    const stop = vi.fn(async () => {});
    const releaseRestart = vi.fn<AcpResourceScheduler["releaseRestart"]>(
      async (...args) => args[2](),
    );
    const withProgress = vi.fn(async (value: AgentPlanRun) => value);
    const { dependencies, retire } = createDependencies(
      {
        engine: {
          startRecovered: async () => {
            throw new Error("no");
          },
          isActive,
          stop,
        },
        restartOwners: { localOwners: async () => ["proven", "open"] },
        resources: {
          reconcile: async () => 0,
          snapshot: () => {
            throw new Error("unused");
          },
          prepareRestart: async () => new Set(["proven"]),
          releaseRestart,
        },
        remoteExecution: { stop: async () => {}, withProgress },
      },
      true,
    );
    await cleanupRestartSource(dependencies, run);
    expect(stop).toHaveBeenCalledWith(run.id);
    expect(settleManagedLocalOwner).toHaveBeenCalledOnce();
    expect(settleManagedLocalOwner).toHaveBeenCalledWith("open");
    expect(releaseRestart).toHaveBeenCalledWith(
      run.id,
      new Set(["proven"]),
      expect.any(Function),
    );
    expect(retire).toHaveBeenCalledWith(run);
    expect(withProgress).toHaveBeenCalledWith({ ...run, steps: [], loops: [] });
  });

  it("fails when the engine stays active after the stop", async () => {
    const stop = vi.fn(async () => {});
    const { dependencies, retire } = createDependencies({
      engine: {
        startRecovered: async () => {
          throw new Error("no");
        },
        isActive: async () => true,
        stop,
      },
    });
    const error = await failureOf(cleanupRestartSource(dependencies, run));
    expect(error).toMatchObject({
      cleanupFailure: { stepId: "stop", reason: "engine_active" },
    });
    expect(stop).toHaveBeenCalledTimes(3);
    expect(retire).not.toHaveBeenCalled();
  });

  it("skips the stop when the engine offers none", async () => {
    const { dependencies } = createDependencies({
      engine: {
        startRecovered: async () => {
          throw new Error("no");
        },
        isActive: async () => true,
      },
    });
    const error = await failureOf(cleanupRestartSource(dependencies, run));
    expect(error).toMatchObject({
      cleanupFailure: { reason: "engine_active" },
    });
  });
});

describe("restart process checks", () => {
  function proofRun(): AgentPlanRun {
    return scenarioRun({
      steps: [
        scenarioStep("session", { session: scenarioSession("proven-id") }),
        scenarioStep("open", { session: scenarioSession("open-id") }),
        scenarioStep("script", { script: scenarioScript("script-id") }),
        scenarioStep("plain"),
      ],
      loops: [
        scenarioLoop(
          "all",
          [
            scenarioIteration(1, "failed", [
              scenarioStep("m", { session: scenarioSession("proven-id") }),
            ]),
          ],
          {
            sessions: [
              scenarioLoopSession("proven-id"),
              scenarioLoopSession(null),
            ],
          },
        ),
        scenarioLoop("none", [], {
          sessions: [scenarioLoopSession("proven-id")],
        }),
        scenarioLoop("empty", [], { sessions: [] }),
      ],
    });
  }

  function withProven(): {
    readonly dependencies: RecoveryActionDependencies;
  } {
    return createDependencies({
      resources: {
        reconcile: async () => 0,
        snapshot: () => {
          throw new Error("unused");
        },
        prepareRestart: async () => new Set(["proven-id"]),
      },
    });
  }

  it("removes the sessions a lease proved before it scans", async () => {
    const { dependencies } = withProven();
    await cleanupRestartSource(dependencies, proofRun());
    const checked = vi.mocked(cleanupPlanStartOwner).mock.calls[0]?.[0];
    expect(checked?.steps[1]?.session?.instanceId).toBe("open-id");
    expect(checked?.steps[0]?.session).toBeNull();
    const [all, none, empty] = checked?.loops ?? [];
    expect(all?.sessions.map((session) => session.instanceId)).toEqual([null]);
    expect(all?.cleanup).toBe("pending");
    expect(all?.iterations[0]?.nodes[0]?.session).toBeNull();
    expect(none).toMatchObject({ sessions: [], cleanup: "confirmed" });
    expect(empty?.cleanup).toBe("pending");
  });
});

describe("restart process failures", () => {
  it("names the step of an unconfirmed process", async () => {
    const { dependencies } = createDependencies();
    const remoteStep = scenarioStep("remote", {
      remote: {
        jobId: JOB_ID,
        sessionId: JOB_ID,
        status: "lost",
        startedAt: null,
        endedAt: null,
        closeout: "pending",
      },
    });
    const processRun = scenarioRun({
      steps: [
        scenarioStep("session", { session: scenarioSession("a") }),
        scenarioStep("script", { script: scenarioScript("b") }),
        remoteStep,
      ],
    });
    const cases: [string, string][] = [
      ["a", "session"],
      ["b", "script"],
      [JOB_ID, "remote"],
      ["unknown", "processes"],
    ];
    for (const [instanceId, stepId] of cases) {
      vi.mocked(cleanupPlanStartOwner).mockResolvedValue([
        released("other", true),
        released(instanceId, false),
      ]);
      const error = await failureOf(
        cleanupRestartSource(dependencies, processRun),
      );
      expect(error).toMatchObject({
        cleanupFailure: { stepId, reason: "processes_remaining" },
      });
    }
  });

  it("fails while a session process check is unconfirmed", async () => {
    const { dependencies } = createDependencies();
    vi.mocked(checkSessionProcesses).mockResolvedValue({
      confirmed: false,
      failure: {
        stepId: "s",
        kind: "local_script",
        reason: "scan_unavailable",
      },
    });
    expect(
      await failureOf(cleanupRestartSource(dependencies, scenarioRun())),
    ).toMatchObject({
      cleanupFailure: { stepId: "s", reason: "scan_unavailable" },
    });
    vi.mocked(checkSessionProcesses).mockResolvedValue({
      confirmed: false,
      failure: null,
    });
    expect(
      await failureOf(cleanupRestartSource(dependencies, scenarioRun())),
    ).toMatchObject({
      cleanupFailure: { stepId: "processes", reason: "processes_remaining" },
    });
  });

  it("requires a remote executor for an unconfirmed remote closeout", async () => {
    const remoteRun = scenarioRun({
      steps: [
        scenarioStep("remote", {
          session: scenarioSession("r", { runnerOwned: true }),
        }),
      ],
    });
    const { dependencies } = createDependencies();
    const error = await failureOf(
      cleanupRestartSource(dependencies, remoteRun),
    );
    expect(error).toMatchObject({
      cleanupFailure: { reason: "resource_cleanup_failed" },
    });
    const withExecutor = createDependencies({
      remoteExecution: { stop: async () => {} },
    });
    await cleanupRestartSource(withExecutor.dependencies, remoteRun);
    expect(withExecutor.retire).toHaveBeenCalledOnce();
  });
});

describe("restart owner settlement", () => {
  it("fails while a recorded local owner is not settled", async () => {
    const owners = { localOwners: async () => ["owner"] };
    for (const [settled, reason] of [
      [null, "owner_unavailable"],
      [false, "cleanup_unconfirmed"],
    ] as const) {
      vi.mocked(settleManagedLocalOwner).mockResolvedValue(settled);
      vi.mocked(logEvent).mockClear();
      const { dependencies, retire } = createDependencies({
        restartOwners: owners,
      });
      const error = await failureOf(
        cleanupRestartSource(dependencies, scenarioRun()),
      );
      expect(error).toMatchObject({ code: "cleanup_unconfirmed" });
      expect(logEvent).toHaveBeenCalledWith(
        expect.objectContaining({ metadata: { reason } }),
      );
      expect(retire).not.toHaveBeenCalled();
    }
  });
});
