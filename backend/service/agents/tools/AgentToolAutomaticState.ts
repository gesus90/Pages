import { isCalendarDate } from "@/backend/service/calendar/CalendarTime";
import { isAgentToolId, isAgentToolUpdateTime } from "@/definition/AgentTools";

import type {
  AgentToolId,
  AgentToolUpdateTargetVersion,
} from "@/definition/AgentTools";

/** The tools one automatic update changes together. */
export interface AgentToolAutomaticPair {
  /** The CLI of the pair, or a tool that changes alone. */
  readonly id: AgentToolId;
  /** The tools of the pair the update moves to a newer release; the page counts them. */
  readonly tools: readonly AgentToolId[];
}

/** An update that waits for the runs that used its pair when it was due. */
export interface AgentToolWaitingUpdate extends AgentToolAutomaticPair {
  readonly targetVersions: readonly AgentToolUpdateTargetVersion[];
  /** The remembered runs that have not ended yet; later runs are never added. */
  readonly runIds: readonly string[];
  readonly since: string;
}

/** What an automatic run did with one pair. */
export interface AgentToolAutomaticResult extends AgentToolAutomaticPair {
  readonly outcome: "updated" | "waiting" | "skipped" | "failed";
  /** The fixed diagnostic code of a skipped or failed update. */
  readonly diagnostic: string | null;
}

/** The last automatic run; the results of its waiting updates are added when they end. */
export interface AgentToolAutomaticRun {
  /** Marks the run as automatic, although it acts with the rights of an administrator's account. */
  readonly trigger: "automatic";
  readonly startedAt: string;
  readonly finishedAt: string | null;
  /** Why the run changed nothing. */
  readonly skipped: "administrator_required" | null;
  /** The pair that changes now, kept before its update starts so a crash never starts it again. */
  readonly current: AgentToolAutomaticPair | null;
  readonly results: readonly AgentToolAutomaticResult[];
}

/** The setting of the automatic updates with everything that has to survive a restart. */
export interface AgentToolAutomaticState {
  readonly version: 1;
  readonly enabled: boolean;
  /** The daily time `HH:MM` in the time zone of the server. */
  readonly time: string;
  /** The administrator who saved the setting last; every run uses the rights this account has then. */
  readonly configuredByUserId: string | null;
  readonly configuredAt: string | null;
  /** The local date of the last begun daily slot; `null` before the first slot of the current time. */
  readonly lastScheduledSlot: string | null;
  readonly waiting: readonly AgentToolWaitingUpdate[];
  readonly lastRun: AgentToolAutomaticRun | null;
}

/** The state of an instance whose administrators never switched automatic updates on. */
export const DEFAULT_AGENT_TOOL_AUTOMATIC_STATE: AgentToolAutomaticState = {
  version: 1,
  enabled: false,
  time: "02:00",
  configuredByUserId: null,
  configuredAt: null,
  lastScheduledSlot: null,
  waiting: [],
  lastRun: null,
};

const OUTCOMES: readonly AgentToolAutomaticResult["outcome"][] = [
  "updated",
  "waiting",
  "skipped",
  "failed",
];

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

function isTimestamp(input: unknown): input is string {
  return typeof input === "string" && Number.isFinite(Date.parse(input));
}

function isText(input: unknown): input is string {
  return typeof input === "string" && input !== "";
}

function isNullOr<T>(
  input: unknown,
  accepts: (value: unknown) => value is T,
): input is T | null {
  return input === null || accepts(input);
}

function isDate(input: unknown): input is string {
  return typeof input === "string" && isCalendarDate(input);
}

// Entries that do not hold are left out, so one damaged entry never discards the setting.
function parseList<T>(
  input: unknown,
  parse: (entry: unknown) => T | null,
): readonly T[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap((entry: unknown) => {
    const parsed = parse(entry);
    return parsed === null ? [] : [parsed];
  });
}

function parsePair(input: unknown): AgentToolAutomaticPair | null {
  if (!isRecord(input) || !isAgentToolId(input.id)) return null;
  const tools = parseList(input.tools, (id) => (isAgentToolId(id) ? id : null));
  return tools.length === 0 ? null : { id: input.id, tools };
}

function parseTargetVersion(
  input: unknown,
): AgentToolUpdateTargetVersion | null {
  if (!isRecord(input) || !isAgentToolId(input.id)) return null;
  return isNullOr(input.version, isText)
    ? { id: input.id, version: input.version }
    : null;
}

function parseWaiting(input: unknown): AgentToolWaitingUpdate | null {
  const pair = parsePair(input);
  if (pair === null || !isRecord(input) || !isTimestamp(input.since))
    return null;
  return {
    ...pair,
    targetVersions: parseList(input.targetVersions, parseTargetVersion),
    runIds: parseList(input.runIds, (id) => (isText(id) ? id : null)),
    since: input.since,
  };
}

function parseResult(input: unknown): AgentToolAutomaticResult | null {
  const pair = parsePair(input);
  if (pair === null || !isRecord(input)) return null;
  const outcome = OUTCOMES.find((entry) => entry === input.outcome);
  if (outcome === undefined || !isNullOr(input.diagnostic, isText)) return null;
  return { ...pair, outcome, diagnostic: input.diagnostic };
}

function parseRun(input: unknown): AgentToolAutomaticRun | null {
  if (
    !isRecord(input) ||
    !isTimestamp(input.startedAt) ||
    !isNullOr(input.finishedAt, isTimestamp)
  )
    return null;
  return {
    trigger: "automatic",
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    skipped:
      input.skipped === "administrator_required"
        ? "administrator_required"
        : null,
    current: parsePair(input.current),
    results: parseList(input.results, parseResult),
  };
}

/**
 * Reads the kept automatic update state.
 * @param input - The parsed content of its file.
 * @returns The state, or `null` when the setting itself does not hold, which switches the updates off.
 */
export function parseAgentToolAutomaticState(
  input: unknown,
): AgentToolAutomaticState | null {
  if (
    !isRecord(input) ||
    input.version !== 1 ||
    typeof input.enabled !== "boolean" ||
    !isAgentToolUpdateTime(input.time) ||
    !isNullOr(input.configuredByUserId, isText) ||
    !isNullOr(input.configuredAt, isTimestamp) ||
    !isNullOr(input.lastScheduledSlot, isDate)
  )
    return null;
  const lastRun = parseRun(input.lastRun);
  return {
    version: 1,
    enabled: input.enabled,
    time: input.time,
    configuredByUserId: input.configuredByUserId,
    configuredAt: input.configuredAt,
    lastScheduledSlot: input.lastScheduledSlot,
    // Without its run no result could be kept; the next daily run finds the updates again.
    waiting: lastRun === null ? [] : parseList(input.waiting, parseWaiting),
    lastRun,
  };
}
