import {
  hasEndedOwnedNamespace,
  previousBootNamespaceState,
} from "@/backend/agents/cli/CliOwnedNamespace";
import {
  hasInactiveRecordedUnit,
  hasRunningWorkerUnit,
} from "@/backend/agents/cli/CliWorkerUnit";
import { allPlanRunResults } from "@/definition/AgentPlanLoopResults";
import { isRemoteCloseoutUnconfirmed } from "@/definition/AgentPlanRemoteCloseout";

import { startedBeforeBoot } from "./resources/AcpLeaseEvidence";
import { hasNoSessionProcesses } from "./AgentPlanRecovery";
import { planCleanupResources } from "./recovery/AgentPlanCleanupResources";

import type {
  AcpNamespaceOwner,
  AcpResourceRecord,
} from "@/definition/AcpResource";
import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanCleanupFailure } from "@/definition/AgentPlanCleanupResource";
import type { AgentPlanLoopRun } from "@/definition/AgentPlanLoopRun";

/** Whether every writer of a run ended, and the first attempt that is not proven ended otherwise. */
export interface PlanWriterCheck {
  readonly hasEnded: boolean;
  /** Absent when the check cannot name one resource, for example after an unreadable scan. */
  readonly blocker?: AgentPlanCleanupFailure;
}

/** Refuses a live PID, an active recorded unit or an unconfirmed process boundary. */
export async function hasEndedWriter(
  owner: AcpNamespaceOwner,
): Promise<boolean> {
  const previousBoot = await previousBootNamespaceState(owner);
  if (previousBoot === "alive") return false;
  if (!(await hasEndedOwnedNamespace(owner))) return false;
  return !owner.unit || (await hasInactiveRecordedUnit(owner.unit));
}

/** Proves an uncertain lease ended after the run's independent native owners have been checked. */
export async function hasNoLeaseWriter(
  lease: AcpResourceRecord,
): Promise<boolean> {
  if (lease.state !== "cleanup_failed") return false;
  if (lease.namespace && !(await hasEndedWriter(lease.namespace))) return false;
  if (lease.workerUnit && !(await hasInactiveRecordedUnit(lease.workerUnit)))
    return false;
  if (await hasRunningWorkerUnit(lease.instanceId)) return false;
  if (lease.namespace) return true;
  return (
    lease.lifecycle === "not_spawned" || (await startedBeforeBoot(lease.since))
  );
}

function checkedStep(
  step: AgentPlanStepResult,
  ended: ReadonlySet<string>,
): AgentPlanStepResult {
  return {
    ...step,
    ...(step.session && ended.has(step.session.instanceId)
      ? {
          session: {
            ...step.session,
            closeout: "confirmed" as const,
            // A native YOLO session had no namespace; its unit alone proves the end.
            ...(step.session.effective?.execution === undefined
              ? { containment: "pid_namespace" as const }
              : {}),
          },
        }
      : {}),
    ...(step.script && ended.has(step.script.instanceId)
      ? { script: { ...step.script, closeout: "confirmed" as const } }
      : {}),
  };
}

function checkedLoop(
  loop: AgentPlanLoopRun,
  ended: ReadonlySet<string>,
): AgentPlanLoopRun {
  const hasEnded = loop.sessions.every(
    (session) => session.instanceId && ended.has(session.instanceId),
  );
  return {
    ...loop,
    ...(hasEnded
      ? {
          cleanup: "confirmed" as const,
          sessions: loop.sessions.map((session) => ({
            ...session,
            state: "closed" as const,
            closeout: "confirmed" as const,
          })),
        }
      : {}),
    iterations: loop.iterations.map((iteration) => ({
      ...iteration,
      nodes: iteration.nodes.map((step) => checkedStep(step, ended)),
    })),
  };
}

