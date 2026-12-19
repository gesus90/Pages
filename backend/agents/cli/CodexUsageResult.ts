import { readAgentObject } from "@/backend/agents/AgentPayload";
import { providerResetTimestamp } from "@/backend/agents/providers/ProviderReset";
import { AgentError } from "@/backend/error/AgentErrors";
import { CODEX_QUOTA_WINDOWS, readCodexPlan } from "@/definition/CodexQuota";
import {
  isCodexResetOutcome,
  MAX_CODEX_RESET_CREDITS,
} from "@/definition/CodexResetCredit";

import type { AgentErrorCode } from "@/backend/error/AgentErrors";
import type {
  CodexQuotaWindow,
  CodexQuotaWindowKind,
} from "@/definition/CodexQuota";
import type {
  CodexResetCreditsReading,
  CodexResetOutcome,
} from "@/definition/CodexResetCredit";
import type { CodexQuotaReading } from "@/backend/database/repositories/agent/CodexQuotaRepository";

/** The id of the `initialize` request of the usage query. */
export const CODEX_INITIALIZE_REQUEST_ID = 1;

/** The id under which Pages asks the app server for `account/rateLimits/read`. */
export const CODEX_USAGE_REQUEST_ID = 2;

/** The id under which Pages asks the app server for `account/rateLimitResetCredit/consume`. */
export const CODEX_RESET_CREDIT_REQUEST_ID = 3;

/**
 * What one `account/rateLimits/read` query of a Codex connection answered.
 * @remarks
 * It holds only the general Codex quota: the plan the account reports, the
 * windows `primary` and `secondary` as far as the app server named them,
 * whether the account states that its limit is reached, and the reset
 * credits the account can redeem when the answer names them. Credits and the
 * quotas of single models are not read.
 */
export type CodexUsageReading = CodexQuotaReading;

/** Failures the app server names with a message; a code and no text leave this module. */
const NOT_SIGNED_IN =
  /authentication required|not (?:logged|signed) in|log ?in required|sign ?in required/iu;
const SIGN_IN_REJECTED =
  /\b401\b|unauthorized|token.{0,40}(?:expired|invalid|revoked)|refresh token|(?:log|sign) ?in again/iu;

function readLine(line: string): Record<string, unknown> {
  try {
    return readAgentObject(JSON.parse(line));
  } catch {
    // The app server may print other lines; only JSON-RPC messages count.
    return {};
  }
}

/** A response, not a request or notification of the server, to the request with this id. */
function isResponseTo(
  entry: Record<string, unknown>,
  requestId: number,
): boolean {
  return (
    entry.id === requestId &&
    entry.method === undefined &&
    (entry.result !== undefined || entry.error !== undefined)
  );
}

function findResponse(
  stdout: string,
  requestId: number,
): Record<string, unknown> | undefined {
  return stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map(readLine)
    .find((entry) => isResponseTo(entry, requestId));
}

/**
 * Whether a line of the app server output is its answer to the usage request.
 * @param line - One JSON-RPC line.
 */
export function isCodexUsageAnswer(line: string): boolean {
  return isResponseTo(readLine(line), CODEX_USAGE_REQUEST_ID);
}

/**
 * Whether a line of the app server output is its answer to the reset credit request.
 * @param line - One JSON-RPC line.
 */
export function isCodexResetCreditAnswer(line: string): boolean {
  return isResponseTo(readLine(line), CODEX_RESET_CREDIT_REQUEST_ID);
}

/**
 * Tells what a failed query says about the sign-in.
 * @remarks
 * Only the message is read, never logged or passed on: a connection without
 * a ChatGPT sign-in is signed out, a sign-in the server rejected needs a new
 * login, everything else is a failed query that another attempt may fix.
 */
function failureCode(error: Record<string, unknown>): AgentErrorCode {
  const message = typeof error.message === "string" ? error.message : "";
  if (NOT_SIGNED_IN.test(message)) return "cli_not_logged_in";
  if (SIGN_IN_REJECTED.test(message)) return "cli_auth_failed";
  return "cli_check_failed";
}

