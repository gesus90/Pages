import { withoutReadScope } from "@/backend/database/ReadScope";
import { withBackgroundDatabaseWork } from "@/backend/database/executor/DatabaseWorkContext";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";
import { logCaughtError } from "@/backend/logging/Logger";
import { registerShutdownTask } from "@/backend/runtime/ProcessLifecycle";
import {
  allPlanRunResults,
  hasUnconfirmedLoopCloseout,
} from "@/definition/AgentPlanLoopResults";
import { hasOpenRemoteCloseout } from "@/definition/AgentPlanRemoteCloseout";
import { isActivePlanRun } from "@/definition/AgentPlanRunState";
import { PLAN_LOCK_WARNING_AGE_MS } from "@/definition/AgentPlanWorkspaceLock";

import {
  checkPlanWriters,
  hasEndedWriter,
  hasNoLeaseWriter,
} from "./AgentPlanWriterProcesses";
import {
  expandedPlanWriteResources,
  planWriterResourcesCollide,
} from "./AgentPlanWriterResources";
import { sharedAgentPlanRunObservers } from "./AgentPlanRunObservers";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AgentPlanWorkspaceLockRepository } from "@/backend/database/repositories/agent/AgentPlanWorkspaceLockRepository";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AcpResourceRecord } from "@/definition/AcpResource";
import type { AgentPlanCleanupFailure } from "@/definition/AgentPlanCleanupResource";
import type { AgentPlanWorkspaceLock } from "@/definition/AgentPlanWorkspaceLock";
import type { AcpResourceScheduler } from "./AcpResourceScheduler";
import type { AgentPlanRemoteExecution } from "./AgentPlanRemoteExecution";
import type { PlanRunEnginePort } from "./runs/PlanRunEnginePort";

interface LockDependencies {
  readonly repository: Pick<
    AgentPlanWorkspaceLockRepository,
    "list" | "release" | "owners" | "leases" | "releaseLease" | "releaseOwner"
  >;
  readonly resources: Pick<AcpResourceScheduler, "checkEndedLeases">;
  readonly engine: Pick<PlanRunEnginePort, "isActive">;
  /** Replays the runner journal's closeout facts onto an ended run; absent without runner execution. */
  readonly runnerCloseout?: Pick<AgentPlanRemoteExecution, "reconcileCloseout">;
}

/** The questions about a visible holder beyond its regular release. */
interface HolderRights {
  /** Whether the reader may force-release an ended holder. */
  readonly canForceRelease?: (run: AgentPlanRun) => Promise<boolean>;
  /** Whether the reader may stop the holding run itself. */
  readonly canStop?: (run: AgentPlanRun) => Promise<boolean>;
}

/** Whether a runner claim, a remote attempt or a loop of the run still lacks a recorded closeout. */
function hasOpenRunnerCloseout(run: AgentPlanRun): boolean {
  return hasOpenRemoteCloseout(run) || hasUnconfirmedLoopCloseout(run);
}

/** The node a reservation was made for; a reservation made before any node leaves the blocker unnamed. */
function leaseBlocker(
  lease: AcpResourceRecord,
): AgentPlanCleanupFailure | undefined {
  if (lease.stepId === null) return undefined;
  return {
    stepId: lease.stepId,
    kind: "local_session",
    reason: "worker_unit_active",
  };
}

/** The recorded node of a native owner; a run that names no such node leaves the blocker unnamed. */
function ownerBlocker(
  run: AgentPlanRun,
  instanceId: string,
): AgentPlanCleanupFailure | undefined {
  const step = allPlanRunResults(run).find(
    (entry) =>
      entry.session?.instanceId === instanceId ||
      entry.script?.instanceId === instanceId,
  );
  if (!step) return undefined;
  const isScript = step.script?.instanceId === instanceId;
  return {
    stepId: step.id,
    kind: isScript ? "local_script" : "local_session",
    reason: "worker_unit_active",
  };
}

function lockReason(run: AgentPlanRun): AgentPlanWorkspaceLock["reason"] {
  if (isActivePlanRun(run.status)) return "active";
  if (run.status === "failed" || run.status === "work_done_closeout_open")
    return "resumable";
  return "cleanup";
}

/** The public facts of one visible holder; an active run can be neither released nor force-released. */
function lockView(
  run: AgentPlanRun,
  acquiredAt: string,
  rights: Pick<
    AgentPlanWorkspaceLock,
    "canRelease" | "canForceRelease" | "canStop"
  >,
): AgentPlanWorkspaceLock {
  const isActive = isActivePlanRun(run.status);
  const isResumable =
    run.status === "failed" || run.status === "work_done_closeout_open";
  const ageMilliseconds = Math.max(0, Date.now() - Date.parse(acquiredAt));
  return {
    runId: run.id,
    planId: run.planId,
    status: run.status,
    acquiredAt,
    ageMilliseconds,
    reason: lockReason(run),
    isOverdue: isResumable && ageMilliseconds >= PLAN_LOCK_WARNING_AGE_MS,
    canRelease: !isActive && rights.canRelease,
    canForceRelease: !isActive && rights.canForceRelease,
    canStop: rights.canStop,
  };
}

/** One release path for an explicit UI decision and automatic end/startup reconciliation. */
export class AgentPlanWorkspaceLocks {
  private readonly dependencies: LockDependencies;
  private running: Promise<void> | null = null;

  public constructor(dependencies: LockDependencies) {
    this.dependencies = dependencies;
  }

