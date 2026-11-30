import { randomUUID } from "node:crypto";

import { AgentPlanStartCleanupError } from "@/backend/error/AgentPlanStartCleanupError";
import { logEvent, withLogContext } from "@/backend/logging/Logger";
import { isActivePlanRun } from "@/definition/AgentPlanRunState";

import {
  attemptPlanStartCleanup,
  cleanupPlanStartOwner,
  cleanupPlanStartScratch,
} from "./AgentPlanStartCleanup";
import { planWritingWorkspaces } from "./AgentPlanContinuation";
import { sanitizeArtifactText } from "./AgentPlanOutput";

import type { AgentPlanStartResourceRepository } from "@/backend/database/repositories/agent/AgentPlanStartResourceRepository";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type {
  AgentPlanStartOwner,
  AgentPlanResourceRelease,
  AgentPlanResourceStart,
} from "@/definition/AgentPlanResourceRelease";
import type { LocalSessions } from "@/backend/agents/local/LocalSessions";
import type { AcpResourceScheduler } from "./AcpResourceScheduler";
import type { AgentPlanRemoteExecution } from "./AgentPlanRemoteExecution";
import type { AgentPlanSnapshot } from "./AgentPlanSnapshot";
import type { PlanStartScratchOutcome } from "./AgentPlanStartCleanup";

interface StartResourceDependencies {
  /** Without `find` a fresh start cannot read earlier runs, so it leaves their temporary job data alone. */
  readonly repository: Pick<
    AgentPlanStartResourceRepository,
    "conflicts" | "localOwners" | "retire" | "complete"
  > &
    Partial<Pick<AgentPlanStartResourceRepository, "find">>;
  readonly remote?: Pick<AgentPlanRemoteExecution, "cleanupPass">;
  readonly localSessions?: Pick<LocalSessions, "forgetForcedRun">;
  readonly resources?: Pick<AcpResourceScheduler, "forceReleaseRun">;
}

/** Fences an old scheduler under its write queue before cancelling any of its processes. */
export type PlanStartFence = (
  runId: string,
  record: () => Promise<AgentPlanRun>,
) => Promise<void>;

/** Reusable explicit-start takeover; uncertain process cleanup never retains writer ownership. */
export class AgentPlanStartResources {
  private readonly dependencies: StartResourceDependencies;

  public constructor(dependencies: StartResourceDependencies) {
    this.dependencies = dependencies;
  }

  /** Names active owners for the start dialog after the new plan's resources have been authorized. */
  public async owners(
    snapshot: AgentPlanSnapshot,
  ): Promise<readonly AgentPlanStartOwner[]> {
    const owners = await this.dependencies.repository.conflicts(
      snapshot.plan.id,
      planWritingWorkspaces(snapshot),
    );
    return owners
      .filter((owner) => isActivePlanRun(owner.run.status))
      .map(({ run }) => ({
        runId: run.id,
        planName: sanitizeArtifactText(run.planName),
        startedAt: run.startedAt,
      }));
  }

  /**
   * The runs that stand in the way of a call.
   * @remarks
   * A call never ends another run: it neither forces a run of its target plan
   * to close nor takes a resource from its owner. Whoever holds a resource the
   * called run needs, or runs the target plan, keeps it, and the call waits
   * in the queue. Only the resources the calling run itself hands over are
   * free for the call, and only when it hands them over.
   */
  public async blockers(
    snapshot: AgentPlanSnapshot,
  ): Promise<readonly AgentPlanStartOwner[]> {
    const call = snapshot.invocation;
    const owners = await this.dependencies.repository.conflicts(
      snapshot.plan.id,
      planWritingWorkspaces(snapshot),
    );
    return owners
      .filter(({ run }) => !(call?.hasHandover && run.id === call.sourceRunId))
      .map(({ run }) => ({
        runId: run.id,
        planName: sanitizeArtifactText(run.planName),
        startedAt: run.startedAt,
      }));
  }

  /** Retries physical cleanup when an unavailable elected owner reconnects after API-side forced admission. */
  public async reconcile(run: AgentPlanRun): Promise<void> {
    const release = run.resourceReleases?.at(-1);
    if (!release) return;
    const owners = release.processes
      .filter((entry) => entry.kind === "local_session")
      .map((entry) => entry.instanceId);
    const processes = await cleanupPlanStartOwner(
      run,
      owners,
      this.dependencies.remote,
    );
    const confirmed =
      processes.every((entry) => entry.confirmed) &&
      (await this.releaseRuntime(run.id));
    await this.dependencies.repository.complete(
      run.id,
      { ...release, processes: [...processes], confirmed },
      { preserveRevision: true },
    );
  }

  /** Retires every conflicting owner before the new run reserves any resource. */
  public async release(
    run: AgentPlanRun,
    snapshot: AgentPlanSnapshot,
    fence: PlanStartFence,
  ): Promise<readonly string[]> {
    return this.releaseResources(
      {
        id: run.id,
        planId: run.planId,
        userId: run.userId,
        ...(run.origin?.kind === "restart"
          ? { sourceRunId: run.origin.runId }
          : {}),
      },
      planWritingWorkspaces(snapshot),
      fence,
    );
  }

  /**
   * Performs the same takeover for an authorized API start without transferring its private snapshot.
   * @throws {AgentPlanStartCleanupError} When an earlier run of the plan still has temporary job data and its process end is not confirmed.
   * @remarks
   * The first step of the fresh run is only dispatched after this returns, so it
   * starts after the old jobs are confirmed ended and their temporary data is gone.
   */
  public async releaseResources(
    run: AgentPlanResourceStart,
    keys: readonly string[],
    fence: PlanStartFence,
  ): Promise<readonly string[]> {
    const warnings = await this.retireSource(run, keys, fence);
    await this.cleanOldJobData(run, keys);
    return warnings;
  }

