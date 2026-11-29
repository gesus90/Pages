import { planContentDigest } from "@/backend/agents/AgentPlanContentDigest";
import { logCaughtError } from "@/backend/logging/Logger";
import { LOCAL_RUNNER_CONNECTION_ID } from "@/backend/service/runner/LocalRunnerIdentity";
import { recoverManagedRunnerRun } from "@/backend/service/runner/RunnerManagedRecovery";
import { runnerAttemptKey } from "@/backend/service/runner/RunnerServiceSupport";
import { allPlanRunResults } from "@/definition/AgentPlanLoopResults";
import { isRemoteCloseoutUnconfirmed } from "@/definition/AgentPlanRemoteCloseout";
import { isActivePlanRun } from "@/definition/AgentPlanRunState";

import { isOriginalRemoteJob } from "./AgentPlanRemoteCancellation";

import type { AgentPlanRunRepository } from "@/backend/database/repositories/agent/AgentPlanRunRepository";
import type { RunnerService } from "@/backend/service/runner/RunnerService";
import type { RunnerAttemptKey } from "@/backend/service/runner/RunnerServiceSupport";
import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { RunnerJob } from "@/definition/RunnerProtocol";

/** The runner calls of a cleanup pass; adapters without the batched read fall back to one read per attempt. */
export type RemoteCleanupRunners = Pick<RunnerService, "progress" | "cancel"> &
  Partial<Pick<RunnerService, "planProgress">>;

interface RemoteCleanupDependencies {
  readonly runners: RemoteCleanupRunners;
  readonly runs: Pick<AgentPlanRunRepository, "find" | "update">;
}

/**
 * The shared view of a source run after one cleanup pass.
 * @remarks
 * Every cleanup entry of the pass is decided from this view; none of them
 * reads the run or the runner again.
 */
export interface RemoteCleanupView {
  /** The source run with its stored claims and the closeout facts this pass read. */
  readonly run: AgentPlanRun;
  /** The runner job of each attempt this pass read, keyed by `runnerAttemptKey`; an absent key proves nothing. */
  readonly jobs: ReadonlyMap<string, RunnerJob>;
}

interface OpenRunnerJob extends RunnerAttemptKey {
  readonly jobId: string;
}

/** Read facts of the pass: a key that is present was read, `undefined` means the store holds no job. */
type AttemptFacts = Map<string, RunnerJob | undefined>;

function isConfirmedRunnerJob(job: RunnerJob | undefined): boolean {
  return (
    job?.outcome?.closeout === "confirmed" ||
    job?.cancellation?.closeout === "confirmed"
  );
}

/** Every attempt the managed recovery and the stop of a run can ask the runner about. */
function cleanupAttempts(run: AgentPlanRun): readonly RunnerAttemptKey[] {
  const attempts: RunnerAttemptKey[] = (run.runnerJobs ?? []).map((job) => ({
    connectionId: job.connectionId,
    attemptId: job.attemptId,
  }));
  for (const step of allPlanRunResults(run)) {
    const reference = step.session?.runnerJob ?? step.script?.runnerJob;
    if (reference) attempts.push(reference);
    const execution = step.execution;
    const remoteConnection =
      execution?.target.kind === "remote"
        ? execution.target.connectionId
        : undefined;
    if (step.script?.runnerOwned && !step.script.runnerJob)
      attempts.push({
        connectionId: remoteConnection ?? LOCAL_RUNNER_CONNECTION_ID,
        attemptId: step.script.attemptId,
      });
    if (execution && remoteConnection)
      attempts.push({
        connectionId: remoteConnection,
        attemptId: execution.attemptId,
      });
  }
  return attempts;
}

function uniqueAttempts(
  attempts: readonly RunnerAttemptKey[],
): readonly RunnerAttemptKey[] {
  const unique = new Map<string, RunnerAttemptKey>();
  for (const attempt of attempts)
    unique.set(runnerAttemptKey(attempt), {
      connectionId: attempt.connectionId,
      attemptId: attempt.attemptId,
    });
  return [...unique.values()];
}

async function readAttempts(
  runners: RemoteCleanupRunners,
  runId: string,
  attempts: readonly RunnerAttemptKey[],
  facts: AttemptFacts,
): Promise<void> {
  const unique = uniqueAttempts(attempts);
  if (!unique.length) return;
  let found: ReadonlyMap<string, RunnerJob>;
  if (runners.planProgress) found = await runners.planProgress(runId, unique);
  else {
    const each = new Map<string, RunnerJob>();
    for (const attempt of unique) {
      const job = await runners.progress(
        attempt.connectionId,
        runId,
        attempt.attemptId,
      );
      if (job) each.set(runnerAttemptKey(attempt), job);
    }
    found = each;
  }
  for (const attempt of unique) {
    const key = runnerAttemptKey(attempt);
    facts.set(key, found.get(key));
  }
}

/** Answers the managed recovery from the facts of the pass; an attempt it did not read is asked directly. */
function factSource(
  sourceRunId: string,
  facts: AttemptFacts,
  runners: RemoteCleanupRunners,
): Pick<RunnerService, "progress"> {
  return {
    progress: async (connectionId, runId, attemptId) => {
      const key = runnerAttemptKey({ connectionId, attemptId });
      if (runId === sourceRunId && facts.has(key)) return facts.get(key);
      return runners.progress(connectionId, runId, attemptId);
    },
  };
}

