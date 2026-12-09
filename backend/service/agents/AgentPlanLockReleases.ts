import { AgentPlanTeamReads } from "./diagnosis/AgentPlanTeamReads";
import {
  forceReleasePlanWorkspaceLocks,
  previewForcedWorkspaceRelease,
  releasePlanWorkspaceLocks,
} from "./AgentPlanLockRelease";

import type { ForcedReleasePreview } from "@/definition/AgentPlanForcedRelease";
import type {
  PlanForcedLockReleaseOptions,
  PlanWorkspaceLockReleaseOptions,
} from "./AgentPlanLockRelease";

/**
 * The release of the reservations of ended runs the plan service offers.
 * @remarks
 * The plan service extends it, like the team-wide reading of runs, so the
 * regular and the forced release sit next to each other without growing the service.
 */
export class AgentPlanLockReleases extends AgentPlanTeamReads {
  /** Releases an ended run's locks only for the current plan owner or active administrator. */
  public async releaseWorkspaceLocks(
    userId: string,
    runId: string,
    options: PlanWorkspaceLockReleaseOptions = {},
  ): Promise<void> {
    await releasePlanWorkspaceLocks(this.dependencies, userId, runId, options);
  }

  /**
   * Reads what a forced release of an ended run's reservations would do, for administrators only.
   * @param userId - The requester; the current administrator rights decide.
   * @param runId - The ended run.
   * @param planId - The plan the caller expects the run to belong to.
   */
  public async previewForcedWorkspaceRelease(
    userId: string,
    runId: string,
    planId?: string,
  ): Promise<ForcedReleasePreview> {
    return previewForcedWorkspaceRelease(
      this.dependencies,
      userId,
      runId,
      planId,
    );
  }

  /**
   * Deletes the reservations of an ended run although its stored closeout is not confirmed.
   * @param userId - The administrator who confirmed a preview.
   * @param runId - The ended run.
   * @param options - The reason, the confirmed preview and the journal committed with the release.
   * @returns The reservations that were deleted.
   */
  public async forceReleaseWorkspaceLocks(
    userId: string,
    runId: string,
    options: PlanForcedLockReleaseOptions,
  ): Promise<readonly string[]> {
    return forceReleasePlanWorkspaceLocks(
      this.dependencies,
      userId,
      runId,
      options,
    );
  }
}
