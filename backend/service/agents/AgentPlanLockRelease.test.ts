import { expect, it, vi } from "vitest";

import { emptyAgentPlan } from "@/definition/AgentPlan";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";

import {
  forceReleasePlanWorkspaceLocks,
  previewForcedWorkspaceRelease,
  releasePlanWorkspaceLocks,
} from "./AgentPlanLockRelease";
import { AgentPlanLockReleases } from "./AgentPlanLockReleases";
import { AgentPlanWorkspaceLocks } from "./AgentPlanWorkspaceLocks";

import type { AgentPlanRun, AgentPlanView } from "@/definition/AgentPlan";
import type { DatabaseTransaction } from "@/backend/database/Database";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

const run: AgentPlanRun = {
  id: "older-run",
  planId: "plan",
  planRevision: 1,
  planName: "Fixture",
  userId: "previous-owner",
  startedAt: "2026-01-01T00:00:00Z",
  status: "failed",
  stopRequested: false,
  steps: [],
};

function fixture(): {
  plans: Parameters<typeof releasePlanWorkspaceLocks>[0];
  release: ReturnType<typeof vi.fn>;
} {
  const plan: AgentPlanView = {
    ...emptyAgentPlan(),
    projectId: "project",
    revision: 1,
    id: "plan",
    ownerId: "current-owner",
    canEdit: true,
    projectName: "Fixture",
    github: null,
  };
  const release = vi.fn(async () => {});
  return {
    release,
    plans: {
      runs: { find: async () => run },
      access: { require: async () => plan },
      workspaceLocks: { release },
    },
  };
}

it("uses the owner's checked release for a former owner's run and forwards the atomic journal", async () => {
  const { plans, release } = fixture();
  const journal = vi.fn(async () => {});
  await releasePlanWorkspaceLocks(plans, "current-owner", run.id, {
    planId: "plan",
    journal,
  });
  expect(release).toHaveBeenCalledWith(run, "user_requested", journal);
});

it("refuses a mismatched plan before releasing anything", async () => {
  const { plans, release } = fixture();
  await expect(
    releasePlanWorkspaceLocks(plans, "current-owner", run.id, {
      planId: "other-plan",
    }),
  ).rejects.toThrow();
  expect(release).not.toHaveBeenCalled();
});

it("refuses the prior starter after ownership has changed", async () => {
  const { plans, release } = fixture();
  await expect(
    releasePlanWorkspaceLocks(plans, run.userId, run.id),
  ).rejects.toThrow();
  expect(release).not.toHaveBeenCalled();
});

function checkedRelease(): {
  locks: AgentPlanWorkspaceLocks;
  release: ReturnType<typeof vi.fn>;
  owners: ReturnType<typeof vi.fn>;
} {
  const transaction: DatabaseTransaction = {
    query: async () => [],
    execute: async () => {},
  };
  const release = vi.fn(
    async (
      runEntry: AgentPlanRun,
      verify: (connection: DatabaseTransaction) => Promise<void>,
      reason: string,
      journal?: (connection: DatabaseTransaction) => Promise<void>,
    ) => {
      expect(runEntry.id).toBe(run.id);
      expect(reason).toBe("user_requested");
      await verify(transaction);
      await journal?.(transaction);
    },
  );
  const owners = vi.fn<
    ConstructorParameters<
      typeof AgentPlanWorkspaceLocks
    >[0]["repository"]["owners"]
  >(async () => []);
  return {
    release,
    owners,
    locks: new AgentPlanWorkspaceLocks({
      engine: { isActive: () => false },
      resources: { checkEndedLeases: async () => 0 },
      repository: {
        release,
        owners,
        list: async () => [],
        leases: async () => [],
        releaseLease: async () => {},
        releaseOwner: async () => {},
      },
    }),
  };
}

it("does not release or journal an active run", async () => {
  const { locks, release } = checkedRelease();
  const journal = vi.fn(async () => {});
  await expect(
    locks.release({ ...run, status: "running" }, "user_requested", journal),
  ).rejects.toBeInstanceOf(AgentPlanRecoveryError);
  expect(release).not.toHaveBeenCalled();
  expect(journal).not.toHaveBeenCalled();
});

it("keeps the reservation when native ownership has no process-end proof", async () => {
  const { locks, owners } = checkedRelease();
  owners.mockResolvedValue([{ instanceId: "unknown-writer", proof: null }]);
  const journal = vi.fn(async () => {});
  await expect(
    locks.release(run, "user_requested", journal),
  ).rejects.toMatchObject({ code: "cleanup_unconfirmed" });
  expect(journal).not.toHaveBeenCalled();
});

it("commits the journal only after the existing writer checks succeed", async () => {
  const { locks } = checkedRelease();
  const journal = vi.fn(async () => {});
  await locks.release(run, "user_requested", journal);
  expect(journal).toHaveBeenCalledTimes(1);
});

it("refuses a run that does not exist", async () => {
  const { plans, release } = fixture();
  await expect(
    releasePlanWorkspaceLocks(
      { ...plans, runs: { find: async () => null } },
      "current-owner",
      "missing-run",
    ),
  ).rejects.toMatchObject({ code: "plan_run_unavailable" });
  expect(release).not.toHaveBeenCalled();
});