function hasConfirmedClaim(
  run: AgentPlanRun,
  reference: OpenRunnerJob,
): boolean {
  return Boolean(
    run.runnerJobs?.some(
      (job) =>
        job.jobId === reference.jobId &&
        job.connectionId === reference.connectionId &&
        job.attemptId === reference.attemptId &&
        job.closeout === "confirmed",
    ),
  );
}

function remoteAttemptJob(
  run: AgentPlanRun,
  step: AgentPlanStepResult,
  facts: AttemptFacts,
): OpenRunnerJob | null {
  const execution = step.execution;
  if (execution?.target.kind !== "remote" || !isRemoteCloseoutUnconfirmed(step))
    return null;
  const attempt = {
    connectionId: execution.target.connectionId,
    attemptId: execution.attemptId,
  };
  const job = facts.get(runnerAttemptKey(attempt));
  // Only the job this run's journal names as the original attempt may be stopped.
  if (!isOriginalRemoteJob(run, step, job)) return null;
  return { ...attempt, jobId: job.jobId };
}

/** The jobs of the run without a confirmed closeout, each named once. */
function openRunnerJobs(
  run: AgentPlanRun,
  facts: AttemptFacts,
): readonly OpenRunnerJob[] {
  const open = new Map<string, OpenRunnerJob>();
  const add = (job: OpenRunnerJob): void => {
    const fact = facts.get(runnerAttemptKey(job));
    if (fact?.jobId === job.jobId && isConfirmedRunnerJob(fact)) return;
    open.set(`${job.connectionId}:${job.jobId}`, job);
  };
  for (const job of run.runnerJobs ?? [])
    if (job.closeout !== "confirmed") add(job);
  for (const step of allPlanRunResults(run)) {
    const reference = step.session?.runnerJob ?? step.script?.runnerJob;
    if (
      reference &&
      isRemoteCloseoutUnconfirmed(step) &&
      !hasConfirmedClaim(run, reference)
    )
      add(reference);
    const attemptJob = remoteAttemptJob(run, step, facts);
    if (attemptJob) add(attemptJob);
  }
  return [...open.values()];
}

/** A stop that does not reach its runner leaves the job open; the pass then reports it unconfirmed. */
async function stopRunnerJob(
  runners: RemoteCleanupRunners,
  job: OpenRunnerJob,
): Promise<void> {
  try {
    await runners.cancel(job.connectionId, job.jobId);
  } catch (error: unknown) {
    logCaughtError("AgentPlanRemoteCleanupPass", error);
  }
}

function foundJobs(facts: AttemptFacts): ReadonlyMap<string, RunnerJob> {
  const jobs = new Map<string, RunnerJob>();
  for (const [key, job] of facts) if (job) jobs.set(key, job);
  return jobs;
}

/**
 * Replays the durable closeout facts of a run from one batched runner read.
 * @param run - The run with its stored claims.
 * @param runners - The runner view of the run's attempts.
 * @returns The run with the projected closeout facts, as `recoverManagedRunnerRun` returns it.
 * @remarks
 * An active run is returned unchanged without any read, as the managed
 * recovery does.
 */
export async function recoverRunnerRunInBatch(
  run: AgentPlanRun,
  runners: RemoteCleanupRunners,
): Promise<AgentPlanRun> {
  if (isActivePlanRun(run.status)) return run;
  const facts: AttemptFacts = new Map();
  await readAttempts(runners, run.id, cleanupAttempts(run), facts);
  return recoverManagedRunnerRun(run, factSource(run.id, facts, runners));
}

/**
 * Runs one cleanup pass over the remote attempts of a source run.
 * @param run - The authorized source run.
 * @param dependencies - The stored runs and the runner boundary.
 * @returns The shared view every cleanup entry of the pass is decided from.
 * @remarks
 * The pass reads the stored run once and the runner jobs of all its attempts
 * in one batch, sorts out jobs whose closeout is already confirmed, stops
 * each still open job ID once and reads only those jobs again for their
 * confirmation. A job that is missing from every record stays unconfirmed.
 */
export async function runRemoteCleanupPass(
  run: AgentPlanRun,
  dependencies: RemoteCleanupDependencies,
): Promise<RemoteCleanupView> {
  const { runners, runs } = dependencies;
  const stored = await runs.find(run.id);
  const current = { ...run, runnerJobs: stored?.runnerJobs ?? run.runnerJobs };
  const facts: AttemptFacts = new Map();
  await readAttempts(runners, run.id, cleanupAttempts(current), facts);
  const source = factSource(run.id, facts, runners);
  let recovered = await recoverManagedRunnerRun(current, source);
  const open = openRunnerJobs(recovered, facts);
  for (const job of open) await stopRunnerJob(runners, job);
  if (open.length) {
    await readAttempts(runners, run.id, open, facts);
    recovered = await recoverManagedRunnerRun(current, source);
  }
  if (planContentDigest(recovered) !== planContentDigest(current))
    await runs.update(recovered);
  return { run: recovered, jobs: foundJobs(facts) };
}
