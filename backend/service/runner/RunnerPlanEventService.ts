import { projectManagedRunnerJob } from "./RunnerManagedProjection";
import { AgentError } from "@/backend/error/AgentErrors";
import { canRunPlan } from "@/definition/AgentPlanTeam";
import { logEvent } from "@/backend/logging/Logger";
import { emitRunLog } from "@/backend/logging/RunLogSink";
import { requirePlanModelResources } from "@/backend/service/agents/AgentPlanModel";
import { planContentDigest } from "@/backend/agents/AgentPlanContentDigest";
import { requirePlanDispatchFence } from "@/backend/agents/AgentPlanDispatchFence";

import {
  isStaleTerminalRunnerEvent,
  reconciledRunnerReply,
} from "./RunnerProtocol";
import { runnerStoppedRun } from "./RunnerStopState";
import { RunnerHistoryRecovery } from "./RunnerHistoryRecovery";
import { applyRunnerPlanEvent } from "./RunnerPlanEvents";

import type { AgentPlanAccess } from "@/backend/service/agents/AgentPlanAccess";
import type { AgentProfileService } from "@/backend/service/agents/AgentProfileService";
import type { AgentPlanRunRepository } from "@/backend/database/repositories/agent/AgentPlanRunRepository";
import type { AgentPlanRemoteTargets } from "@/backend/service/agents/AgentPlanRemoteTargets";
import type { RunnerPlanBinding } from "@/definition/RunnerProtocol";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { DatabaseTransaction } from "@/backend/database/Database";
import type { RunnerPlanEventRepository } from "@/backend/database/repositories/runner/RunnerPlanEventRepository";
import type {
  RunnerJob,
  RunnerMessage,
  RunnerReply,
  RunnerState,
} from "@/definition/RunnerProtocol";

interface BindingAccess {
  readonly plans: AgentPlanAccess;
  readonly profiles: AgentProfileService;
  readonly runs: AgentPlanRunRepository;
  readonly targets: AgentPlanRemoteTargets;
}

function requireDispatchRun(
  run: AgentPlanRun | null,
  context: {
    readonly canEdit: boolean;
    readonly userId: string;
    readonly binding: RunnerPlanBinding;
  },
): AgentPlanRun {
  const { binding } = context;
  if (!context.canEdit || !run || run.userId !== context.userId)
    throw new AgentError("plan_access_denied");
  requirePlanDispatchFence(run, binding);
  return run;
}

/** Coordinates durable receipts and plan projections inside the runner checkpoint transaction. */
export class RunnerPlanEventService {
  private readonly repository: RunnerPlanEventRepository;
  private readonly historyRecovery: RunnerHistoryRecovery;
  private readonly access: BindingAccess;
  private isRunOwned: (runId: string) => boolean;
  public constructor(
    repository: RunnerPlanEventRepository,
    access: BindingAccess,
    options: { readonly shouldRecoverHistory?: boolean } = {},
  ) {
    this.access = access;
    this.repository = repository;
    this.historyRecovery = new RunnerHistoryRecovery(repository.history, {
      shouldRecover: options.shouldRecoverHistory,
    });
    // Until the plan engine attaches, every run counts as owned and never settles here.
    this.isRunOwned = () => true;
  }

  /**
   * Lets runner facts settle a stopped run that no engine of this process owns.
   * @param isOwned - Whether the plan engine of this process still drives the run.
   */
  public attachRunOwnership(isOwned: (runId: string) => boolean): void {
    this.isRunOwned = isOwned;
  }

  /** Authorizes a durable job binding; it queues metadata only and never dispatches execution. */
  public async authorizeBinding(
    userId: string,
    connectionId: string,
    binding: RunnerPlanBinding,
  ): Promise<void> {
    const plan = await this.access.plans.require(userId, binding.planId);
    const run = requireDispatchRun(await this.access.runs.find(binding.runId), {
      canEdit: canRunPlan(plan),
      userId,
      binding,
    });
    if (binding.managed) {
      if (
        binding.sharedWorkspaceId &&
        (binding.ownerStepId !== binding.sharedWorkspaceId ||
          !plan.nodes.some(
            (node) =>
              node.type === "swarm" && node.id === binding.sharedWorkspaceId,
          ))
      )
        throw new AgentError("plan_context_changed");
      return;
    }
    const step = run.steps.find((entry) => entry.id === binding.stepId);
    const execution = step?.execution;
    if (
      !execution ||
      step?.status !== "running" ||
      execution.attemptId !== binding.attemptId ||
      execution.target.kind !== "remote" ||
      execution.target.connectionId !== connectionId
    )
      throw new AgentError("plan_context_changed");
    const target = execution.target;
    const choices = await this.access.targets.list(userId, plan.projectId);
    if (
      !choices.some(
        (entry) =>
          entry.workspaceId === target.workspaceId &&
          entry.workspaceRevision === target.workspaceRevision &&
          entry.connectionId === connectionId &&
          entry.connectionRevision === target.connectionRevision &&
          entry.path === target.path,
      )
    )
      throw new AgentError("plan_context_changed");
    if (
      execution.modelAccess.provider === "script" ||
      execution.modelAccess.connectionId === null
    )
      return;
    await requirePlanModelResources(
      this.access.profiles,
      userId,
      await this.access.runs.resources(run.id),
    );
  }

