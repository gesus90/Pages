import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanForcedReleaseError } from "@/backend/error/AgentPlanForcedReleaseError";
import { logCaughtError } from "@/backend/logging/Logger";
import { redactLogText } from "@/backend/logging/LogRedaction";
import { isActivePlanRun } from "@/definition/AgentPlanRunState";

import {
  evaluateForcedRelease,
  forcedReleaseDigest,
  forcedReleaseLogMessage,
  obstacleRefusals,
  storedCloseouts,
} from "./AgentPlanForcedReleaseEvaluation";
import { readForcedReleaseFacts } from "./AgentPlanForcedReleaseFacts";
import { findLiveLocalWriter } from "./AgentPlanWriterProcesses";

import type {
  AgentPlanForcedLockReleaseRepository,
  ForcedReleaseObstacles,
  HeldPlanResource,
} from "@/backend/database/repositories/agent/AgentPlanForcedLockReleaseRepository";
import type { AgentPlanRunRepository } from "@/backend/database/repositories/agent/AgentPlanRunRepository";
import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AgentPlanRun, AgentPlanView } from "@/definition/AgentPlan";
import type {
  ForcedReleasePreview,
  ForcedReleaseRefusal,
  ForcedReleaseRunnerFact,
  ForcedReleaseSource,
  ForcedReleaseStoredState,
} from "@/definition/AgentPlanForcedRelease";
import type {
  ForcedReleaseEvaluation,
  ForcedReleaseEvaluationInput,
} from "./AgentPlanForcedReleaseEvaluation";
import type { ForcedReleaseRunners } from "./AgentPlanForcedReleaseFacts";
import type { PlanRunEnginePort } from "./runs/PlanRunEnginePort";

interface ForcedLockReleaseDependencies {
  readonly repository: Pick<
    AgentPlanForcedLockReleaseRepository,
    "holdings" | "obstacles" | "release"
  >;
  readonly runs: Pick<AgentPlanRunRepository, "find">;
  readonly engine: Pick<PlanRunEnginePort, "isActive">;
  readonly runners: ForcedReleaseRunners;
}

/** The ended run and the person a forced release is read or made for. */
export interface ForcedReleaseTarget {
  readonly actorId: string;
  readonly plan: Pick<AgentPlanView, "id" | "name" | "workspaceId">;
  readonly runId: string;
}

/** The confirmed second step of a forced release. */
export interface ForcedReleaseExecution {
  readonly target: ForcedReleaseTarget;
  readonly source: ForcedReleaseSource;
  readonly reason: string;
  readonly previewDigest: string;
  readonly isUnverifiedEndConfirmed: boolean;
  /** Rechecks the current rights of the requester; throws when they are gone. */
  readonly verifyActor: () => Promise<void>;
  /** Stores the operation identifier and its outcome in the commit of the release. */
  readonly journal?: (
    transaction: DatabaseTransaction,
    released: readonly string[],
  ) => Promise<void>;
}

/** Everything one read of the run, its reservations and its runners found. */
interface ForcedReleaseState {
  readonly run: AgentPlanRun;
  readonly holdings: readonly HeldPlanResource[];
  /** The reservation the run has held the longest. */
  readonly oldest: HeldPlanResource;
  readonly stored: readonly ForcedReleaseStoredState[];
  readonly facts: readonly ForcedReleaseRunnerFact[];
  readonly evaluation: ForcedReleaseEvaluation;
  readonly digest: string;
}

/**
 * Reads and carries out the forced release of the reservations of one ended run.
 * @remarks
 * Only the stored closeout can be overridden. An active run, an open
 * obligation, a job the runner reports as not ended and a live process or
 * scope are limits for everyone, and every execution reads them again.
 */
export class AgentPlanForcedLockRelease {
  private readonly dependencies: ForcedLockReleaseDependencies;

  public constructor(dependencies: ForcedLockReleaseDependencies) {
    this.dependencies = dependencies;
  }

  /**
   * Reads the facts a decision needs without changing anything.
   * @throws {AgentError} `plan_run_unavailable` for a run of another plan.
   * @throws {AgentPlanForcedReleaseError} `no_reservation` when the run holds none.
   */
  public async preview(
    target: ForcedReleaseTarget,
  ): Promise<ForcedReleasePreview> {
    const state = await this.read(target);
    const { acquiredAt } = state.oldest;
    return {
      planId: target.plan.id,
      planName: target.plan.name,
      workspaceId: target.plan.workspaceId,
      runId: state.run.id,
      status: state.run.status,
      acquiredAt,
      ageMilliseconds: Math.max(0, Date.now() - Date.parse(acquiredAt)),
      resources: state.holdings.map((entry) => entry.resource),
      storedCloseouts: state.stored,
      runnerFacts: state.facts,
      regularRefusal: state.evaluation.regularRefusal,
      blockers: state.evaluation.blockers,
      requiresUnverifiedConfirmation:
        state.evaluation.requiresUnverifiedConfirmation,
      canForceRelease: state.evaluation.blockers.length === 0,
      previewDigest: state.digest,
    };
  }

