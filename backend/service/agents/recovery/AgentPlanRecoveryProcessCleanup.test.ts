import { beforeEach, describe, expect, it, vi } from "vitest";

import { endTaggedProcesses } from "@/backend/agents/cli/CliProcessScan";
import { logCaughtError } from "@/backend/logging/Logger";
import { settleOwnedNamespace } from "@/backend/agents/cli/CliOwnedNamespace";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";

import { AgentPlanRecoveryProcessCleanup } from "./AgentPlanRecoveryProcessCleanup";
import {
  scenarioExecution,
  scenarioIteration,
  scenarioLoop,
  scenarioRun,
  scenarioScript,
  scenarioSession,
  scenarioStep,
} from "./RecoveryCleanupScenarioFixture";

import type { AcpResourceSnapshot } from "@/definition/AcpResource";
import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { RecoveryCleanupDependencies } from "./AgentPlanRecoveryProcessCleanup";

vi.mock("@/backend/agents/cli/CliProcessScan", () => ({
  endTaggedProcesses: vi.fn(),
}));
vi.mock("@/backend/agents/cli/CliOwnedNamespace", () => ({
  settleOwnedNamespace: vi.fn(),
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
}));

const JOB_ID = "00000000-0000-4000-8000-000000000003";
const NAMESPACE = { pid: 10, uid: 1000, start: 5, boot: "boot" };

function snapshotOf(
  overrides: Partial<AcpResourceSnapshot> = {},
): AcpResourceSnapshot {
  return {
    options: {
      maxConcurrentAcpSessions: 2,
      memoryAwareScheduling: false,
      minimumAvailableMemory: 0,
      queueDiscipline: "fifo",
    },
    limitSource: "default",
    availableMemory: null,
    problem: null,
    active: [],
    waiting: [],
    ...overrides,
  };
}

function runOfSteps(...steps: AgentPlanStepResult[]): AgentPlanRun {
  return scenarioRun({ steps });
}

async function failureOf(work: Promise<void>): Promise<AgentPlanRecoveryError> {
  const error: unknown = await work.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof AgentPlanRecoveryError))
    throw new Error("Expected a recovery error");
  return error;
}

beforeEach(() => {
  vi.mocked(endTaggedProcesses).mockReset();
  vi.mocked(settleOwnedNamespace).mockReset();
  vi.mocked(logCaughtError).mockReset();
});

