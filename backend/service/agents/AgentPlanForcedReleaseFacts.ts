import { runnerAttemptKey } from "@/backend/service/runner/RunnerServiceSupport";
import { allPlanRunResults } from "@/definition/AgentPlanLoopResults";
import { isRemoteCloseoutUnconfirmed } from "@/definition/AgentPlanRemoteCloseout";

import { probeRunnerJobHost } from "./AgentPlanRunnerHostProbe";

import type { RunnerService } from "@/backend/service/runner/RunnerService";
import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type {
  ForcedReleaseJobStatus,
  ForcedReleaseRunnerFact,
} from "@/definition/AgentPlanForcedRelease";
import type { RunnerJob } from "@/definition/RunnerProtocol";

/** The runner reads a forced release needs: the journal job of an attempt and the transport state. */
export type ForcedReleaseRunners = Pick<RunnerService, "progress" | "contact">;

/** One attempt of the run a runner may still be executing. */
export interface RunnerAttempt {
  readonly connectionId: string;
  readonly attemptId: string;
  readonly stepId: string;
  readonly jobId: string | null;
}

const TERMINAL_STATUSES: ReadonlySet<ForcedReleaseJobStatus> = new Set([
  "completed",
  "failed",
  "interrupted",
  "lost",
]);

function stepAttempt(step: AgentPlanStepResult): RunnerAttempt | null {
  if (!isRemoteCloseoutUnconfirmed(step)) return null;
  const reference = step.session?.runnerJob ?? step.script?.runnerJob;
  if (reference)
    return {
      connectionId: reference.connectionId,
      attemptId: reference.attemptId,
      stepId: step.id,
      jobId: reference.jobId,
    };
  const execution = step.execution;
  if (execution?.target.kind !== "remote") return null;
  return {
    connectionId: execution.target.connectionId,
    attemptId: execution.attemptId,
    stepId: step.id,
    jobId: step.remote?.jobId ?? null,
  };
}

/**
 * Names every attempt of the run a runner claimed or a remote step still has open.
 * @param run - The ended run as the store holds it.
 * @returns Each attempt once, with the step it belongs to.
 */
export function runnerAttempts(run: AgentPlanRun): readonly RunnerAttempt[] {
  const attempts = new Map<string, RunnerAttempt>();
  for (const job of run.runnerJobs ?? [])
    attempts.set(runnerAttemptKey(job), {
      connectionId: job.connectionId,
      attemptId: job.attemptId,
      stepId: job.stepId,
      jobId: job.jobId,
    });
  for (const step of allPlanRunResults(run)) {
    const attempt = stepAttempt(step);
    if (attempt && !attempts.has(runnerAttemptKey(attempt)))
      attempts.set(runnerAttemptKey(attempt), attempt);
  }
  return [...attempts.values()];
}

/** The closeout the journal job carries: the confirmed one wins, as in the managed recovery. */
function journalCloseout(
  job: RunnerJob | undefined,
): ForcedReleaseRunnerFact["runnerCloseout"] {
  const reported = [job?.outcome?.closeout, job?.cancellation?.closeout];
  if (reported.includes("confirmed")) return "confirmed";
  return reported.find((closeout) => closeout !== undefined) ?? "none";
}

/** Whether the journal job is the claimed one and its status agrees with its other facts. */
function isClearJob(
  attempt: RunnerAttempt,
  job: RunnerJob | undefined,
): boolean {
  if (!job) return false;
  if (attempt.jobId !== null && attempt.jobId !== job.jobId) return false;
  if (TERMINAL_STATUSES.has(job.status)) {
    const hasResult =
      job.outcome !== undefined || job.cancellation !== undefined;
    const needsResult = job.status === "completed" || job.status === "failed";
    return job.isPaused !== true && (hasResult || !needsResult);
  }
  return job.outcome === undefined;
}

async function readFact(
  run: AgentPlanRun,
  attempt: RunnerAttempt,
  runners: ForcedReleaseRunners,
): Promise<ForcedReleaseRunnerFact> {
  const isReachable =
    runners.contact(attempt.connectionId).state === "connected";
  const job = await runners.progress(
    attempt.connectionId,
    run.id,
    attempt.attemptId,
  );
  const jobId = attempt.jobId ?? job?.jobId ?? null;
  const host = await probeRunnerJobHost(
    attempt.connectionId,
    jobId,
    job?.launch,
  );
  return {
    stepId: attempt.stepId,
    attemptId: attempt.attemptId,
    jobId,
    isReachable,
    jobStatus: isReachable ? (job?.status ?? null) : null,
    runnerCloseout: isReachable ? journalCloseout(job) : null,
    isStatusClear: isReachable ? isClearJob(attempt, job) : true,
    process: host.process,
    scope: host.scope,
  };
}

/**
 * Reads what the runner of each attempt reports now and what this host sees of its process.
 * @param run - The ended run as the store holds it.
 * @param runners - The journal and transport state of the runners.
 * @returns One fact per attempt. A runner that is not connected reports no
 * status; a connected one reports the status in its journal, which only a
 * later stop of the exact job changes, and nothing here sends it a command.
 */
export async function readForcedReleaseFacts(
  run: AgentPlanRun,
  runners: ForcedReleaseRunners,
): Promise<readonly ForcedReleaseRunnerFact[]> {
  return Promise.all(
    runnerAttempts(run).map((attempt) => readFact(run, attempt, runners)),
  );
}
