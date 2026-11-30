import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  removePlanTemporaryRun,
  temporaryPlanRunIds,
} from "@/backend/agents/PlanRunTemporaryDirectory";
import { forceOwnedNamespace } from "@/backend/agents/cli/CliOwnedNamespace";

import { cleanupPlanStartScratch } from "./AgentPlanStartCleanup";

import type { AgentPlanRun } from "@/definition/AgentPlan";

function cast<Target>(value: unknown): Target {
  return value as Target;
}

vi.mock("@/backend/agents/PlanRunTemporaryDirectory", () => ({
  removePlanTemporaryRun: vi.fn(),
  temporaryPlanRunIds: vi.fn(),
}));
vi.mock("@/backend/agents/cli/CliOwnedNamespace", () => ({
  forceOwnedNamespace: vi.fn(),
}));
vi.mock("@/backend/agents/cli/CliProcessScan", () => ({
  endTaggedProcesses: vi.fn(),
}));
vi.mock("@/backend/agents/local/LocalOwnerControl", () => ({
  settleManagedLocalOwner: vi.fn(),
}));
vi.mock("@/backend/service/runner/RunnerServiceSupport", () => ({
  runnerAttemptKey: vi.fn(),
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentPlanRecovery", () => ({ endInterruptedSession: vi.fn() }));
vi.mock("./AgentPlanScriptRecovery", () => ({ endInterruptedScript: vi.fn() }));
vi.mock("./recovery/AgentPlanBootBoundary", () => ({
  hasEndedWithReboot: vi.fn(async () => false),
}));

function runOf(
  id: string,
  planId: string,
  status: string,
  steps: unknown[] = [],
): AgentPlanRun {
  return cast<AgentPlanRun>({ id, planId, status, startedAt: "start", steps });
}

async function scratch(runs: readonly AgentPlanRun[]): Promise<unknown> {
  vi.mocked(temporaryPlanRunIds).mockResolvedValue(runs.map((run) => run.id));
  return cleanupPlanStartScratch({
    planId: "plan",
    startedRunId: "fresh",
    find: async (id) => runs.find((run) => run.id === id) ?? null,
    localOwners: async () => [],
  });
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("cleanupPlanStartScratch", () => {
  it("removes the scratch of ended runs of the plan", async () => {
    await expect(scratch([runOf("old", "plan", "done")])).resolves.toEqual({
      removedRunIds: ["old"],
      unconfirmedRunIds: [],
    });
    expect(removePlanTemporaryRun).toHaveBeenCalledWith("old");
  });

  it("leaves the fresh run, unknown runs, other plans and active runs", async () => {
    vi.mocked(temporaryPlanRunIds).mockResolvedValue([
      "fresh",
      "unknown",
      "other",
      "active",
    ]);
    const known = new Map([
      ["other", runOf("other", "else", "done")],
      ["active", runOf("active", "plan", "running")],
    ]);

    await expect(
      cleanupPlanStartScratch({
        planId: "plan",
        startedRunId: "fresh",
        find: async (id) => known.get(id) ?? null,
        localOwners: async () => [],
      }),
    ).resolves.toEqual({ removedRunIds: [], unconfirmedRunIds: [] });
    expect(removePlanTemporaryRun).not.toHaveBeenCalled();
  });

  it("keeps the scratch of a run whose process end is unconfirmed", async () => {
    vi.mocked(forceOwnedNamespace).mockResolvedValue(false);
    const blocked = runOf("blocked", "plan", "failed", [
      { id: "s", session: { instanceId: "i", processId: 1, namespace: "ns" } },
    ]);

    await expect(scratch([blocked])).resolves.toEqual({
      removedRunIds: [],
      unconfirmedRunIds: ["blocked"],
    });
    expect(removePlanTemporaryRun).not.toHaveBeenCalled();
  });
});
