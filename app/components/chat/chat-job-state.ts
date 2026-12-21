import type {
  ChatJob,
  ChatJobCompactionEvent,
  ChatJobEndEvent,
  ChatJobEvent,
  ChatJobPhase,
  ChatJobToolEvent,
  ChatJobTurnEvent,
  ChatJobUpdate,
  ChatJobUsage,
  ChatSteerStatus,
} from "@/definition/ChatJob";

/** What the panel shows of a Pica job while it runs and after it ended. */
export interface ChatLiveJob {
  readonly job: ChatJob;
  /** The sequence of the last journal entry applied. */
  readonly cursor: number;
  readonly hasMore: boolean;
  /** At least one request for the journal has settled. */
  readonly hasRead: boolean;
  /** Failure of the latest status request, cleared by the next successful read. */
  readonly readError: string | null;
  readonly phase: ChatJobPhase | null;
  /** Answer text of the turn shown last, until its answer is stored. */
  readonly text: string;
  /** The turn the shown text belongs to. */
  readonly textTurn: number;
  /** Calls of Pages tools in the current turn, newest status per call. */
  readonly tools: readonly ChatJobToolEvent[];
  readonly steers: Readonly<Record<string, ChatSteerStatus>>;
  readonly usage: ChatJobUsage;
  /** The latest context compaction of the agent session, apart from tools, steers and stop. */
  readonly compaction: ChatJobCompactionEvent | null;
  readonly isResumed: boolean | null;
  /** Null until the adapter's handshake was journaled. */
  readonly canSteer?: boolean | null;
  readonly ended: ChatJobEndEvent | null;
  /** When the running follow-up turn began; the first turn counts from the job's creation. */
  readonly turnStartedAt?: string;
  /** The user message of the current turn, independent of its start time. */
  readonly turnMessageId?: string;
  /** The most recent stored answer reported by the journal. */
  readonly lastAnswerMessageId?: string;
  /** Answers through this message belong to earlier turns. */
  readonly turnAfterMessageId?: string;
}

/** The result of applying one read of the journal. */
export interface AppliedChatJobUpdate {
  readonly live: ChatLiveJob;
  /** The read did not continue the cursor. Retry from the last applied entry. */
  readonly isStale: boolean;
  /** A message was stored or the job ended; read the conversation again. */
  readonly needsReload: boolean;
}

/** The state of a job before any of its journal was read. */
export function startChatLiveJob(job: ChatJob): ChatLiveJob {
  return {
    job,
    cursor: 0,
    hasMore: true,
    hasRead: false,
    readError: null,
    phase: null,
    text: "",
    textTurn: 0,
    tools: [],
    steers: {},
    usage: job.usage,
    compaction: null,
    isResumed: null,
    canSteer: null,
    ended: null,
  };
}

/** Applies a terminal conversation snapshot even if its journal cannot be read. */
export function mergeFinishedChatJob(
  live: ChatLiveJob | null,
  latest: ChatJob | null,
): ChatLiveJob | null {
  if (live === null || latest === null || live.job.id !== latest.id)
    return live;
  return live.job.state === "running" && latest.state !== "running"
    ? { ...live, job: latest, hasMore: live.ended === null }
    : live;
}

function beginTurn(live: ChatLiveJob, event: ChatJobTurnEvent): ChatLiveJob {
  return {
    ...live,
    tools: [],
    turnMessageId: event.messageId,
    turnAfterMessageId: live.lastAnswerMessageId,
    ...(event.startedAt === undefined
      ? {}
      : { turnStartedAt: event.startedAt }),
  };
}

function applyText(
  live: ChatLiveJob,
  event: Extract<ChatJobEvent, { kind: "text" }>,
): ChatLiveJob {
  if (event.turn < live.textTurn) return live;
  // Text of a later turn replaces what is shown; it may arrive before that turn's entry.
  return {
    ...live,
    text:
      event.isReset || event.turn !== live.textTurn
        ? event.delta
        : live.text + event.delta,
    textTurn: Math.max(live.textTurn, event.turn),
  };
}

function applyAnswer(
  live: ChatLiveJob,
  event: Extract<ChatJobEvent, { kind: "answer" }>,
): ChatLiveJob {
  // A stored answer clears only its own turn; a following turn may already show text.
  return {
    ...live,
    lastAnswerMessageId: event.messageId,
    ...(event.turn < live.textTurn ? {} : { text: "", tools: [] }),
  };
}

function applyEvent(live: ChatLiveJob, event: ChatJobEvent): ChatLiveJob {
  switch (event.kind) {
    case "phase":
      return { ...live, phase: event.phase };
    case "turn":
      return beginTurn(live, event);
    case "text":
      return applyText(live, event);
    case "tool":
      return {
        ...live,
        tools: [
          ...live.tools.filter(({ callId }) => callId !== event.callId),
          event,
        ],
      };
    case "steer":
      return {
        ...live,
        steers: { ...live.steers, [event.messageId]: event.status },
      };
    case "answer":
      return applyAnswer(live, event);
    case "usage":
      return { ...live, usage: event.usage };
    case "compaction":
      return { ...live, compaction: event };
    case "session":
      return { ...live, isResumed: event.isResumed };
    case "capabilities":
      return { ...live, canSteer: event.canSteer };
    case "end":
      return { ...live, ended: event };
  }
}

function invalidPage(
  live: ChatLiveJob,
  needsReload = false,
): AppliedChatJobUpdate {
  return {
    live: { ...live, hasMore: false, readError: "invalidResponse" },
    isStale: true,
    needsReload,
  };
}

/**
 * Applies a read of the journal after the cursor of the job.
 * @param live - What the panel showed so far.
 * @param update - The job and the entries after the cursor.
 * @returns The new state; a read that does not continue the cursor is stale.
 */
export function applyChatJobUpdate(
  live: ChatLiveJob,
  update: ChatJobUpdate,
): AppliedChatJobUpdate {
  const isOtherJob =
    update.job.id !== live.job.id ||
    update.job.sessionId !== live.job.sessionId;
  if (isOtherJob || update.cursor < live.cursor)
    return invalidPage(live, isOtherJob);
  let cursor = live.cursor;
  let next: ChatLiveJob = {
    ...live,
    job: update.job,
    hasMore: update.hasMore,
    hasRead: true,
    readError: null,
  };
  let needsReload = !update.hasMore && update.job.state !== "running";
  for (const { sequence, event } of update.events) {
    if (sequence <= cursor) continue;
    if (sequence !== cursor + 1 || next.ended !== null)
      return invalidPage(live);
    cursor = sequence;
    next = applyEvent(next, event);
    if (event.kind === "answer" || event.kind === "end") needsReload = true;
  }
  if (cursor !== update.cursor) return invalidPage(live);
  if (update.hasMore && (cursor === live.cursor || next.ended !== null))
    return invalidPage(live);
  return { live: { ...next, cursor }, isStale: false, needsReload };
}

/** Whether the job still runs, as far as the panel knows. */
export function isChatJobRunning(live: ChatLiveJob | null): boolean {
  return live !== null && live.ended === null && live.job.state === "running";
}