  /** Records ownership in the same transaction as dispatch, before a worker can start. */
  public async bindManaged(
    transaction: DatabaseTransaction,
    connectionId: string,
    job: RunnerJob,
  ): Promise<void> {
    if (!job.plan?.managed) return;
    await this.repository.apply(transaction, job.plan.runId, (run) => ({
      run: projectManagedRunnerJob(run, {
        connectionId,
        job,
        isDetached: false,
      }),
    }));
  }

  /** Confirms an identical historical event without applying it a second time. */
  public async replay(
    connectionId: string,
    state: RunnerState,
    message: RunnerMessage,
  ): Promise<RunnerReply | null> {
    if (message.type !== "event") return null;
    const receipt = await this.repository.receipt(message.eventId);
    if (!receipt) return null;
    if (
      receipt.connectionId !== connectionId ||
      receipt.sessionId !== message.sessionId ||
      message.sessionId !== state.sessionId ||
      receipt.sequence !== message.sequence ||
      message.sequence > state.sequence ||
      receipt.digest !== planContentDigest(message)
    )
      throw new Error("Conflicting runner event");
    if (isStaleTerminalRunnerEvent(state, message))
      return reconciledRunnerReply(state);
    return {
      version: 1,
      type: (await this.repository.history.isPending(message.eventId))
        ? "history-deferred"
        : "ack",
      eventId: message.eventId,
      sequence: message.sequence,
    };
  }

  /** Atomically checks the run fence at claim persistence. */
  public async requireDispatchFence(
    transaction: DatabaseTransaction,
    binding: RunnerPlanBinding,
  ): Promise<void> {
    await this.repository.requireDispatchFence(transaction, binding);
  }

  /** Replays durable run revocations before reconciliation releases execution. */
  public async fenceStoppedRuns(state: RunnerState): Promise<RunnerState> {
    return this.repository.fenceStoppedRuns(
      await this.retireOrphanedJobs(state),
    );
  }

  /** Removes terminal orphaned jobs from the authoritative journal on an open channel. */
  public async retireOrphanedJobs(state: RunnerState): Promise<RunnerState> {
    return this.repository.retireOrphanedJobs(state);
  }

  /** Identifies a deleted run when reconciling terminal jobs no longer held in the live queue. */
  public async isRunMissing(runId: string): Promise<boolean> {
    return !(await this.repository.hasRun(runId));
  }

  /** A validated runner packet for a removed run or history attempt only needs a transport acknowledgement. */
  public async isOrphanedEvent(
    message: Extract<RunnerMessage, { type: "event" }>,
    transaction?: DatabaseTransaction,
  ): Promise<boolean> {
    const binding = message.job.plan;
    if (!binding) return false;
    return message.history?.length
      ? !(await this.repository.history.hasTarget(message.job, transaction))
      : !(await this.repository.hasRun(binding.runId, transaction));
  }

  /** A missed host deadline becomes an explicit failed stop and retains its reservations. */
  public async expireStop(connectionId: string, job: RunnerJob): Promise<void> {
    if (!job.plan || job.cancellation?.closeout === "confirmed") return;
    await this.repository.changeRun(job.plan.runId, (run) =>
      runnerStoppedRun(run, job, !this.isRunOwned(run.id), connectionId),
    );
  }

  /** Returns only the number of packets awaiting an ordered archive import. */
  public async historyPending(jobId: string): Promise<number> {
    return this.repository.history.pendingCount(jobId);
  }

  /** Restores retained history without making stop or other jobs wait for it. */
  public async restoreHistory(
    connectionId: string,
    message: RunnerMessage,
    reply: RunnerReply,
  ): Promise<RunnerReply> {
    if (message.type === "stop-result") {
      void this.historyRecovery.restore(connectionId);
      return reply;
    }
    void this.historyRecovery.restore(connectionId);
    if (reply.type === "reconcile") return reply;
    if (
      message.type === "event" &&
      (await this.repository.history.isPending(message.eventId))
    )
      return {
        version: 1,
        type: "history-deferred",
        eventId: message.eventId,
        sequence: message.sequence,
      };
    return reply.type === "history-deferred"
      ? { ...reply, type: "ack" }
      : reply;
  }

  /** Prepares event custody without holding the runner checkpoint transaction. */
  public async prepareHistory(message: RunnerMessage): Promise<void> {
    if (message.type === "event")
      await this.repository.history.prepare(message);
  }