  private async retireSource(
    run: AgentPlanResourceStart,
    keys: readonly string[],
    fence: PlanStartFence,
  ): Promise<readonly string[]> {
    const { repository } = this.dependencies;
    // A Start never cancels a newer run or takes another plan's writers.
    // An explicit restart names exactly the predecessor it may retire.
    if (!run.sourceRunId) return [];
    const owners = await repository.conflicts(
      run.planId,
      keys,
      run.sourceRunId,
    );
    const warnings: string[] = [];
    for (const owner of owners) {
      if (owner.run.id !== run.sourceRunId || owner.run.id === run.id) continue;
      const release: AgentPlanResourceRelease = {
        id: randomUUID(),
        userId: run.userId,
        targetRunId: run.id,
        createdAt: new Date().toISOString(),
        resources: [...owner.resources],
        processes: [],
        confirmed: false,
      };
      const options = { preserveRevision: run.sourceRunId === owner.run.id };
      const localOwners = await repository.localOwners(owner.run.id);
      await fence(owner.run.id, () =>
        repository.retire(owner.run.id, release, options),
      );
      const processes = await cleanupPlanStartOwner(
        owner.run,
        localOwners,
        this.dependencies.remote,
      );
      let confirmed = processes.every((process) => process.confirmed);
      if (confirmed) confirmed = await this.releaseRuntime(owner.run.id);
      await repository.complete(
        owner.run.id,
        { ...release, processes: [...processes], confirmed },
        options,
      );
      this.journalRelease(owner.run.id, {
        ...release,
        processes: [...processes],
        confirmed,
      });
      if (!confirmed) warnings.push(owner.run.id);
    }
    return warnings;
  }

  private async cleanOldJobData(
    run: AgentPlanResourceStart,
    keys: readonly string[],
  ): Promise<void> {
    const { repository, remote } = this.dependencies;
    const find = repository.find?.bind(repository);
    if (!find) return;
    // Another holder of the plan or of a needed resource makes admission refuse
    // this start, and a refused start deletes nothing.
    const owners = await repository.conflicts(
      run.planId,
      keys,
      run.sourceRunId,
    );
    if (
      owners.some(
        ({ run: owner }) => owner.id !== run.sourceRunId && owner.id !== run.id,
      )
    )
      return;
    const outcome = await cleanupPlanStartScratch({
      planId: run.planId,
      startedRunId: run.id,
      find,
      localOwners: (runId) => repository.localOwners(runId),
      remote,
    });
    this.journalScratch(run, outcome);
    if (outcome.unconfirmedRunIds.length > 0)
      throw new AgentPlanStartCleanupError(outcome.unconfirmedRunIds);
  }

  private journalScratch(
    run: AgentPlanResourceStart,
    outcome: PlanStartScratchOutcome,
  ): void {
    const { removedRunIds, unconfirmedRunIds } = outcome;
    if (removedRunIds.length + unconfirmedRunIds.length === 0) return;
    withLogContext({ runId: run.id }, () =>
      logEvent({
        level: unconfirmedRunIds.length > 0 ? "warn" : "info",
        event: "agent.run.temporary_data_cleanup",
        component: "AgentPlanStartResources",
        message:
          unconfirmedRunIds.length > 0
            ? "A fresh start waits: an earlier run's process end is not confirmed, so its temporary job data stays"
            : "A fresh start removed the temporary job data of earlier runs",
        metadata: {
          userId: run.userId,
          deleted: removedRunIds.length,
          pending: unconfirmedRunIds.length,
          ...(unconfirmedRunIds[0]
            ? { blockedRunId: unconfirmedRunIds[0] }
            : {}),
        },
      }),
    );
  }

  private async releaseRuntime(runId: string): Promise<boolean> {
    const results = await Promise.all([
      attemptPlanStartCleanup(async () => {
        await this.dependencies.localSessions?.forgetForcedRun(runId);
        return true;
      }),
      attemptPlanStartCleanup(
        async () =>
          (await this.dependencies.resources?.forceReleaseRun(runId)) ?? true,
      ),
    ]);
    return results.every(Boolean);
  }

  private journalRelease(
    runId: string,
    release: AgentPlanResourceRelease,
  ): void {
    const metadata = {
      userId: release.userId,
      origin: release.targetRunId,
      isConfirmed: release.confirmed,
    };
    withLogContext({ runId }, () => {
      logEvent({
        level: release.confirmed ? "info" : "warn",
        event: "agent.run.resources_force_released",
        component: "AgentPlanStartResources",
        message: "A new start forcibly released this run's resources",
        metadata,
      });
      for (const resource of release.resources)
        logEvent({
          level: "info",
          event: "agent.run.resource_force_released",
          component: "AgentPlanStartResources",
          message: "Writing resource forcibly released",
          metadata: { ...metadata, reason: resource },
        });
      for (const process of release.processes)
        logEvent({
          level: process.confirmed ? "info" : "warn",
          event: "agent.run.process_force_ended",
          component: "AgentPlanStartResources",
          message: "Forced process cleanup attempted",
          metadata: {
            ...metadata,
            isConfirmed: process.confirmed,
            sessionId: process.instanceId,
            pid: process.processId,
            kind: process.kind,
          },
        });
    });
  }
}
