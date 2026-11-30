import {
  removePlanTemporaryRun,
  temporaryPlanRunIds,
} from "@/backend/agents/PlanRunTemporaryDirectory";
import { forceOwnedNamespace } from "@/backend/agents/cli/CliOwnedNamespace";
import { endTaggedProcesses } from "@/backend/agents/cli/CliProcessScan";
import { settleManagedLocalOwner } from "@/backend/agents/local/LocalOwnerControl";
import { runnerAttemptKey } from "@/backend/service/runner/RunnerServiceSupport";
import { allPlanRunResults } from "@/definition/AgentPlanLoopResults";
import { isRemoteCloseoutUnconfirmed } from "@/definition/AgentPlanRemoteCloseout";
import { isActivePlanRun } from "@/definition/AgentPlanRunState";
import { logCaughtError } from "@/backend/logging/Logger";

import { endInterruptedSession } from "./AgentPlanRecovery";
import { endInterruptedScript } from "./AgentPlanScriptRecovery";
import { hasEndedWithReboot } from "./recovery/AgentPlanBootBoundary";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanReleasedProcess } from "@/definition/AgentPlanResourceRelease";
import type { PlanRunnerJob } from "@/definition/PlanRunnerJob";
import type { AgentPlanRemoteExecution } from "./AgentPlanRemoteExecution";
import type { RemoteCleanupView } from "./AgentPlanRemoteCleanupPass";

const START_CLEANUP_TIMEOUT_MILLISECONDS = 10_000;

type StartCleanupRemote = Partial<
  Pick<AgentPlanRemoteExecution, "cleanupPass">
>;

type RunnerClaim = Pick<PlanRunnerJob, "connectionId" | "jobId" | "attemptId">;

/** The pass view with its attempts indexed by node and attempt identity. */
interface CleanupDecision {
  readonly view: RemoteCleanupView;
  readonly attempts: ReadonlyMap<string, AgentPlanStepResult>;
}

