import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  runOf,
  harness,
  resumeRequest,
  viewOf,
} from "./AgentPlanRecoveryActionsFixture";

import type { AgentPlanCleanupFailure } from "@/definition/AgentPlanCleanupResource";
import type * as PlanningModule from "./AgentPlanRecoveryPlanning";
import type { prepareRecoveredPlan } from "../AgentPlanContinuation";
import type { AgentPlanRun } from "@/definition/AgentPlan";

const mocks = vi.hoisted(() => ({
  requestRemoteCleanup: vi.fn(async () => {}),
  endLocalProcesses: vi.fn(async () => {}),
  reconcileResources: vi.fn(async () => {}),
  readScopeSince: vi.fn(async () => ({ earliestStart: 0 })),
  checkSessionProcesses: vi.fn(
    async (): Promise<{
      confirmed: boolean;
      failure: AgentPlanCleanupFailure | null;
    }> => ({ confirmed: true, failure: null }),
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
  mocks.checkSessionProcesses.mockResolvedValue({
    confirmed: true,
    failure: null,
  });
  mocks.prepareRecoveredPlan.mockImplementation((...args) => args[2]);
});

describe("facts and availability", () => {
  it("reads a control decision through controlRun and an administrator's foreign run", async () => {
    const base = runOf({ userId: "executor" });
    const controlRun = vi.fn(async (...args: [string, string]) =>
      args[1] === base.id ? base : runOf(),
    );
    const { actions } = harness({
      run: base,
      isAdministrator: true,
      dependencies: {
        runs: { run: vi.fn(async () => base), controlRun },
      },
    });
    const { facts } = await actions.facts("admin", base.id, false);
    expect(controlRun).toHaveBeenCalledWith("admin", base.id);
    expect(facts.run.id).toBe(base.id);
  });

  it("falls back to run without controlRun and treats a missing engine probe as active", async () => {
    const { actions, dependencies, run } = harness({
      dependencies: {
        engine: { startRecovered: vi.fn() },
      },
    });
    const { facts } = await actions.facts(run.userId, run.id, false);
    expect(dependencies.runs.run).toHaveBeenCalledOnce();
    expect(facts.isEngineActive).toBe(true);
    expect(facts.branching).toBeDefined();
  });

  it("refuses a foreign user without administrator control", async () => {
    const { actions, run } = harness();
    await expect(actions.facts("other", run.id)).rejects.toMatchObject({
      code: "access_denied",
    });
    await expect(actions.facts("other", run.id, false)).rejects.toMatchObject({
      code: "access_denied",
    });
  });

  it("lists agent nodes, remote agent nodes, groups and event branching of the frozen plan", async () => {
    const run = runOf();
    const plan = viewOf(run);
    const { actions } = harness({
      run,
      snapshot: {
        plan: {
          ...plan,
          edges: [{ from: "a", to: "b", fromPort: "out", toPort: "event-in" }],
        },
        steps: [{ step: { id: "local" } }],
        remoteSteps: [
          { step: { id: "remote-agent", type: "agent" } },
          { step: { id: "remote-script", type: "script" } },
        ],
        groups: [{ id: "group-1" }],
      },
    });
    const { facts } = await actions.facts(run.userId, run.id);
    expect(facts.hasBranching).toBe(true);
    expect(facts.agentStepIds).toEqual(["local", "remote-agent"]);
    expect(facts.groupIds).toEqual(["group-1"]);
  });

  it("reports whether the run could be continued", async () => {
    const { actions, run } = harness();
    await expect(
      actions.availability(run.userId, run.id),
    ).resolves.toMatchObject({ available: true });
  });

  it("returns the recovery revision of a run", async () => {
    const { actions, run } = harness();
    await expect(actions.sourceRevision(run.id)).resolves.toMatchObject({
      revision: 3,
    });
  });
});

describe("stop", () => {
  it("does nothing for a succeeded run", async () => {
    const run = runOf({ status: "succeeded" });
    const { actions, spies } = harness({ run });
    await actions.stop(run.userId, run.id);
    expect(mocks.requestRemoteCleanup).not.toHaveBeenCalled();
    expect(spies.settleStopped).not.toHaveBeenCalled();
  });

  it("only ends the processes of a run an engine still drives", async () => {
    const run = runOf({ status: "running" });
    const { actions, spies } = harness({
      run,
      dependencies: {
        engine: { startRecovered: vi.fn(), isActive: () => true },
      },
    });
    mocks.readScopeSince.mockRejectedValueOnce(new Error("scan"));
    await actions.stop(run.userId, run.id);
    expect(mocks.requestRemoteCleanup).toHaveBeenCalledWith(run);
    expect(mocks.endLocalProcesses).toHaveBeenCalledWith(run, null);
    expect(spies.settleStopped).not.toHaveBeenCalled();
  });

  it("settles an orphaned run and journals the stop", async () => {
    const run = runOf({ status: "running" });
    const { actions, spies } = harness({ run });
    const journal = vi.fn();
    await actions.stop(run.userId, run.id, journal);
    expect(spies.settleStopped).toHaveBeenCalledWith(run, journal);
    expect(spies.releaseChecked).not.toHaveBeenCalled();
  });
});

describe("settling cleanup", () => {
  it("logs a failed scan, proves the cleanup and reconciles leases", async () => {
    const { actions, run, spies } = harness();
    const scanFailure = new Error("scan failed");
    mocks.readScopeSince.mockRejectedValueOnce(scanFailure);
    await actions.resume(resumeRequest(run, {}));
    expect(mocks.logCaughtError).toHaveBeenCalledWith(
      "AgentPlanRecoveryActions",
      scanFailure,
    );
    expect(mocks.endLocalProcesses).toHaveBeenCalledWith(run, null);
    expect(mocks.reconcileResources).toHaveBeenCalledWith(run.id);
    expect(spies.releaseChecked).toHaveBeenCalledOnce();
  });

  const failures: readonly (AgentPlanCleanupFailure | null)[] = [
    null,
    { stepId: "one", kind: "local_session", reason: "processes_remaining" },
  ];
  it.each(failures)(
    "blocks on unconfirmed processes (failure %j)",
    async (failure) => {
      const { actions, run, startRecovered } = harness();
      mocks.checkSessionProcesses.mockResolvedValueOnce({
        confirmed: false,
        failure,
      });
      await expect(actions.resume(resumeRequest(run))).rejects.toMatchObject({
        code: "cleanup_unconfirmed",
      });
      expect(startRecovered).not.toHaveBeenCalled();
    },
  );
});