describe("requestRemoteCleanup", () => {
  const remoteStep = scenarioStep("remote", {
    session: scenarioSession("i", {
      runnerOwned: true,
      closeout: "pending",
    }),
  });

  it("stops the remote executor while a closeout is unconfirmed", async () => {
    const stop = vi.fn(async () => {});
    const cleanup = new AgentPlanRecoveryProcessCleanup({
      remoteExecution: { stop },
    });
    const job = {
      connectionId: JOB_ID,
      jobId: JOB_ID,
      attemptId: JOB_ID,
      stepId: "a",
      ownerStepId: "a",
      status: "lost" as const,
      closeout: "pending" as const,
    };
    await cleanup.requestRemoteCleanup(scenarioRun({ runnerJobs: [job] }));
    await cleanup.requestRemoteCleanup(runOfSteps(remoteStep));
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it("does nothing when every closeout is confirmed or no executor exists", async () => {
    const stop = vi.fn(async () => {});
    const cleanup = new AgentPlanRecoveryProcessCleanup({
      remoteExecution: { stop },
    });
    await cleanup.requestRemoteCleanup(
      scenarioRun({
        runnerJobs: [
          {
            connectionId: JOB_ID,
            jobId: JOB_ID,
            attemptId: JOB_ID,
            stepId: "a",
            ownerStepId: "a",
            status: "completed",
            closeout: "confirmed",
          },
        ],
      }),
    );
    expect(stop).not.toHaveBeenCalled();
    await new AgentPlanRecoveryProcessCleanup({}).requestRemoteCleanup(
      runOfSteps(remoteStep),
    );
  });
});

describe("endLocalProcesses", () => {
  const cleanup = new AgentPlanRecoveryProcessCleanup({});

  it("skips steps without a local process to settle", async () => {
    const run = scenarioRun({
      steps: [
        scenarioStep("owned", {
          session: scenarioSession("a", { runnerOwned: true }),
        }),
        scenarioStep("job", {
          session: scenarioSession("b", {
            runnerJob: {
              connectionId: JOB_ID,
              jobId: JOB_ID,
              attemptId: JOB_ID,
            },
          }),
        }),
        scenarioStep("remote", {
          session: scenarioSession("c"),
          execution: scenarioExecution({
            kind: "remote",
            connectionId: "c",
            connectionRevision: 1,
            connectionName: "c",
            workspaceId: "w",
            workspaceRevision: 1,
            workspaceName: "w",
            path: "/w",
          }),
        }),
        scenarioStep("script", {
          session: scenarioSession("d"),
          script: scenarioScript("d"),
        }),
        scenarioStep("none"),
        scenarioStep("confirmed", {
          session: scenarioSession("e", { closeout: "confirmed" }),
        }),
        scenarioStep("unscanned", {
          session: scenarioSession("f", { closeout: "not_needed" }),
        }),
      ],
    });
    await cleanup.endLocalProcesses(run, null);
    expect(endTaggedProcesses).not.toHaveBeenCalled();
    expect(settleOwnedNamespace).not.toHaveBeenCalled();
  });

  it("scans tagged processes of sessions without a namespace, loops included", async () => {
    vi.mocked(endTaggedProcesses).mockResolvedValue({ found: 1, remaining: 0 });
    const run = scenarioRun({
      steps: [
        scenarioStep("plain", { session: scenarioSession("plain-id") }),
        scenarioStep("api", {
          session: scenarioSession("api-id", {
            runner: "api",
            namespace: NAMESPACE,
          }),
        }),
      ],
      loops: [
        scenarioLoop("loop", [
          scenarioIteration(1, "failed", [
            scenarioStep("member", { session: scenarioSession("member-id") }),
          ]),
        ]),
      ],
    });
    const scope = { earliestStart: 1 };
    await cleanup.endLocalProcesses(run, scope);
    expect(
      vi.mocked(endTaggedProcesses).mock.calls.map(([tag]) => tag),
    ).toEqual(["plain-id", "api-id", "member-id"]);
    expect(vi.mocked(endTaggedProcesses).mock.calls[0]?.[1]).toBe(scope);
  });

  it("settles the namespace of a native session", async () => {
    vi.mocked(settleOwnedNamespace).mockResolvedValue(true);
    const run = runOfSteps(
      scenarioStep("ns", {
        session: scenarioSession("ns-id", { namespace: NAMESPACE }),
      }),
    );
    await cleanup.endLocalProcesses(run, null);
    expect(settleOwnedNamespace).toHaveBeenCalledWith(NAMESPACE, "ns-id");
  });
});

describe("endLocalProcesses failures", () => {
  const cleanup = new AgentPlanRecoveryProcessCleanup({});

  it("fails closed while processes remain", async () => {
    vi.mocked(settleOwnedNamespace).mockResolvedValue(false);
    vi.mocked(endTaggedProcesses).mockResolvedValue({ found: 2, remaining: 1 });
    const expected = {
      stepId: "ns",
      kind: "local_session",
      reason: "processes_remaining",
    };
    const namespaced = runOfSteps(
      scenarioStep("ns", {
        session: scenarioSession("ns-id", { namespace: NAMESPACE }),
      }),
    );
    expect(
      (await failureOf(cleanup.endLocalProcesses(namespaced, null)))
        .cleanupFailure,
    ).toEqual(expected);
    const tagged = runOfSteps(
      scenarioStep("ns", { session: scenarioSession("ns-id") }),
    );
    expect(
      (await failureOf(cleanup.endLocalProcesses(tagged, null))).cleanupFailure,
    ).toEqual(expected);
  });

  it("reports an unreadable process scan with its reason", async () => {
    const run = runOfSteps(
      scenarioStep("s", { session: scenarioSession("s-id") }),
    );
    vi.mocked(endTaggedProcesses).mockRejectedValueOnce(
      Object.assign(new Error("denied"), { code: "EACCES" }),
    );
    const denied = await failureOf(cleanup.endLocalProcesses(run, null));
    expect(denied.cleanupFailure).toEqual({
      stepId: "s",
      kind: "local_session",
      reason: "scan_access_denied",
    });
    vi.mocked(endTaggedProcesses).mockRejectedValueOnce(new Error("boom"));
    const unavailable = await failureOf(cleanup.endLocalProcesses(run, null));
    expect(unavailable.cleanupFailure?.reason).toBe("scan_unavailable");
    expect(logCaughtError).toHaveBeenCalledTimes(2);
  });
});

describe("reconcileResources", () => {
  function cleanupWith(
    resources: RecoveryCleanupDependencies["resources"],
  ): AgentPlanRecoveryProcessCleanup {
    return new AgentPlanRecoveryProcessCleanup({ resources });
  }

  it("accepts a run without scheduler and a run without leases", async () => {
    await new AgentPlanRecoveryProcessCleanup({}).reconcileResources("run-1");
    const reconcile = vi.fn(async () => 0);
    await cleanupWith({
      reconcile,
      snapshot: () => snapshotOf(),
    }).reconcileResources("run-1");
    expect(reconcile).toHaveBeenCalledWith("run-1");
  });

  it("fails closed while a lease remains or the scheduler has a problem", async () => {
    const active = {
      instanceId: "i",
      userId: "u",
      provider: "codex_cli" as const,
      runId: "run-1",
      stepId: null,
      state: "running" as const,
      since: "2026-01-01T00:00:00.000Z",
      isPaused: false,
    };
    const states: [number, AcpResourceSnapshot][] = [
      [1, snapshotOf()],
      [0, snapshotOf({ problem: "storage" })],
      [0, snapshotOf({ active: [active] })],
    ];
    for (const [remaining, snapshot] of states) {
      const cleanup = cleanupWith({
        reconcile: async () => remaining,
        snapshot: () => snapshot,
      });
      const error = await failureOf(cleanup.reconcileResources("run-1"));
      expect(error.code).toBe("cleanup_unconfirmed");
    }
    expect(logCaughtError).not.toHaveBeenCalled();
    await cleanupWith({
      reconcile: async () => 0,
      snapshot: () => snapshotOf({ active: [{ ...active, runId: "other" }] }),
    }).reconcileResources("run-1");
  });

  it("maps an unreadable scheduler to an unconfirmed cleanup", async () => {
    const cleanup = cleanupWith({
      reconcile: async () => {
        throw new Error("storage down");
      },
      snapshot: () => snapshotOf(),
    });
    const error = await failureOf(cleanup.reconcileResources("run-1"));
    expect(error.code).toBe("cleanup_unconfirmed");
    expect(logCaughtError).toHaveBeenCalledOnce();
  });
});
