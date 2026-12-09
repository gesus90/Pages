import { createHash } from "node:crypto";

import { redactLogText } from "@/backend/logging/LogRedaction";
import { allPlanRunResults } from "@/definition/AgentPlanLoopResults";
import { isActivePlanRun } from "@/definition/AgentPlanRunState";

import type { ForcedReleaseObstacles } from "@/backend/database/repositories/agent/AgentPlanForcedLockReleaseRepository";
import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanLoopRun } from "@/definition/AgentPlanLoopRun";
import type {
  ForcedReleaseAuditEntry,
  ForcedReleaseCloseout,
  ForcedReleaseJobStatus,
  ForcedReleaseRefusal,
  ForcedReleaseRunnerFact,
  ForcedReleaseSource,
  ForcedReleaseStoredState,
} from "@/definition/AgentPlanForcedRelease";

/** What the decision about one forced release is made from. */
export interface ForcedReleaseEvaluationInput {
  readonly run: AgentPlanRun;
  /** Whether the plan engine still drives the run. */
  readonly isEngineActive: boolean;
  readonly obstacles: ForcedReleaseObstacles;
  /** The first local writer that lives or cannot be checked, when there is one. */
  readonly localWriter: ForcedReleaseRefusal | null;
  readonly stored: readonly ForcedReleaseStoredState[];
  readonly facts: readonly ForcedReleaseRunnerFact[];
}

/** The outcome of the checks: what stops the release, and what it needs beyond the reason. */
export interface ForcedReleaseEvaluation {
  readonly blockers: readonly ForcedReleaseRefusal[];
  readonly regularRefusal: ForcedReleaseRefusal | null;
  readonly requiresUnverifiedConfirmation: boolean;
}

const TERMINAL_STATUSES: ReadonlySet<ForcedReleaseJobStatus> = new Set([
  "completed",
  "failed",
  "interrupted",
  "lost",
]);
/** The most entries of one kind a refusal list names; the rest changes nothing for the decision. */
const MAXIMUM_LISTED = 10;
const MAXIMUM_LOG_LENGTH = 3_000;

function storedCloseout(closeout: string | undefined): ForcedReleaseCloseout {
  if (closeout === "confirmed" || closeout === "not_needed") return "confirmed";
  return closeout === "failed" ? "failed" : "unknown";
}

function loopCloseout(loop: AgentPlanLoopRun): ForcedReleaseCloseout {
  if (
    loop.cleanup === "failed" ||
    loop.sessions.some((session) => session.closeout === "failed")
  )
    return "failed";
  const isOpen =
    loop.cleanup === "pending" ||
    loop.sessions.some(
      (session) =>
        session.state === "open" ||
        session.instanceId === null ||
        session.closeout === "pending",
    );
  return isOpen ? "unknown" : "confirmed";
}

function stepAttemptIds(step: AgentPlanStepResult): readonly string[] {
  const identifiers = [
    step.session?.runnerJob?.attemptId,
    step.script?.runnerJob?.attemptId,
    step.session?.attemptId,
    step.script?.attemptId,
    step.execution?.attemptId,
  ];
  return identifiers.filter(
    (identifier): identifier is string => typeof identifier === "string",
  );
}

function isRunnerAttempt(step: AgentPlanStepResult): boolean {
  return (
    step.session?.runnerJob !== undefined ||
    step.script?.runnerJob !== undefined ||
    step.session?.runnerOwned === true ||
    step.script?.runnerOwned === true ||
    step.execution?.target.kind === "remote"
  );
}

function attemptState(
  step: AgentPlanStepResult,
  claimed: ReadonlySet<string>,
): ForcedReleaseStoredState | null {
  const attemptIds = stepAttemptIds(step);
  if (!isRunnerAttempt(step) || attemptIds.some((id) => claimed.has(id)))
    return null;
  const closeout =
    step.remote?.closeout ?? step.session?.closeout ?? step.script?.closeout;
  const runnerJob = step.session?.runnerJob ?? step.script?.runnerJob;
  return {
    kind: "remote_attempt",
    stepId: step.id,
    attemptId: attemptIds[0] ?? null,
    jobId: runnerJob?.jobId ?? null,
    closeout: storedCloseout(closeout),
  };
}