  /**
   * Deletes exactly the reservations the preview named, after reading everything again.
   * @returns The reservations that were deleted.
   * @throws {AgentPlanForcedReleaseError} With the first limit that applies, or
   * `reason_required`, `preview_changed` or `unverified_end_confirmation_required`.
   * @remarks
   * The run, its closeout and its processes stay as they are; the audit and
   * the operation identifier are written in the same transaction.
   */
  public async release(
    execution: ForcedReleaseExecution,
  ): Promise<readonly string[]> {
    const reason = execution.reason.trim();
    if (reason === "")
      throw new AgentPlanForcedReleaseError({ code: "reason_required" });
    await execution.verifyActor();
    const state = await this.read(execution.target);
    const [blocker] = state.evaluation.blockers;
    if (blocker) throw new AgentPlanForcedReleaseError(blocker);
    if (state.digest !== execution.previewDigest)
      throw new AgentPlanForcedReleaseError({ code: "preview_changed" });
    const { requiresUnverifiedConfirmation } = state.evaluation;
    if (requiresUnverifiedConfirmation && !execution.isUnverifiedEndConfirmed)
      throw new AgentPlanForcedReleaseError({
        code: "unverified_end_confirmation_required",
      });
    return this.write(execution, state, reason);
  }

  private async write(
    execution: ForcedReleaseExecution,
    state: ForcedReleaseState,
    reason: string,
  ): Promise<readonly string[]> {
    const { target, source } = execution;
    const entry = {
      planId: target.plan.id,
      runId: state.run.id,
      workspaceId: target.plan.workspaceId,
      resources: state.holdings.map((held) => held.resource),
      reason: redactLogText(reason),
      isUnverifiedEndConfirmed:
        state.evaluation.requiresUnverifiedConfirmation &&
        execution.isUnverifiedEndConfirmed,
      storedCloseouts: state.stored,
      runnerFacts: state.facts,
    };
    return this.dependencies.repository.release({
      run: state.run,
      resources: entry.resources,
      workspaceId: entry.workspaceId,
      record: {
        actorId: target.actorId,
        source,
        entry,
        logMessage: forcedReleaseLogMessage(source, target.actorId, entry),
      },
      verify: (obstacles) => this.verify(execution, state.run, obstacles),
      journal: execution.journal,
    });
  }

  /** Rechecks, inside the release transaction, what a concurrent change could have altered. */
  private async verify(
    execution: ForcedReleaseExecution,
    run: AgentPlanRun,
    obstacles: ForcedReleaseObstacles,
  ): Promise<void> {
    await execution.verifyActor();
    if (await this.dependencies.engine.isActive(run.id))
      throw new AgentPlanForcedReleaseError({ code: "engine_active" });
    const [obstacle] = obstacleRefusals(obstacles);
    if (obstacle) throw new AgentPlanForcedReleaseError(obstacle);
  }

  private async read(target: ForcedReleaseTarget): Promise<ForcedReleaseState> {
    const { repository, runs, engine, runners } = this.dependencies;
    const run = await runs.find(target.runId);
    if (!run || run.planId !== target.plan.id)
      throw new AgentError("plan_run_unavailable");
    const holdings = await repository.holdings(run.id);
    const [oldest] = holdings;
    if (!oldest)
      throw new AgentPlanForcedReleaseError({ code: "no_reservation" });
    const [isEngineActive, obstacles, facts, localWriter] = await Promise.all([
      engine.isActive(run.id),
      repository.obstacles({
        runId: run.id,
        workspaceId: target.plan.workspaceId,
      }),
      readForcedReleaseFacts(run, runners),
      this.localWriter(run),
    ]);
    const stored = storedCloseouts(run);
    const input: ForcedReleaseEvaluationInput = {
      run,
      isEngineActive: isEngineActive || isActivePlanRun(run.status),
      obstacles,
      localWriter,
      stored,
      facts,
    };
    return {
      run,
      holdings,
      oldest,
      stored,
      facts,
      evaluation: evaluateForcedRelease(input),
      digest: forcedReleaseDigest({
        actorId: target.actorId,
        planId: target.plan.id,
        runId: run.id,
        resources: holdings.map((entry) => entry.resource),
        stored,
        facts,
      }),
    };
  }

  /** A local writer that lives, or whose end cannot be checked, stops the release. */
  private async localWriter(
    run: AgentPlanRun,
  ): Promise<ForcedReleaseRefusal | null> {
    try {
      const blocker = await findLiveLocalWriter(run);
      return blocker
        ? {
            code: "local_writer_alive",
            stepId: blocker.stepId,
            detail: blocker.reason,
          }
        : null;
    } catch (error: unknown) {
      logCaughtError("AgentPlanForcedLockRelease", error);
      return { code: "local_writer_alive", detail: "unverifiable" };
    }
  }
}