function readWindow(
  kind: CodexQuotaWindowKind,
  reported: unknown,
): CodexQuotaWindow | null {
  const window = readAgentObject(reported);
  const { usedPercent, windowDurationMins } = window;
  if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent))
    return null;
  const hasDuration =
    typeof windowDurationMins === "number" &&
    Number.isInteger(windowDurationMins) &&
    windowDurationMins > 0;
  return {
    kind,
    usedPercent: Math.min(100, Math.max(0, Math.round(usedPercent))),
    durationMinutes: hasDuration ? windowDurationMins : null,
    resetsAt: providerResetTimestamp(window.resetsAt),
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Picks the snapshot of the general Codex quota out of the answer.
 * @returns `rateLimitsByLimitId.codex` when it exists; otherwise the
 * single-bucket `rateLimits` when it belongs to the general quota, that is
 * when it names the limit `codex` or names none while the answer has no
 * per-limit view; otherwise `null`.
 * @remarks
 * A snapshot of another limit is the quota of a single model and never
 * stands in for the general one.
 */
function generalSnapshot(
  result: Record<string, unknown>,
): Record<string, unknown> | null {
  const byLimitId = result.rateLimitsByLimitId;
  if (isObject(byLimitId) && isObject(byLimitId.codex)) return byLimitId.codex;
  const compatible = result.rateLimits;
  if (!isObject(compatible)) return null;
  if (compatible.limitId === "codex") return compatible;
  const isUnnamed =
    compatible.limitId === null || compatible.limitId === undefined;
  return isUnnamed && !isObject(byLimitId) ? compatible : null;
}

/** The soonest expiry among the available credits the answer lists, `null` when none names one. */
function soonestExpiry(credits: unknown): string | null {
  if (!Array.isArray(credits)) return null;
  const expiries = credits
    .map(readAgentObject)
    .filter((credit) => credit.status === "available")
    .map((credit) => providerResetTimestamp(credit.expiresAt))
    .filter((expiry): expiry is string => expiry !== null)
    .sort();
  return expiries[0] ?? null;
}

/**
 * Reads the reset credits of the answer.
 * @returns The count and the soonest expiry; `undefined` when the answer
 * names no valid count, which is not the same as a count of 0.
 * @remarks
 * The detail list is optional and may be shorter than the count, so the
 * count alone decides how many credits exist and the list only names an expiry.
 */
function readResetCredits(
  result: Record<string, unknown>,
): CodexResetCreditsReading | undefined {
  const summary = result.rateLimitResetCredits;
  if (!isObject(summary)) return undefined;
  const { availableCount, credits } = summary;
  if (
    typeof availableCount !== "number" ||
    !Number.isInteger(availableCount) ||
    availableCount < 0
  )
    return undefined;
  return {
    availableCount: Math.min(availableCount, MAX_CODEX_RESET_CREDITS),
    expiresAt: soonestExpiry(credits),
  };
}

/**
 * Reads the answer of the app server to `account/rateLimits/read`.
 * @param stdout - The JSON-RPC lines the app server printed.
 * @returns The plan, the windows, the limit statement and the reset credits
 * of the general quota.
 * @throws {AgentError} `cli_unexpected_output` when the server did not
 * answer the request, `cli_not_logged_in` or `cli_auth_failed` when it names
 * the missing or rejected sign-in, `cli_check_failed` for any other error.
 */
export function readCodexUsage(stdout: string): CodexUsageReading {
  const message = findResponse(stdout, CODEX_USAGE_REQUEST_ID);
  if (message === undefined) throw new AgentError("cli_unexpected_output");
  if (message.error !== undefined)
    throw new AgentError(failureCode(readAgentObject(message.error)));
  const result = readAgentObject(message.result);
  const snapshot = generalSnapshot(result);
  const isLimitReached =
    result.ordinaryUsageAllowed === false ||
    (snapshot !== null &&
      typeof snapshot.rateLimitReachedType === "string" &&
      snapshot.rateLimitReachedType !== "");
  const resetCredits = readResetCredits(result);
  const credits = resetCredits ? { resetCredits } : {};
  if (snapshot === null)
    return { plan: null, windows: [], isLimitReached, ...credits };
  const windows = CODEX_QUOTA_WINDOWS.map((kind) =>
    readWindow(kind, snapshot[kind]),
  ).filter((window): window is CodexQuotaWindow => window !== null);
  return {
    plan: readCodexPlan(snapshot.planType),
    windows,
    isLimitReached,
    ...credits,
  };
}

/**
 * Reads the answer of the app server to `account/rateLimitResetCredit/consume`.
 * @param stdout - The JSON-RPC lines the app server printed.
 * @returns The outcome the server named.
 * @throws {AgentError} `cli_unexpected_output` when the server did not answer
 * the request or named no known outcome, `cli_not_logged_in` or
 * `cli_auth_failed` when it names the missing or rejected sign-in,
 * `cli_check_failed` for any other error.
 * @remarks
 * Only the outcome is read; the message of a failure is never passed on.
 */
export function readCodexResetCredit(stdout: string): CodexResetOutcome {
  const message = findResponse(stdout, CODEX_RESET_CREDIT_REQUEST_ID);
  if (message === undefined) throw new AgentError("cli_unexpected_output");
  if (message.error !== undefined)
    throw new AgentError(failureCode(readAgentObject(message.error)));
  const { outcome } = readAgentObject(message.result);
  if (!isCodexResetOutcome(outcome))
    throw new AgentError("cli_unexpected_output");
  return outcome;
}
