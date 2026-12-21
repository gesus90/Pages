import { isActivePlanRun, isPlanWriterWaitActive } from "./AgentPlanRunState";

import type { AgentPlanRun } from "./AgentPlan";
import type { AgentPlanWorkspaceLock } from "./AgentPlanWorkspaceLock";

/**
 * Why a run offers no reservation to release.
 * @remarks
 * `own_run_active` is the run itself executing or paused on its workspace,
 * `holder_active` another run that still holds the workspace, `no_right` an
 * ended holder the reader may not release and `none` that no reservation
 * concerns the plan at all.
 */
export const AGENT_PLAN_RUN_RELEASE_BLOCKS = [
  "none",
  "own_run_active",
  "holder_active",
  "no_right",
] as const;

export type AgentPlanRunReleaseBlock =
  (typeof AGENT_PLAN_RUN_RELEASE_BLOCKS)[number];

/** One reservation of an ended run the reader may release with the regular release. */
export interface AgentPlanRunReleaseTarget {
  /** The plan of the holding run; the reader may read it. */
  readonly planId: string;
  readonly planName: string;
  readonly runId: string;
  readonly status: AgentPlanRun["status"];
  /** When the run reserved the workspace. */
  readonly since: string;
}

/**
 * The reservations a reader may release for the run they look at.
 * @remarks
 * Without targets `block` names why; with targets it is absent. A holder the
 * reader may not read never appears, and the forced release of an
 * administrator is no part of it.
 */
export interface AgentPlanRunRelease {
  readonly targets: readonly AgentPlanRunReleaseTarget[];
  readonly block?: AgentPlanRunReleaseBlock;
}

/** The facts of a run that decide which reservations it offers. */
export type AgentPlanRunReleaseFacts = Pick<
  AgentPlanRun,
  "id" | "status" | "stopRequested" | "isWaitingForWorkspace"
>;

function blockReason(
  run: AgentPlanRunReleaseFacts,
  locks: readonly AgentPlanWorkspaceLock[],
): AgentPlanRunReleaseBlock {
  if (locks.some((lock) => !lock.canRelease && lock.reason !== "active")) {
    return "no_right";
  }

  if (locks.some((lock) => lock.runId !== run.id)) {
    return "holder_active";
  }

  return locks.length > 0 ? "own_run_active" : "none";
}

/** A run that executes steps or is paused holds its workspace itself. */
function holdsWorkspace(run: AgentPlanRunReleaseFacts): boolean {
  return isActivePlanRun(run.status) && !isPlanWriterWaitActive(run);
}

/**
 * Picks the reservations the plan page lets the reader release for a run.
 * @param run - The run the reader looks at.
 * @param locks - The reservations the plan page lists for the plan of the run.
 * @returns None while the run holds its workspace itself, otherwise every
 * reservation of an ended run whose holder plan the reader may release.
 */
export function releasableWorkspaceLocks(
  run: AgentPlanRunReleaseFacts,
  locks: readonly AgentPlanWorkspaceLock[],
): readonly AgentPlanWorkspaceLock[] {
  return holdsWorkspace(run) ? [] : locks.filter((lock) => lock.canRelease);
}

/**
 * Decides which reservations a reader may release for a run.
 * @param run - The run the reader looks at.
 * @param locks - The reservations the plan page lists for the plan of the run.
 * @param planNames - The names of the plans a reader may release a holder of;
 * a holder without a name is left out.
 * @returns The releasable reservations, oldest first, or why there is none.
 * @remarks
 * A run that executes steps or is paused holds its workspace itself, so it
 * offers nothing. Every other run offers the reservations of ended runs that
 * the plan page lets the reader release, see {@link releasableWorkspaceLocks}.
 */
export function planRunRelease(
  run: AgentPlanRunReleaseFacts,
  locks: readonly AgentPlanWorkspaceLock[],
  planNames: ReadonlyMap<string, string>,
): AgentPlanRunRelease {
  if (holdsWorkspace(run)) {
    return { targets: [], block: "own_run_active" };
  }

  const targets = releasableWorkspaceLocks(run, locks)
    .filter((lock) => planNames.has(lock.planId))
    .map((lock): AgentPlanRunReleaseTarget => ({
      planId: lock.planId,
      planName: planNames.get(lock.planId) ?? "",
      runId: lock.runId,
      status: lock.status,
      since: lock.acquiredAt,
    }))
    .sort(
      (left, right) =>
        left.since.localeCompare(right.since) ||
        left.runId.localeCompare(right.runId),
    );

  return targets.length > 0
    ? { targets }
    : { targets, block: blockReason(run, locks) };
}