/**
 * Reads all recorded attempts, including loops, without stopping any of their processes.
 * @param run - The ended run.
 * @param provenEnded - Instances whose end an earlier check of the same release proved.
 * @returns Whether no writer remains; otherwise the first unconfirmed attempt by its node.
 */
export async function checkPlanWriters(
  run: AgentPlanRun,
  provenEnded: ReadonlySet<string> = new Set(),
): Promise<PlanWriterCheck> {
  const ended = new Set(provenEnded);
  for (const step of allPlanRunResults(run)) {
    const blocker = await checkStepWriter(step, ended);
    if (blocker) return { hasEnded: false, blocker };
  }
  const checked: AgentPlanRun = {
    ...run,
    steps: run.steps.map((step) => checkedStep(step, ended)),
    ...(run.loops
      ? { loops: run.loops.map((loop) => checkedLoop(loop, ended)) }
      : {}),
  };
  if (await hasNoSessionProcesses(checked)) return { hasEnded: true };
  const blocker = unconfirmedCloseout(checked);
  return blocker ? { hasEnded: false, blocker } : { hasEnded: false };
}

/** Reads all recorded attempts, including loops, without stopping any of their processes. */
export async function hasNoPlanWriters(
  run: AgentPlanRun,
  provenEnded: ReadonlySet<string> = new Set(),
): Promise<boolean> {
  return (await checkPlanWriters(run, provenEnded)).hasEnded;
}

/**
 * Finds the first local step whose writer process or worker unit lives or cannot be checked.
 * @param run - The ended run.
 * @returns The step and the fixed reason, or `null` when no local writer remains.
 * @remarks
 * Steps a runner claimed or a remote attempt owns are judged by their
 * runner and are skipped here. Nothing is stopped.
 */
export async function findLiveLocalWriter(
  run: AgentPlanRun,
): Promise<AgentPlanCleanupFailure | null> {
  const ended = new Set<string>();
  for (const step of allPlanRunResults(run)) {
    if (isRemoteCloseoutUnconfirmed(step)) continue;
    if (step.execution?.target.kind === "remote") continue;
    const blocker = await checkLocalStepWriter(step, ended);
    if (blocker) return blocker;
  }
  return null;
}

/** The first runner claim or recorded node whose closeout the stored run still lacks. */
function unconfirmedCloseout(
  run: AgentPlanRun,
): AgentPlanCleanupFailure | null {
  const claim = run.runnerJobs?.find((job) => job.closeout !== "confirmed");
  if (claim)
    return {
      stepId: claim.stepId,
      kind: "remote_attempt",
      reason: "closeout_unconfirmed",
    };
  const resource = planCleanupResources(run)[0];
  return resource
    ? {
        stepId: resource.stepId,
        kind: resource.kind,
        reason: "closeout_unconfirmed",
      }
    : null;
}

async function checkStepWriter(
  step: AgentPlanStepResult,
  ended: Set<string>,
): Promise<AgentPlanCleanupFailure | null> {
  if (isRemoteCloseoutUnconfirmed(step))
    return {
      stepId: step.id,
      kind: "remote_attempt",
      reason: "closeout_unconfirmed",
    };
  if (step.execution?.target.kind === "remote") return null;
  return checkLocalStepWriter(step, ended);
}

async function checkLocalStepWriter(
  step: AgentPlanStepResult,
  ended: Set<string>,
): Promise<AgentPlanCleanupFailure | null> {
  const owner = step.script?.namespace ?? step.session?.namespace;
  if (!owner) return null;
  const kind = step.script ? "local_script" : "local_session";
  const instanceId = step.script?.instanceId ?? step.session?.instanceId;
  if (!(await hasEndedWriter(owner)))
    return { stepId: step.id, kind, reason: "processes_remaining" };
  if (instanceId && (await hasRunningWorkerUnit(instanceId)))
    return { stepId: step.id, kind, reason: "worker_unit_active" };
  if (instanceId) ended.add(instanceId);
  return null;
}
