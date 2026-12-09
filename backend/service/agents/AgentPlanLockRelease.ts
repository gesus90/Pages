import { AgentError } from "@/backend/error/AgentErrors";
import { canForceReleasePlanWorkspaceLocks } from "@/definition/AgentPlanForcedRelease";
import { canReleasePlanWorkspaceLocks } from "@/definition/AgentPlanWorkspaceLock";

import type { PlanDependencies } from "./AgentPlanDependencies";
import type { ForcedReleaseTarget } from "./AgentPlanForcedLockRelease";
import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AgentPlanView } from "@/definition/AgentPlan";
import type {
  ForcedReleasePreview,
  ForcedReleaseSource,
} from "@/definition/AgentPlanForcedRelease";

/** Optional target binding and audit committed in the reservation release transaction. */
export interface PlanWorkspaceLockReleaseOptions {
  readonly planId?: string;
  readonly journal?: (transaction: DatabaseTransaction) => Promise<void>;
}

/** Releases an ended run's locks after checking the caller's access. */
export async function releasePlanWorkspaceLocks(
  dependencies: {
    readonly runs: Pick<PlanDependencies["runs"], "find">;
    readonly access: Pick<PlanDependencies["access"], "require">;
    readonly workspaceLocks?: Pick<
      NonNullable<PlanDependencies["workspaceLocks"]>,
      "release"
    >;
  },
  userId: string,
  runId: string,
  options: PlanWorkspaceLockReleaseOptions = {},
): Promise<void> {
  const run = await dependencies.runs.find(runId);
  if (!run) throw new AgentError("plan_run_unavailable");
  const plan = await dependencies.access.require(userId, run.planId);
  if (options.planId !== undefined && options.planId !== run.planId)
    throw new AgentError("plan_run_unavailable");
  if (!canReleasePlanWorkspaceLocks(plan, userId))
    throw new AgentError("plan_access_denied");
  if (!dependencies.workspaceLocks)
    throw new AgentError("plan_run_unavailable");
  await dependencies.workspaceLocks.release(
    run,
    "user_requested",
    options.journal,
  );
}

/** What a forced release needs from the plan service: runs, plan access and the forced release itself. */
interface ForcedLockReleaseServices {
  readonly runs: Pick<PlanDependencies["runs"], "find">;
  readonly access: Pick<PlanDependencies["access"], "require">;
  readonly forcedLockRelease?: PlanDependencies["forcedLockRelease"];
}

/** The decision of an administrator on one forced release, with what binds it to its preview. */
export interface PlanForcedLockReleaseOptions {
  readonly planId?: string;
  readonly source: ForcedReleaseSource;
  readonly reason: string;
  readonly previewDigest: string;
  readonly isUnverifiedEndConfirmed: boolean;
  readonly journal?: (
    transaction: DatabaseTransaction,
    released: readonly string[],
  ) => Promise<void>;
}

async function requireForcedReleaseAdministrator(
  dependencies: ForcedLockReleaseServices,
  userId: string,
  planId: string,
): Promise<AgentPlanView> {
  const plan = await dependencies.access.require(userId, planId);
  if (!canForceReleasePlanWorkspaceLocks(plan))
    throw new AgentError("plan_access_denied");
  return plan;
}

async function forcedReleaseTarget(
  dependencies: ForcedLockReleaseServices,
  userId: string,
  runId: string,
  planId: string | undefined,
): Promise<ForcedReleaseTarget> {
  const run = await dependencies.runs.find(runId);
  if (!run) throw new AgentError("plan_run_unavailable");
  const plan = await requireForcedReleaseAdministrator(
    dependencies,
    userId,
    run.planId,
  );
  if (planId !== undefined && planId !== run.planId)
    throw new AgentError("plan_run_unavailable");
  return { actorId: userId, plan, runId: run.id };
}

/**
 * Reads the facts of a forced release for an administrator without changing anything.
 * @param dependencies - The runs, the plan access and the forced release.
 * @param userId - The requester; only a current administrator reads it.
 * @param runId - The ended run whose reservations are asked about.
 * @param planId - The plan the caller expects the run to belong to.
 * @throws {AgentError} `plan_access_denied` for anyone but an administrator,
 * `plan_run_unavailable` for an unknown run or a run of another plan.
 */
export async function previewForcedWorkspaceRelease(
  dependencies: ForcedLockReleaseServices,
  userId: string,
  runId: string,
  planId?: string,
): Promise<ForcedReleasePreview> {
  const target = await forcedReleaseTarget(dependencies, userId, runId, planId);
  if (!dependencies.forcedLockRelease)
    throw new AgentError("plan_run_unavailable");
  return dependencies.forcedLockRelease.preview(target);
}

/**
 * Deletes the reservations of an ended run for an administrator who confirmed a preview.
 * @param dependencies - The runs, the plan access and the forced release.
 * @param userId - The requester; the current rights are read again for every check.
 * @param runId - The ended run whose reservations are deleted.
 * @param options - The reason, the preview the confirmation belongs to and the journal.
 * @returns The reservations that were deleted.
 * @throws {AgentError} `plan_access_denied` for anyone but an administrator.
 */
export async function forceReleasePlanWorkspaceLocks(
  dependencies: ForcedLockReleaseServices,
  userId: string,
  runId: string,
  options: PlanForcedLockReleaseOptions,
): Promise<readonly string[]> {
  const target = await forcedReleaseTarget(
    dependencies,
    userId,
    runId,
    options.planId,
  );
  if (!dependencies.forcedLockRelease)
    throw new AgentError("plan_run_unavailable");
  return dependencies.forcedLockRelease.release({
    target,
    source: options.source,
    reason: options.reason,
    previewDigest: options.previewDigest,
    isUnverifiedEndConfirmed: options.isUnverifiedEndConfirmed,
    verifyActor: async () => {
      await requireForcedReleaseAdministrator(
        dependencies,
        userId,
        target.plan.id,
      );
    },
    journal: options.journal,
  });
}