  /** Starts after recovery, then checks periodically and after committed terminal progress. */
  public async start(): Promise<void> {
    await this.reconcile();
    const removeObserver = sharedAgentPlanRunObservers().add({
      runChanged: (previous, next) => {
        void previous;
        if (next.status === "succeeded" || next.status === "cancelled")
          setImmediate(() => void withoutReadScope(() => this.reconcile()));
      },
    });
    const timer = setInterval(() => void this.reconcile(), 30_000);
    timer.unref();
    registerShutdownTask(
      async () => {
        clearInterval(timer);
        removeObserver();
        await this.running;
      },
      { step: "plan_workspace_locks" },
    );
  }

  /** Releases only non-continuable ended runs; a failed or closeout-open run keeps its reservation. */
  public reconcile(): Promise<void> {
    this.running ??= withBackgroundDatabaseWork(
      "plan_workspace_locks",
      async () => {
        try {
          await this.dependencies.resources.checkEndedLeases();
          const owners = await this.dependencies.repository.list();
          const runs = new Map(
            owners.map((entry) => [entry.run.id, entry.run]),
          );
          for (const run of runs.values()) {
            if (run.status !== "succeeded" && run.status !== "cancelled")
              continue;
            await this.releaseEnded(run);
          }
        } catch (error: unknown) {
          logCaughtError("AgentPlanWorkspaceLocks", error);
        }
      },
    ).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /**
   * Safe public metadata; callers authorize each holder before exposing its identifier.
   * @param planId - The plan whose reservations and colliding ones are listed.
   * @param resources - The write resources the plan needs.
   * @param permission - Whether the reader may release a holder; `null` hides the holder.
   * @param rights - What else the reader may do with a visible holder; an absent question means never.
   */
  public async views(
    planId: string,
    resources: readonly string[],
    permission: (run: AgentPlanRun) => Promise<boolean | null>,
    rights: HolderRights = {},
  ): Promise<readonly AgentPlanWorkspaceLock[]> {
    const entries = await this.dependencies.repository.list();
    const keys = await expandedPlanWriteResources(resources);
    const grouped = new Map<string, (typeof entries)[number]>();
    for (const entry of entries) {
      const isRelated =
        entry.run.planId === planId ||
        keys.some((key) => planWriterResourcesCollide(entry.resource, key));
      if (isRelated && !grouped.has(entry.run.id))
        grouped.set(entry.run.id, entry);
    }
    const views: AgentPlanWorkspaceLock[] = [];
    for (const { run, acquiredAt } of grouped.values()) {
      const canRelease = await permission(run);
      if (canRelease === null) continue;
      views.push(
        lockView(run, acquiredAt, {
          canRelease,
          canForceRelease: (await rights.canForceRelease?.(run)) ?? false,
          // The holder's own Stop, independent of a newer run of its plan.
          canStop: (await rights.canStop?.(run)) ?? false,
        }),
      );
    }
    return views;
  }

  /**
   * Refuses live writers without stopping them, then rechecks ownership inside the transaction.
   * @throws {AgentPlanRecoveryError} `cleanup_unconfirmed` with the first attempt
   * whose end is not proven, `action_unavailable` while the run is active.
   */
  public async release(
    run: AgentPlanRun,
    reason = "user_requested",
    journal?: (transaction: DatabaseTransaction) => Promise<void>,
  ): Promise<void> {
    if (
      isActivePlanRun(run.status) ||
      (await this.dependencies.engine.isActive(run.id))
    )
      throw new AgentPlanRecoveryError("action_unavailable");
    const current = await this.withRunnerCloseout(run);
    await this.dependencies.resources.checkEndedLeases();
    await this.dependencies.repository.release(
      current,
      async (transaction) => {
        const ended = await this.releaseNativeOwners(transaction, current);
        const leases = await this.dependencies.repository.leases(
          transaction,
          current.id,
        );
        for (const lease of leases) {
          if (!(await hasNoLeaseWriter(lease)))
            throw new AgentPlanRecoveryError(
              "cleanup_unconfirmed",
              leaseBlocker(lease),
            );
          await this.dependencies.repository.releaseLease(transaction, lease);
          ended.add(lease.instanceId);
        }
        // Prepare can persist its lease before the step received that process identity.
        const writers = await checkPlanWriters(current, ended);
        if (!writers.hasEnded)
          throw new AgentPlanRecoveryError(
            "cleanup_unconfirmed",
            writers.blocker,
          );
      },
      reason,
      journal,
    );
  }

  private async releaseEnded(run: AgentPlanRun): Promise<void> {
    try {
      await this.release(run, "ended_resources_settled");
    } catch (error: unknown) {
      if (!(error instanceof AgentPlanRecoveryError))
        logCaughtError("AgentPlanWorkspaceLocks", error);
    }
  }

  /** Reads the closeout facts the runner journal holds for the run's exact claims; the stored run stays decisive when they are unavailable. */
  private async withRunnerCloseout(run: AgentPlanRun): Promise<AgentPlanRun> {
    const { runnerCloseout } = this.dependencies;
    if (!runnerCloseout || !hasOpenRunnerCloseout(run)) return run;
    try {
      return await runnerCloseout.reconcileCloseout(run);
    } catch (error: unknown) {
      logCaughtError("AgentPlanWorkspaceLocks", error);
      return run;
    }
  }

  private async releaseNativeOwners(
    transaction: DatabaseTransaction,
    run: AgentPlanRun,
  ): Promise<Set<string>> {
    const ended = new Set<string>();
    const owners = await this.dependencies.repository.owners(
      transaction,
      run.id,
    );
    for (const owner of owners) {
      if (!owner.proof || !(await hasEndedWriter(owner.proof)))
        throw new AgentPlanRecoveryError(
          "cleanup_unconfirmed",
          ownerBlocker(run, owner.instanceId),
        );
      await this.dependencies.repository.releaseOwner(
        transaction,
        owner.instanceId,
      );
      ended.add(owner.instanceId);
    }
    return ended;
  }
}
