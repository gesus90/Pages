import { isAgentErrorCode } from "@/backend/error/AgentErrors";
import {
  classifyPlanStepFailure,
  failedPlanAttempts,
  planBlockerClassOf,
} from "@/backend/service/agents/AgentPlanBlockerRules";
import { classifyAgentRunError } from "@/backend/service/agents/diagnosis/AgentRunErrorClassifier";
import { stepTimes } from "@/backend/service/agents/diagnosis/RunFailures";
import { PLAN_BLOCKER_RETRIES } from "@/definition/AgentPlanRetry";
import { PICA_MOBILE_MAXIMUM_FLOW_ERROR_LENGTH } from "@/definition/PicaMobileProtocol";

import { toIsoTime } from "./PicaMobilePlanRows";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanBlockerClass } from "@/definition/AgentPlanRetry";
import type { PicaMobileFlowDetail } from "@/definition/PicaMobileProtocol";

interface StepSource {
  readonly kind: "agent" | "script";
  readonly provider?: string;
}

/** Older records can append diagnostics to a code. Never copy those into a message. */
function errorCode(text: string | null | undefined): string | undefined {
  return /^\s*([A-Za-z][A-Za-z0-9_]{0,99})(?=$|[\s:])/u.exec(text ?? "")?.[1];
}

function failureClassOf(
  step: AgentPlanStepResult,
): AgentPlanBlockerClass | undefined {
  const retry = step.session?.retry;
  const last = retry?.attempts.at(-1);
  const recorded =
    step.failureStop?.failureClass ?? retry?.failureClass ?? last?.failureClass;
  if (recorded) return recorded;
  if (last) return planBlockerClassOf(last.code);
  if (step.status !== "failed") return undefined;
  return classifyPlanStepFailure({
    error: errorCode(step.error),
    acceptance: step.session?.acceptance,
  });
}

/** Only Pages' fixed messages are safe. Even one line of arbitrary output can be an environment value. */
function flowError(
  failureClass: AgentPlanBlockerClass,
  text: string | null | undefined,
): NonNullable<PicaMobileFlowDetail["error"]> {
  const code = errorCode(text);
  const { errorClass, errorMessage } = classifyAgentRunError(code);
  if (errorClass === "unknown" && !isAgentErrorCode(code))
    return { class: failureClass };
  // Some operator hints include a configuration path. Keep only path-free sentences.
  const safe = errorMessage
    .split(/(?<=\.)\s+/u)
    .filter((sentence) => !/[/\\]/u.test(sentence))
    .join(" ");
  if (!safe) return { class: failureClass };
  const message = safe
    .slice(0, PICA_MOBILE_MAXIMUM_FLOW_ERROR_LENGTH)
    .replace(/[\uD800-\uDBFF]$/u, "");
  return {
    class: failureClass,
    message,
    truncated: message !== errorMessage || text?.trim() !== code,
  };
}

function stepError(
  step: AgentPlanStepResult,
  failureClass: AgentPlanBlockerClass | undefined,
): PicaMobileFlowDetail["error"] {
  if (!failureClass) return null;
  const retry = step.session?.retry;
  const last = retry?.attempts.at(-1)?.code;
  if (step.status === "failed")
    return flowError(failureClass, step.error ?? last);
  if (
    (step.status === "running" || step.status === "paused") &&
    (retry?.state === "waiting" || retry?.state === "blocked")
  )
    return flowError(failureClass, last);
  return null;
}

/** The retry history contains failures only, including the last one during a wait. */
function attemptNumber(step: AgentPlanStepResult): number {
  if (step.failureStop) return step.failureStop.totalAttempts;
  const session = step.session;
  const retry = session?.retry;
  if (!retry) return 1;
  const failed = retry.attempts.length;
  if (retry.state === "running" || retry.state === "completed")
    return failed + 1;
  if (
    retry.state === "cancelled" &&
    session?.attemptId &&
    session.attemptId !== retry.attempts.at(-1)?.attemptId
  )
    return failed + 1;
  return Math.max(1, failed);
}

function stepAttempt(
  step: AgentPlanStepResult,
  isScript: boolean,
  failureClass: AgentPlanBlockerClass | undefined,
): PicaMobileFlowDetail["attempt"] {
  const number = attemptNumber(step);
  if (isScript || !failureClass) return { number, max: number };
  const stop = step.failureStop;
  const attempts = step.session?.retry?.attempts ?? [];
  // The number counts every attempt, whereas each class has its own budget.
  const failed = stop?.attempts ?? failedPlanAttempts(attempts, failureClass);
  const other = (stop?.totalAttempts ?? attempts.length) - failed;
  const limit = stop?.maximumAttempts ?? PLAN_BLOCKER_RETRIES[failureClass] + 1;
  return { number, max: Math.max(number, other + limit) };
}