/**
 * The closeout Pages stored for each runner job, remote attempt and loop of a run.
 * @param run - The ended run as the store holds it.
 * @returns One entry per runner claim, per remote attempt no claim covers, and per loop.
 */
export function storedCloseouts(
  run: AgentPlanRun,
): readonly ForcedReleaseStoredState[] {
  const jobs = run.runnerJobs ?? [];
  const claimed = new Set(
    jobs.flatMap((job) => [
      job.attemptId,
      job.recordingAttemptId ?? job.attemptId,
    ]),
  );
  const entries: ForcedReleaseStoredState[] = jobs.map((job) => ({
    kind: "runner_job",
    stepId: job.stepId,
    attemptId: job.attemptId,
    jobId: job.jobId,
    closeout: storedCloseout(job.closeout),
  }));
  for (const step of allPlanRunResults(run)) {
    const state = attemptState(step, claimed);
    if (state) entries.push(state);
  }
  for (const loop of run.loops ?? [])
    entries.push({
      kind: "loop",
      stepId: loop.id,
      attemptId: null,
      jobId: null,
      closeout: loopCloseout(loop),
    });
  return entries;
}

/** The obligations no administrator can override, each named by the step or resource it concerns. */
export function obstacleRefusals(
  obstacles: ForcedReleaseObstacles,
): readonly ForcedReleaseRefusal[] {
  return [
    ...obstacles.leases
      .slice(0, MAXIMUM_LISTED)
      .map((lease): ForcedReleaseRefusal => ({
        code: "lease_open",
        ...(lease.stepId === null ? {} : { stepId: lease.stepId }),
      })),
    ...obstacles.owners
      .slice(0, MAXIMUM_LISTED)
      .map((owner): ForcedReleaseRefusal => ({
        code: "owner_open",
        stepId: owner.stepId,
        attemptId: owner.attemptId,
      })),
    ...obstacles.cleanups
      .slice(0, MAXIMUM_LISTED)
      .map((cleanup): ForcedReleaseRefusal => ({
        code: "cleanup_open",
        detail: cleanup.blocker,
      })),
    ...obstacles.apiCleanups
      .slice(0, MAXIMUM_LISTED)
      .map((cleanup): ForcedReleaseRefusal => ({
        code: "api_cleanup_open",
        stepId: cleanup.stepId,
        attemptId: cleanup.attemptId,
      })),
    ...obstacles.commands
      .slice(0, MAXIMUM_LISTED)
      .map((command): ForcedReleaseRefusal => ({
        code: "command_open",
        detail: command.action,
      })),
  ];
}

function factSubject(fact: ForcedReleaseRunnerFact): ForcedReleaseRefusal {
  return {
    code: "job_status_unclear",
    stepId: fact.stepId,
    attemptId: fact.attemptId,
    ...(fact.jobId === null ? {} : { jobId: fact.jobId }),
  };
}

/** The refusal a job's facts cause, or `null` when they allow the release. */
function factRefusal(
  fact: ForcedReleaseRunnerFact,
): ForcedReleaseRefusal | null {
  const subject = factSubject(fact);
  if (fact.process === "alive") return { ...subject, code: "process_alive" };
  if (fact.scope === "alive") return { ...subject, code: "scope_alive" };
  if (!fact.isReachable) return null;
  if (fact.jobStatus !== null && !TERMINAL_STATUSES.has(fact.jobStatus))
    return { ...subject, code: "job_not_ended", detail: fact.jobStatus };
  // A reachable runner with an unknown or contradictory status proves no end.
  if (fact.jobStatus === null || !fact.isStatusClear) return subject;
  return null;
}

// Only the runner's own report proves that a job ended. What the host shows of
// the process alone is not enough: a runner that is not reachable always needs
// the explicit confirmation, whatever the host says.
function isVerifiedEnded(fact: ForcedReleaseRunnerFact): boolean {
  return (
    fact.isReachable &&
    fact.isStatusClear &&
    fact.jobStatus !== null &&
    TERMINAL_STATUSES.has(fact.jobStatus)
  );
}

/** Whether a stored closeout that is not confirmed has a runner or host fact that proves its end. */
function isBackedByEvidence(
  entry: ForcedReleaseStoredState,
  facts: readonly ForcedReleaseRunnerFact[],
): boolean {
  if (entry.kind === "loop")
    return facts.length > 0 && facts.every(isVerifiedEnded);
  return facts.some(
    (fact) => fact.attemptId === entry.attemptId && isVerifiedEnded(fact),
  );
}