it("refuses to release without workspace locks", async () => {
  const { plans } = fixture();
  await expect(
    releasePlanWorkspaceLocks(
      { runs: plans.runs, access: plans.access },
      "current-owner",
      run.id,
    ),
  ).rejects.toMatchObject({ code: "plan_run_unavailable" });
});

it("releases without a plan binding and without a journal", async () => {
  const { plans, release } = fixture();
  await releasePlanWorkspaceLocks(plans, "current-owner", run.id);
  expect(release).toHaveBeenCalledWith(run, "user_requested", undefined);
});

const administrator: AgentPlanView = {
  ...emptyAgentPlan(),
  id: "plan",
  ownerId: "current-owner",
  projectId: "project",
  revision: 1,
  canEdit: true,
  projectName: "Fixture",
  github: null,
  rights: {
    canRead: true,
    canEdit: true,
    canRun: true,
    canManageTeams: true,
    canChangeOwner: true,
    canDelete: true,
    isAdministrator: true,
    isAdminAccess: false,
  },
};

type ForcedServices = Parameters<typeof previewForcedWorkspaceRelease>[0];
type ForcedRelease = NonNullable<ForcedServices["forcedLockRelease"]>;

function forcedFixture(plan: AgentPlanView = administrator): {
  readonly services: ForcedServices;
  readonly preview: ReturnType<typeof vi.fn<ForcedRelease["preview"]>>;
  readonly release: ReturnType<typeof vi.fn<ForcedRelease["release"]>>;
  readonly require: ReturnType<typeof vi.fn<() => Promise<AgentPlanView>>>;
} {
  const require = vi.fn<() => Promise<AgentPlanView>>(async () => plan);
  const preview = vi.fn<ForcedRelease["preview"]>(async () =>
    double({ runId: run.id }),
  );
  const release = vi.fn<ForcedRelease["release"]>(async (execution) => {
    await execution.verifyActor();
    return ["ws"];
  });
  return {
    preview,
    release,
    require,
    services: {
      runs: { find: async () => run },
      access: { require },
      forcedLockRelease: { preview, release },
    },
  };
}

const OPTIONS = {
  source: "ui",
  reason: "stale",
  previewDigest: "digest",
  isUnverifiedEndConfirmed: true,
} as const;

it("reads the preview of a forced release for an administrator", async () => {
  const { services, preview } = forcedFixture();
  await previewForcedWorkspaceRelease(services, "admin", run.id);
  expect(preview).toHaveBeenCalledWith({
    actorId: "admin",
    plan: administrator,
    runId: run.id,
  });
});

it("forwards a confirmed forced release and rechecks the rights", async () => {
  const { services, release, require } = forcedFixture();
  expect(
    await forceReleasePlanWorkspaceLocks(services, "admin", run.id, {
      ...OPTIONS,
      planId: "plan",
    }),
  ).toEqual(["ws"]);
  expect(release.mock.calls[0]?.[0]).toMatchObject(OPTIONS);
  expect(require).toHaveBeenCalledTimes(2);
});

it("stops when the administrator right was withdrawn meanwhile", async () => {
  const { services, require } = forcedFixture();
  require.mockResolvedValueOnce(administrator).mockResolvedValue({
    ...administrator,
    rights: undefined,
  });
  await expect(
    forceReleasePlanWorkspaceLocks(services, "admin", run.id, OPTIONS),
  ).rejects.toMatchObject({ code: "plan_access_denied" });
});

it("refuses a forced release without the administrator right", async () => {
  const { services, preview, release } = forcedFixture({
    ...administrator,
    rights: undefined,
  });
  await expect(
    previewForcedWorkspaceRelease(services, "owner", run.id),
  ).rejects.toMatchObject({ code: "plan_access_denied" });
  await expect(
    forceReleasePlanWorkspaceLocks(services, "owner", run.id, OPTIONS),
  ).rejects.toMatchObject({ code: "plan_access_denied" });
  expect(preview).not.toHaveBeenCalled();
  expect(release).not.toHaveBeenCalled();
});

it("refuses an unknown run, another plan and a missing service", async () => {
  const { services } = forcedFixture();
  const unknown = { ...services, runs: { find: async () => null } };
  const without = { runs: services.runs, access: services.access };
  for (const attempt of [
    previewForcedWorkspaceRelease(unknown, "admin", run.id),
    previewForcedWorkspaceRelease(services, "admin", run.id, "other"),
    previewForcedWorkspaceRelease(without, "admin", run.id),
    forceReleasePlanWorkspaceLocks(without, "admin", run.id, OPTIONS),
  ])
    await expect(attempt).rejects.toMatchObject({
      code: "plan_run_unavailable",
    });
});

it("offers every release through the plan service", async () => {
  const { services, preview, release } = forcedFixture();
  const locks = { release: vi.fn(async () => {}) };
  const releases = new AgentPlanLockReleases(
    double({
      ...services,
      workspaceLocks: locks,
    }),
  );
  await releases.releaseWorkspaceLocks("current-owner", run.id);
  await releases.previewForcedWorkspaceRelease("admin", run.id, "plan");
  await releases.forceReleaseWorkspaceLocks("admin", run.id, OPTIONS);
  expect(locks.release).toHaveBeenCalledTimes(1);
  expect(preview).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
});