/** A retry can still hold the previous session until dispatch or after a refused start. */
function hasEarlierSession(step: AgentPlanStepResult): boolean {
  const session = step.session;
  const retry = session?.retry;
  const last = retry?.attempts.at(-1);
  if (!last || !session?.attemptId) return false;
  if (retry?.state === "running") {
    // Remote retries keep their attempt ID but start a different job.
    if (step.remote && step.remote.jobId === session.instanceId) return false;
    return last.attemptId === session.attemptId;
  }
  return (
    (retry?.state === "waiting" || retry?.state === "blocked") &&
    last.attemptId !== session.attemptId
  );
}

function reasoningEffort(step: AgentPlanStepResult): string | null {
  const requested = step.session?.requested;
  const confirmed = step.session?.effective?.reasoningEffort;
  if (confirmed && confirmed !== "default") return confirmed;
  const effort = requested
    ? requested.reasoningEffort
    : step.execution?.modelAccess.reasoningEffort;
  return effort && effort !== "default" ? effort : null;
}

function stepProvider(
  step: AgentPlanStepResult,
  source: StepSource,
): string | undefined {
  return (
    step.execution?.modelAccess.provider ??
    source.provider ??
    step.session?.runner
  );
}

function stepModelId(step: AgentPlanStepResult): string | undefined {
  const session = step.session;
  return (
    session?.effective?.model ??
    session?.requested?.model ??
    step.execution?.modelAccess.model
  );
}

function stepModel(
  step: AgentPlanStepResult,
  source: StepSource,
): PicaMobileFlowDetail["model"] {
  if (source.kind === "script") return null;
  const provider = stepProvider(step, source);
  const model = stepModelId(step);
  if (!model || !provider) return null;
  return {
    connectionName: connectionName(step),
    provider,
    model,
    reasoningEffort: reasoningEffort(step),
  };
}

function connectionName(step: AgentPlanStepResult): string {
  // A remote session's request names the runner host, not the model connection.
  const access = step.execution?.modelAccess;
  const requested = step.session?.requested?.connectionName;
  if (step.execution?.target?.kind === "remote" && access?.connectionName)
    return access.connectionName;
  return requested ?? access?.connectionName ?? "";
}

function attemptEnd(
  step: AgentPlanStepResult,
  end: string | null,
): string | undefined {
  const session = step.session;
  // Shared sessions can close several iterations after this turn.
  if (step.status !== "running" && session?.turnEndedAt)
    return session.loop || session.group || session.event
      ? session.turnEndedAt
      : (end ?? session.turnEndedAt);
  return end ?? undefined;
}

function nextAttempt(
  step: AgentPlanStepResult,
  run: AgentPlanRun,
): string | undefined {
  const retry = step.session?.retry;
  if (
    run.status !== "running" ||
    run.stopRequested ||
    (step.status !== "running" && step.status !== "failed") ||
    step.failureStop ||
    retry?.state !== "waiting"
  )
    return undefined;
  return toIsoTime(retry.nextAttemptAt ?? "");
}

function attemptTimes(
  step: AgentPlanStepResult,
  run: AgentPlanRun,
  hasPreviousSession: boolean,
): Pick<PicaMobileFlowDetail, "startedAt" | "endedAt" | "nextAttemptAt"> {
  const retry = step.session?.retry;
  const times = stepTimes(step);
  const startedAt = hasPreviousSession
    ? undefined
    : toIsoTime(times.startedAt ?? "");
  const end = hasPreviousSession ? undefined : attemptEnd(step, times.endedAt);
  const lastEnd =
    retry?.state === "waiting" || retry?.state === "blocked"
      ? retry.attempts.at(-1)?.endedAt
      : undefined;
  const endedAt = toIsoTime(end ?? lastEnd ?? "");
  const nextAttemptAt = nextAttempt(step, run);
  return {
    ...(startedAt ? { startedAt } : {}),
    ...(endedAt ? { endedAt } : {}),
    ...(nextAttemptAt ? { nextAttemptAt } : {}),
  };
}

/**
 * Projects a single recorded attempt for the flow and its change key.
 * @remarks
 * A write observer has no plan structure. Its key follows changes to the
 * records, while the flow supplies the exact kind and frozen API provider.
 */
export function planFlowDetail(
  step: AgentPlanStepResult,
  run: AgentPlanRun,
  source?: StepSource,
): PicaMobileFlowDetail | undefined {
  if (step.status === "waiting") return undefined;
  const failureClass = failureClassOf(step);
  const error = stepError(step, failureClass);
  if (
    step.status === "skipped" ||
    step.skipped ||
    (step.status === "cancelled" &&
      step.cancellation === "not_started" &&
      !step.session?.retry)
  )
    return { attempt: { number: 0, max: 0 }, model: null, error };
  const recorded: StepSource = source ?? {
    kind:
      step.script || step.execution?.modelAccess.provider === "script"
        ? "script"
        : "agent",
  };
  const hasPreviousSession = hasEarlierSession(step);
  return {
    attempt: stepAttempt(step, recorded.kind === "script", failureClass),
    model: hasPreviousSession ? null : stepModel(step, recorded),
    ...attemptTimes(step, run, hasPreviousSession),
    error,
  };
}