function regularRefusal(
  input: ForcedReleaseEvaluationInput,
): ForcedReleaseRefusal | null {
  if (isActivePlanRun(input.run.status)) return { code: "run_active" };
  if (input.isEngineActive) return { code: "engine_active" };
  const [obstacle] = obstacleRefusals(input.obstacles);
  if (obstacle) return obstacle;
  const open = input.stored.find((entry) => entry.closeout !== "confirmed");
  if (!open) return null;
  return {
    code: "closeout_unconfirmed",
    stepId: open.stepId,
    ...(open.attemptId === null ? {} : { attemptId: open.attemptId }),
    ...(open.jobId === null ? {} : { jobId: open.jobId }),
    detail: open.closeout,
  };
}

/**
 * Decides which limits stop a forced release and whether it needs the extra confirmation.
 * @param input - The run, its open obligations, its stored closeouts and the facts of its runners.
 * @returns The limits nobody can override, the reason the regular release refuses and the confirmation need.
 * @remarks
 * An active run, an open obligation of the run or its workspace, a job the
 * runner reports as not ended and a live process or scope always block. A
 * runner that is not reachable, or an attempt without a fact, is no proof of
 * an ended job: it needs the explicit confirmation that the end was not verified.
 */
export function evaluateForcedRelease(
  input: ForcedReleaseEvaluationInput,
): ForcedReleaseEvaluation {
  const blockers: ForcedReleaseRefusal[] = [];
  if (isActivePlanRun(input.run.status)) blockers.push({ code: "run_active" });
  else if (input.isEngineActive) blockers.push({ code: "engine_active" });
  blockers.push(...obstacleRefusals(input.obstacles));
  if (input.localWriter) blockers.push(input.localWriter);
  for (const fact of input.facts) {
    const refusal = factRefusal(fact);
    if (refusal) blockers.push(refusal);
  }
  return {
    blockers,
    regularRefusal: regularRefusal(input),
    requiresUnverifiedConfirmation: input.stored.some(
      (entry) =>
        entry.closeout !== "confirmed" &&
        !isBackedByEvidence(entry, input.facts),
    ),
  };
}

/**
 * Binds a confirmation to the requester, the run, its reservations and the facts the preview showed.
 * @param input - The facts of the preview in a fixed order.
 * @returns A digest that differs as soon as one of them changes.
 */
export function forcedReleaseDigest(input: {
  readonly actorId: string;
  readonly planId: string;
  readonly runId: string;
  readonly resources: readonly string[];
  readonly stored: readonly ForcedReleaseStoredState[];
  readonly facts: readonly ForcedReleaseRunnerFact[];
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.actorId,
        input.planId,
        input.runId,
        [...input.resources].sort(),
        input.stored,
        input.facts,
      ]),
    )
    .digest("hex");
}

/**
 * The line a forced release adds to the history of the run.
 * @param source - The surface that asked.
 * @param actorId - The administrator or agent that confirmed.
 * @param entry - The facts of the release, with the reason already redacted.
 * @returns A line without credentials, shortened to a fixed length.
 */
export function forcedReleaseLogMessage(
  source: ForcedReleaseSource,
  actorId: string,
  entry: ForcedReleaseAuditEntry,
): string {
  const closeouts =
    entry.storedCloseouts
      .map((state) => `${state.kind} ${state.stepId}: ${state.closeout}`)
      .join(", ") || "none";
  const facts =
    entry.runnerFacts
      .map(
        (fact) =>
          `${fact.stepId}: job ${fact.jobStatus ?? "runner not reachable"}, closeout ${fact.runnerCloseout ?? "unknown"}, process ${fact.process}, scope ${fact.scope}`,
      )
      .join("; ") || "none";
  const unverified = entry.isUnverifiedEndConfirmed
    ? " The end of the processes could not be verified; the administrator confirmed this."
    : "";
  return redactLogText(
    `Workspace reservations force-released by ${actorId} (${source}) for plan ${entry.planId}, ${String(entry.resources.length)} reservation(s). Reason: ${entry.reason}. Stored closeout: ${closeouts}. Runner facts: ${facts}.${unverified}`,
  ).slice(0, MAXIMUM_LOG_LENGTH);
}