async function settleWithin<Result>(
  work: () => Promise<Result>,
  fallback: Result,
): Promise<Result> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(),
      new Promise<Result>((resolve) => {
        timer = setTimeout(
          () => resolve(fallback),
          START_CLEANUP_TIMEOUT_MILLISECONDS,
        );
      }),
    ]);
  } catch (error: unknown) {
    logCaughtError("AgentPlanStartCleanup", error);
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

/** A failed or unreachable owner is evidence for a hint, never a start gate. */
export async function attemptPlanStartCleanup(
  clean: () => Promise<boolean>,
): Promise<boolean> {
  return settleWithin(clean, false);
}

function cleanupIdentity(step: AgentPlanStepResult): string | undefined {
  return step.execution?.target.kind === "remote"
    ? (step.remote?.jobId ?? step.execution.attemptId)
    : (step.script?.instanceId ?? step.session?.instanceId);
}

/** Loop iterations repeat a node ID; only the attempt tells two of them apart. */
function attemptKey(step: AgentPlanStepResult): string | null {
  const attempt =
    step.execution?.target.kind === "remote"
      ? step.execution.attemptId
      : (step.script?.instanceId ?? step.session?.instanceId);
  return attempt ? `${step.id}\u0000${attempt}` : null;
}

function isRemoteCleanupStep(step: AgentPlanStepResult): boolean {
  if (step.session?.runnerJob || step.script?.runnerJob) return true;
  if (step.session?.runnerOwned || step.script?.runnerOwned) return true;
  return step.execution?.target.kind === "remote";
}

async function decisionFor(
  run: AgentPlanRun,
  remote: StartCleanupRemote | undefined,
): Promise<CleanupDecision | null> {
  const view = await settleWithin<RemoteCleanupView | null>(
    async () => (remote?.cleanupPass ? remote.cleanupPass(run) : null),
    null,
  );
  if (!view) return null;
  const attempts = new Map<string, AgentPlanStepResult>();
  // The latest record of a reused session wins, as in the entries of the call.
  for (const step of allPlanRunResults(view.run)) {
    const key = attemptKey(step);
    if (key) attempts.set(key, step);
  }
  return { view, attempts };
}

/** A missing claim proves nothing; only the record of the same attempt can then prove the closeout. */
function isClaimConfirmed(
  decision: CleanupDecision,
  claim: RunnerClaim,
  step?: AgentPlanStepResult,
): boolean {
  const stored = decision.view.run.runnerJobs?.find(
    (job) => job.jobId === claim.jobId,
  );
  if (stored)
    return (
      stored.closeout === "confirmed" &&
      stored.connectionId === claim.connectionId &&
      stored.attemptId === claim.attemptId
    );
  const key = step && attemptKey(step);
  const updated = key ? decision.attempts.get(key) : undefined;
  const reference = updated?.session?.runnerJob ?? updated?.script?.runnerJob;
  return Boolean(
    updated &&
    reference?.jobId === claim.jobId &&
    !isRemoteCloseoutUnconfirmed(updated),
  );
}

function isOwnedStepConfirmed(
  decision: CleanupDecision,
  step: AgentPlanStepResult,
): boolean {
  const key = attemptKey(step);
  const updated = key ? decision.attempts.get(key) : undefined;
  if (!updated || isRemoteCloseoutUnconfirmed(updated)) return false;
  // The recovery may restore the claim of the attempt; then the claim decides.
  const reference = updated.session?.runnerJob ?? updated.script?.runnerJob;
  return !reference || isClaimConfirmed(decision, reference, updated);
}

function isRemoteAttemptConfirmed(
  decision: CleanupDecision,
  step: AgentPlanStepResult,
): boolean {
  const key = attemptKey(step);
  const updated = key ? decision.attempts.get(key) : undefined;
  const execution = updated?.execution;
  if (
    !updated ||
    execution?.target.kind !== "remote" ||
    isRemoteCloseoutUnconfirmed(updated)
  )
    return false;
  // A runner job without a recorded remote closeout is still pending.
  return (
    updated.remote !== undefined ||
    !decision.view.jobs.has(
      runnerAttemptKey({
        connectionId: execution.target.connectionId,
        attemptId: execution.attemptId,
      }),
    )
  );
}

function ownedInstanceId(step: AgentPlanStepResult): string {
  return step.session?.instanceId ?? step.script?.instanceId ?? step.id;
}

function remoteAttemptId(step: AgentPlanStepResult): string {
  return step.remote?.jobId ?? step.execution?.attemptId ?? step.id;
}

function remoteProcess(
  decision: CleanupDecision | null,
  step: AgentPlanStepResult,
): AgentPlanReleasedProcess {
  const runnerJob = step.session?.runnerJob ?? step.script?.runnerJob;
  if (runnerJob)
    return remoteAttempt(
      runnerJob.jobId,
      decision !== null && isClaimConfirmed(decision, runnerJob, step),
    );
  if (step.session?.runnerOwned || step.script?.runnerOwned)
    return remoteAttempt(
      ownedInstanceId(step),
      decision !== null && isOwnedStepConfirmed(decision, step),
    );
  return remoteAttempt(
    remoteAttemptId(step),
    decision !== null && isRemoteAttemptConfirmed(decision, step),
  );
}

function remoteAttempt(
  instanceId: string,
  confirmed: boolean,
): AgentPlanReleasedProcess {
  return { instanceId, processId: null, kind: "remote_attempt", confirmed };
}

/**
 * Uses the same owned session, script and runner boundaries as Recovery → Release.
 * @remarks
 * All remote entries of one call share a single cleanup pass of the source
 * run: one stop per open job ID and one batched recheck, never a run-wide
 * stop or progress read per historical entry.
 */
export async function cleanupPlanStartOwner(
  run: AgentPlanRun,
  localOwners: readonly string[],
  remote?: StartCleanupRemote,
): Promise<readonly AgentPlanReleasedProcess[]> {
  // A reboot ended every local process of a run that worked only before it.
  const hasRebooted = await hasEndedWithReboot(run);
  const steps = new Map<string, AgentPlanStepResult>();
  for (const step of allPlanRunResults(run)) {
    const identity = cleanupIdentity(step);
    if (identity) steps.set(identity, step);
  }
  const recordedJobs = new Set(
    [...steps.values()].flatMap((step) => {
      const job = step.session?.runnerJob ?? step.script?.runnerJob;
      return job ? [job.jobId] : [];
    }),
  );
  const unrecordedJobs = (run.runnerJobs ?? []).filter(
    (job) => !recordedJobs.has(job.jobId),
  );
  const hasRemote =
    unrecordedJobs.length > 0 || [...steps.values()].some(isRemoteCleanupStep);
  const decision = hasRemote ? decisionFor(run, remote) : Promise.resolve(null);
  const cleanup: Promise<AgentPlanReleasedProcess | null>[] = [
    ...steps.values(),
  ].map(async (step) =>
    isRemoteCleanupStep(step)
      ? remoteProcess(await decision, step)
      : localProcess(run, step, hasRebooted),
  );
  for (const job of unrecordedJobs)
    cleanup.push(
      decision.then((current) =>
        remoteAttempt(
          job.jobId,
          current !== null && isClaimConfirmed(current, job),
        ),
      ),
    );
  for (const instanceId of localOwners) {
    if (steps.has(instanceId)) continue;
    cleanup.push(
      (async () => ({
        instanceId,
        processId: null,
        kind: "local_session" as const,
        confirmed: await attemptPlanStartCleanup(
          async () => (await settleManagedLocalOwner(instanceId)) === true,
        ),
      }))(),
    );
  }
  return (await Promise.all(cleanup)).filter((entry) => entry !== null);
}

async function localProcess(
  run: AgentPlanRun,
  step: AgentPlanStepResult,
  hasRebooted: boolean,
): Promise<AgentPlanReleasedProcess | null> {
  const record = step.script ?? step.session;
  if (!record) return null;
  const confirmed = await attemptPlanStartCleanup(async () => {
    if (hasRebooted) return true;
    if (step.script) {
      if (step.script.namespace)
        if (
          !(await forceOwnedNamespace(step.script.namespace, record.instanceId))
        )
          return false;
      const checked = await endInterruptedScript(step);
      return checked.script?.closeout === "confirmed";
    }
    if (!step.session) return true;
    if (!step.session.namespace) {
      const managed = await settleManagedLocalOwner(record.instanceId);
      if (managed !== null)
        return (
          managed &&
          !run.resourceReleases?.some((release) =>
            release.processes.some(
              (process) =>
                process.instanceId === record.instanceId && !process.confirmed,
            ),
          )
        );
      if (record.closeout === "confirmed" || record.closeout === "not_needed")
        return true;
      return (await endTaggedProcesses(record.instanceId)).remaining === 0;
    }
    if (!(await forceOwnedNamespace(step.session.namespace, record.instanceId)))
      return false;
    const checked = await endInterruptedSession(
      { ...step, session: { ...step.session, closeout: "pending" } },
      run.startedAt,
    );
    return checked.session?.closeout === "confirmed";
  });
  return {
    instanceId: record.instanceId,
    processId: record.processId,
    kind: step.script ? "local_script" : "local_session",
    confirmed,
  };
}

/** What a fresh start needs to clean the temporary job data of the earlier runs of its plan. */
export interface PlanStartScratchRequest {
  /** Only earlier runs of this plan are cleaned; other plans and their sessions stay untouched. */
  readonly planId: string;
  /** The run the fresh start admits; its own scratch is never touched. */
  readonly startedRunId: string;
  readonly find: (runId: string) => Promise<AgentPlanRun | null>;
  readonly localOwners: (runId: string) => Promise<readonly string[]>;
  readonly remote?: StartCleanupRemote;
}

/** Earlier runs whose temporary job data was removed, and those that kept it for lack of a confirmed process end. */
export interface PlanStartScratchOutcome {
  readonly removedRunIds: readonly string[];
  readonly unconfirmedRunIds: readonly string[];
}

/**
 * Removes the temporary job data of earlier, ended runs of one plan once their process end is confirmed.
 * @remarks
 * Reuses the process cleanup of a start takeover, so local sessions, scripts
 * and remote jobs count as ended only on proof. A run without a stored record,
 * a run of another plan and a run that still holds the plan are left alone;
 * reports and saved results live in the database and are never touched.
 */
export async function cleanupPlanStartScratch(
  request: PlanStartScratchRequest,
): Promise<PlanStartScratchOutcome> {
  const removedRunIds: string[] = [];
  const unconfirmedRunIds: string[] = [];
  for (const runId of await temporaryPlanRunIds()) {
    if (runId === request.startedRunId) continue;
    const run = await request.find(runId);
    if (!run || run.planId !== request.planId || isActivePlanRun(run.status))
      continue;
    const processes = await cleanupPlanStartOwner(
      run,
      await request.localOwners(runId),
      request.remote,
    );
    if (!processes.every((process) => process.confirmed)) {
      unconfirmedRunIds.push(runId);
      continue;
    }
    await removePlanTemporaryRun(runId);
    removedRunIds.push(runId);
  }
  return { removedRunIds, unconfirmedRunIds };
}