  /** Shares one commit for the receipt, all affected run steps, and the runner state. */
  public async apply(
    transaction: DatabaseTransaction,
    connectionId: string,
    input: {
      readonly previous: RunnerState;
      readonly state: RunnerState;
      readonly message: RunnerMessage;
    },
  ): Promise<void> {
    const { message, previous, state } = input;
    if (message.type === "stop-result") {
      await this.applyStopResult(transaction, connectionId, state, message);
      return;
    }
    if (message.type === "event") {
      if (await this.isOrphanedEvent(message, transaction)) return;
      await this.repository.append(transaction, connectionId, {
        event: message,
        digest: planContentDigest(message),
      });
      await this.repository.history.retain(transaction, connectionId, message);
      if (isStaleTerminalRunnerEvent(previous, message)) return;
    }
    for (const job of state.jobs)
      await this.applyJob(transaction, {
        connectionId,
        message,
        previous,
        job,
      });
  }

  private async applyStopResult(
    transaction: DatabaseTransaction,
    connectionId: string,
    state: RunnerState,
    message: Extract<RunnerMessage, { type: "stop-result" }>,
  ): Promise<void> {
    const job = state.jobs.find((entry) => entry.jobId === message.jobId);
    if (
      job?.plan &&
      !(await this.repository.hasRun(job.plan.runId, transaction))
    )
      return;
    if (job?.plan?.managed)
      await this.repository.apply(transaction, job.plan.runId, (run) => ({
        run: projectManagedRunnerJob(run, {
          connectionId,
          job,
          isDetached: !this.isRunOwned(run.id),
          result: {
            output: job.outcome?.output ?? null,
            closeout: message.cancellation.closeout ?? "failed",
            exitCode: job.outcome?.exitCode ?? null,
            signal: job.outcome?.signal ?? null,
            reason: "cancelled",
          },
        }),
      }));
    if (job?.plan && !job.plan.managed)
      await this.repository.apply(transaction, job.plan.runId, (run) => ({
        run: runnerStoppedRun(run, job, !this.isRunOwned(run.id), connectionId),
      }));
  }

  private async applyJob(
    transaction: DatabaseTransaction,
    options: {
      readonly connectionId: string;
      readonly message: RunnerMessage;
      readonly previous: RunnerState;
      readonly job: RunnerJob;
    },
  ): Promise<void> {
    const { connectionId, message, previous, job } = options;
    if (message.type === "event" && job.jobId !== message.job.jobId) return;
    if (
      !job.plan ||
      (message.type !== "event" &&
        previous.jobs.find((entry) => entry.jobId === job.jobId)?.status ===
          job.status)
    )
      return;
    const binding = job.plan;
    if (
      message.type !== "event" &&
      !(await this.repository.hasRun(binding.runId, transaction))
    )
      return;
    logRunnerJob(connectionId, job, binding);
    await this.repository.apply(
      transaction,
      binding.runId,
      (run, snapshot) => {
        if (job.plan?.managed)
          return {
            run: projectManagedRunnerJob(run, {
              connectionId,
              job,
              result: message.type === "event" ? message.result : undefined,
              isDetached: !this.isRunOwned(binding.runId),
            }),
          };
        const result = applyRunnerPlanEvent(
          {
            connectionId,
            job,
            isDetached: !this.isRunOwned(binding.runId),
            ...(message.type === "event" ? { event: message } : {}),
          },
          run,
          snapshot,
        );
        if (result.isSettled) logSettledStepFact(connectionId, job);
        return result;
      },
      message.type === "event" && job.liveHistoryVersion === 1
        ? { stepId: binding.stepId, events: [] }
        : undefined,
    );
  }
}

/** Copies what a runner reported about a job into the log of the run. */
function logRunnerJob(
  connectionId: string,
  job: RunnerJob,
  binding: RunnerPlanBinding,
): void {
  const isFailure = job.status === "failed" || job.status === "lost";
  emitRunLog({
    runId: binding.runId,
    stepId: binding.stepId,
    attemptId: binding.attemptId,
    at: new Date().toISOString(),
    level: isFailure ? "error" : "info",
    source: "runner",
    message: `Runner ${connectionId} reported job ${job.jobId} as ${job.status}`,
  });
}

function logSettledStepFact(connectionId: string, job: RunnerJob): void {
  logEvent({
    level: "warn",
    event: "runner.plan_event.settled_step",
    component: "RunnerPlanEventService",
    message:
      "Runner fact for an already settled plan step acknowledged without changing the plan",
    metadata: {
      reason: "plan_step_settled",
      connectionId,
      jobId: job.jobId,
      runnerSessionId: job.sessionId,
      runId: job.plan?.runId,
      stepId: job.plan?.stepId,
      attemptId: job.plan?.attemptId,
      status: job.status,
    },
  });
}
