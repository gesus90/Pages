import { isActivePlanRun } from "@/definition/AgentPlanRunState";
import {
  withLogContext,
  logCaughtError,
  logEvent,
} from "@/backend/logging/Logger";
import { cleanupEndedPlanTemporaryDirectory } from "./AgentPlanTemporaryCleanup";
import { planWritingWorkspaces } from "./AgentPlanContinuation";
import { withGroupResults } from "./AgentPlanGroupResults";
import { requireWriterRepository } from "./AgentPlanEngineDependencies";
import {
  requestCancellation,
  finalPlanStatus,
  endedPlanRun,
  interruptedPlanRun,
  hasUnconfirmedCloseout,
} from "./AgentPlanRunState";
import { planRecoveryReason } from "./recovery/AgentPlanFailure";
import type { EngineDependencies } from "./AgentPlanEngineDependencies";
import type { ActivePlanRun } from "./AgentPlanRunState";
import type { AgentPlanRun } from "@/definition/AgentPlan";

/** A changed holder or reason is still the same wait, so a live wait keeps its start. */
function waitingSince(run: AgentPlanRun): string {
  return run.isWaitingForWorkspace && run.workspaceWaitingSince
    ? run.workspaceWaitingSince
    : new Date().toISOString();
}

function isWorkspaceWaitChanged(
  view: AgentPlanRun,
  acquired: boolean,
  workspaceWait: AgentPlanRun["workspaceWait"] | null,
): boolean {
  return (
    Boolean(view.isWaitingForWorkspace) !== !acquired ||
    JSON.stringify(view.workspaceWait) !==
      JSON.stringify(workspaceWait ?? undefined)
  );
}

async function recordWorkspaceWait(
  active: ActivePlanRun,
  dependencies: EngineDependencies,
  acquired: boolean,
  workspaceWait: AgentPlanRun["workspaceWait"] | null,
): Promise<void> {
  if (!isWorkspaceWaitChanged(active.view, acquired, workspaceWait)) return;
  active.view = {
    ...active.view,
    isWaitingForWorkspace: !acquired,
    workspaceWait: workspaceWait ?? undefined,
    workspaceWaitingSince: acquired ? undefined : waitingSince(active.view),
  };
  await dependencies.runs.update(active.view);
  if (!acquired)
    withLogContext({ ...active.logContext, runId: active.view.id }, () =>
      logEvent({
        level: "info",
        event: "agent.workspace.waiting",
        component: "AgentPlanRunEngine",
        message: `Waiting for a workspace write resource: ${workspaceWait?.reason ?? "reserved"}`,
        metadata: {
          runId: active.view.id,
          reason: workspaceWait?.reason ?? "reserved",
        },
      }),
    );
}

/** Acquires all concrete writes before any scheduler node can dispatch. */
export async function acquirePlanWriters(
  active: ActivePlanRun,
  dependencies: EngineDependencies,
): Promise<boolean> {
  if (planWritingWorkspaces(active.snapshot).length === 0) return true;
  const repository = requireWriterRepository(dependencies.runs);
  const acquired = await repository.reserve(
    active.view.id,
    planWritingWorkspaces(active.snapshot),
  );
  const workspaceWait = acquired
    ? undefined
    : await repository.resourceBlocker(
        active.view,
        planWritingWorkspaces(active.snapshot),
      );
  await recordWorkspaceWait(active, dependencies, acquired, workspaceWait);
  return acquired;
}

/** Stops only the predecessor retired by the new run's transaction, keeping its cleanup reservations. */
export async function retireActivePredecessor(
  view: AgentPlanRun,
  activeRuns: ReadonlyMap<string, ActivePlanRun>,
  dependencies: EngineDependencies,
): Promise<void> {
  if (view.origin?.kind === "restart") {
    const prior = activeRuns.get(view.origin.runId);
    if (prior && isActivePlanRun(prior.view.status)) {
      requestCancellation(prior);
      prior.view = {
        ...prior.view,
        status: "cancelled",
        endedAt: view.startedAt,
      };
      for (const controller of prior.controllers.values()) controller.abort();
    }
    const previous = await dependencies.runs.find(view.origin.runId);
    if (previous && !previous.resourceReleases?.length)
      await dependencies.remoteExecution?.stop(previous);
  }
}

function isEndedStatus(
  status: AgentPlanRun["status"],
): status is "succeeded" | "failed" | "cancelled" | "work_done_closeout_open" {
  return !isActivePlanRun(status);
}

/** Persists final business state and closes only resources whose process end is proven. */
export async function finalizeScheduledPlanRun(
  active: ActivePlanRun,
  dependencies: EngineDependencies,
): Promise<void> {
  active.view = withGroupResults(active.view, active.snapshot);
  const hasFailure = active.view.steps.some(
    (step) =>
      step.status === "failed" ||
      step.status === "waiting" ||
      step.status === "paused" ||
      step.isBlocked,
  );
  const status = finalPlanStatus(active, hasFailure);
  const recovery =
    status === "failed" ? planRecoveryReason(active.view) : undefined;
  active.view = {
    ...endedPlanRun(active.view, status),
    ...(recovery ? { recovery } : {}),
  };
  if (active.isInterrupted) active.view = interruptedPlanRun(active.view);
  await dependencies.runs.update(active.view);
  await dependencies.archive?.complete(active.view, active.snapshot);
  if (!hasUnconfirmedCloseout(active)) await active.releaseDefinition?.();
  if (!hasUnconfirmedCloseout(active) && isEndedStatus(status))
    await dependencies.steps
      // An open closeout keeps its owners like a failure: its resume may continue the session.
      .finishPlanRun?.(
        active.view.id,
        status === "work_done_closeout_open" ? "failed" : status,
      )
      .catch((error: unknown) =>
        logCaughtError("AgentPlanRunLifecycle", error),
      );
  await cleanupEndedPlanTemporaryDirectory(active.view).catch(
    (error: unknown) => logCaughtError("AgentPlanRunLifecycle", error),
  );
  withLogContext({ ...active.logContext, runId: active.view.id }, () =>
    logEvent({
      level: "info",
      event: "agent.run.completed",
      component: "AgentPlanRunEngine",
      message: "Agent plan run completed",
      metadata: { status },
    }),
  );
  dependencies.resources?.resumeRun(active.view.id);
}
