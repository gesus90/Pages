import {
  removePlanTemporaryRun,
  removePlanTemporaryStep,
  temporaryPlanRunIds,
} from "@/backend/agents/PlanRunTemporaryDirectory";
import { AgentPlanPausedError } from "@/backend/error/AgentPlanPausedError";
import { logCaughtError } from "@/backend/logging/Logger";
import { allPlanRunResults } from "@/definition/AgentPlanLoopResults";
import {
  isActivePlanRun,
  isResumablePlanRunEnd,
} from "@/definition/AgentPlanRunState";

import { hasNoSessionProcesses } from "./AgentPlanRecovery";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { NodeRun } from "./AgentPlanStepContext";

/** Removes the step's temporary directory when a standalone step finished with confirmed closeout and was not paused. */
export async function cleanupFinishedStepTemporaryDirectory(
  node: NodeRun,
  reason: unknown,
): Promise<void> {
  if (
    node.sessionGroup ||
    node.record?.closeout !== "confirmed" ||
    reason instanceof AgentPlanPausedError
  )
    return;
  await removePlanTemporaryStep({
    runId: node.run.id,
    stepId: node.step.step.id,
  }).catch((error: unknown) => logCaughtError("AgentPlanStepRunner", error));
}

/**
 * Deletes scratch only for terminal runs with independently confirmed process cleanup.
 * @remarks
 * A failed run, or one with an open closeout, keeps its scratch: a resume
 * continues from that state. A fresh start of the plan, or the storage
 * maintenance once the run is abandoned, removes it later.
 */
export async function cleanupEndedPlanTemporaryDirectory(
  run: AgentPlanRun,
): Promise<void> {
  if (isActivePlanRun(run.status) || isResumablePlanRunEnd(run.status)) return;
  if (!(await hasNoSessionProcesses(run))) return;
  await removePlanTemporaryRun(run.id);
}

/** Reconciles disk leftovers after startup has reconciled interrupted sessions and scripts. */
export async function cleanupOrphanedPlanTemporaryDirectories(
  find: (runId: string) => Promise<AgentPlanRun | null>,
): Promise<void> {
  for (const runId of await temporaryPlanRunIds()) {
    const run = await find(runId);
    // Unknown owners remain: absence of a record alone does not prove process end.
    if (run) await cleanupEndedPlanTemporaryDirectory(run);
  }
}

/**
 * Whether the storage maintenance may remove the scratch of one run.
 * @param find - Reads the stored record of a run.
 * @param runId - The run whose scratch folder is a candidate.
 * @param abandonedBefore - Instant in milliseconds before which a resumable run counts as abandoned.
 * @remarks
 * Only a stored run that ended with confirmed process end qualifies. An active
 * run and a run without a record keep their scratch, and so does a failed run
 * until it is abandoned, because its resume continues from that state.
 */
export async function isPlanTemporaryDirectoryReclaimable(
  find: (runId: string) => Promise<AgentPlanRun | null>,
  runId: string,
  abandonedBefore: number,
): Promise<boolean> {
  const run = await find(runId);
  if (!run || isActivePlanRun(run.status)) return false;
  const endedAt = Date.parse(run.endedAt ?? run.startedAt);
  if (isResumablePlanRunEnd(run.status) && !(endedAt < abandonedBefore))
    return false;
  return hasNoSessionProcesses(run);
}

/**
 * Identifiers whose temporary folders belong to runs that have not ended.
 * @param runs - The runs that are active, paused or stopping.
 * @returns Run, session and script identifiers; a folder named after one of them is never swept.
 */
export function retainedTemporaryIds(
  runs: readonly AgentPlanRun[],
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const run of runs) {
    ids.add(run.id);
    for (const step of allPlanRunResults(run)) {
      if (step.session?.instanceId) ids.add(step.session.instanceId);
      if (step.script?.instanceId) ids.add(step.script.instanceId);
    }
  }
  return ids;
}
