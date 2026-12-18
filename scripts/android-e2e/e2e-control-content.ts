import { randomBytes } from "node:crypto";

import { z } from "zod";

import { ChatSessionRepository } from "../../backend/database/repositories/chat/ChatSessionRepository";

import {
  accountOf,
  ControlActionError,
  databaseOf,
  readParams,
} from "./e2e-control-actions";
import { E2E_PLANS } from "./seed/e2e-fixtures";

import type { ControlActions, E2eControlHost } from "./e2e-control-actions";

const EVENT_ID_BYTES = 18;

const SELECT_MESSAGES_WITH_TEXT = `
  SELECT
      text,
      mentions
  FROM conversation_messages
  WHERE conversation_id = $conversation_id
      AND POSITION($text IN text) > 0
  ORDER BY sequence DESC;
`;

const SELECT_USERNAMES = `
  SELECT
      id,
      username
  FROM users;
`;

const EXPIRE_ATTACHMENT = `
  UPDATE conversation_attachments
  SET expires_at = COALESCE(expires_at, $now),
      expired_at = $now,
      thumbnail_storage_name = NULL,
      thumbnail_mime_type = NULL,
      thumbnail_size_bytes = NULL
  WHERE id = $id
  RETURNING id;
`;

const SELECT_OWN_RUN = `
  SELECT
      id,
      plan_id,
      status
  FROM agent_plan_runs
  WHERE user_id = $user_id
  ORDER BY
      started_at DESC,
      creation_order DESC
  LIMIT 1;
`;

const SELECT_PLAN_RUN = `
  SELECT
      id,
      plan_id,
      status
  FROM agent_plan_runs
  WHERE plan_id = $plan_id
  ORDER BY
      started_at DESC,
      creation_order DESC
  LIMIT 1;
`;

const NEXT_EVENT_SEQUENCE = `
  SELECT GREATEST(
      COALESCE(
          (
              SELECT last_seq
              FROM pica_mobile_notification_sequences
              WHERE run_id = $run_id
          ),
          0
      ),
      COALESCE(
          (
              SELECT MAX(seq)
              FROM pica_mobile_notification_events
              WHERE run_id = $run_id
          ),
          0
      )
  ) + 1;
`;

const STORE_EVENT_SEQUENCE = `
  INSERT INTO pica_mobile_notification_sequences (
      run_id,
      last_seq
  )
  VALUES (
      $run_id,
      $seq
  )
  ON CONFLICT (run_id) DO UPDATE
  SET last_seq = GREATEST(pica_mobile_notification_sequences.last_seq, $seq);
`;

const INSERT_EVENT = `
  INSERT INTO pica_mobile_notification_events (
      event_id,
      account_id,
      plan_id,
      run_id,
      seq,
      event_type,
      occurred_at
  )
  VALUES (
      $event_id,
      $account_id,
      $plan_id,
      $run_id,
      $seq,
      $event_type,
      $occurred_at
  );
`;

/** The event a stored run status stands for in a notification. */
const EVENT_TYPES: Readonly<Record<string, string>> = {
  succeeded: "run_succeeded",
  failed: "run_failed",
  cancelled: "run_cancelled",
};

/** A run a synthetic notification event points to. */
interface EventRun {
  readonly id: string;
  readonly planId: string;
  readonly status: string;
}

/** Whether a text holds `part` only inside fenced or inline code. */
function isOnlyInCode(text: string, part: string): boolean {
  const withoutCode = text
    .replaceAll(/```[\s\S]*?```/gu, "")
    .replaceAll(/`[^`\n]*`/gu, "");
  return !withoutCode.includes(part);
}

function mentionIds(stored: unknown): readonly string[] {
  const parsed: unknown =
    typeof stored === "string" ? JSON.parse(stored) : stored;
  return Array.isArray(parsed)
    ? parsed.filter((entry): entry is string => typeof entry === "string")
    : [];
}

async function webSession(
  host: E2eControlHost,
  params: unknown,
): Promise<unknown> {
  const { account, sessionId } = readParams(
    z.object({ account: z.string(), sessionId: z.string().nullish() }),
    params,
  );
  const sessions = new ChatSessionRepository(databaseOf(host));
  const userId = accountOf(account).id;
  // The web chat opens the session used last, as `ChatSessionService.open` does.
  const session =
    sessionId === undefined || sessionId === null
      ? ((await sessions.list(userId, 1))[0] ?? null)
      : await sessions.find(userId, sessionId);
  if (session === null) return null;
  const messages = await sessions.messages(session.id);
  return {
    id: session.id,
    messages: messages.map((message) => ({
      role: message.role,
      text: message.content,
    })),
  };
}

async function mentionRecipients(
  host: E2eControlHost,
  params: unknown,
): Promise<unknown> {
  const { conversationId, textContains, inCode } = readParams(
    z.object({
      conversationId: z.string().min(1),
      textContains: z.string().min(1),
      inCode: z.boolean(),
    }),
    params,
  );
  const database = databaseOf(host);
  const rows = await database.query(SELECT_MESSAGES_WITH_TEXT, {
    conversation_id: conversationId,
    text: textContains,
  });
  const message = rows.find(
    ([text]) =>
      typeof text === "string" && isOnlyInCode(text, textContains) === inCode,
  );
  if (message === undefined) throw new ControlActionError("message_not_found");
  const usernames = new Map(
    (await database.query(SELECT_USERNAMES)).map(([id, username]) => [
      String(id),
      String(username),
    ]),
  );
  return {
    recipients: mentionIds(message[1]).map((id) => usernames.get(id) ?? id),
  };
}

async function expireAttachment(
  host: E2eControlHost,
  params: unknown,
): Promise<unknown> {
  const { attachmentId } = readParams(
    z.object({ attachmentId: z.string().min(1) }),
    params,
  );
  const expired = await databaseOf(host).query(EXPIRE_ATTACHMENT, {
    id: attachmentId,
    now: new Date().toISOString(),
  });
  if (expired.length === 0)
    throw new ControlActionError("attachment_not_found");
  return {};
}

function eventRun(row: readonly unknown[] | undefined): EventRun | null {
  if (row === undefined) return null;
  const [id, planId, status] = row;
  return { id: String(id), planId: String(planId), status: String(status) };
}

/**
 * The run a synthetic event of an account names: its own latest run, or the
 * run of the plan only the administrator sees.
 */
async function runForEvent(
  host: E2eControlHost,
  request: { readonly userId: string; readonly isPermitted: boolean },
): Promise<EventRun> {
  const database = databaseOf(host);
  const [row] = request.isPermitted
    ? await database.query(SELECT_OWN_RUN, { user_id: request.userId })
    : await database.query(SELECT_PLAN_RUN, { plan_id: E2E_PLANS.holder.id });
  const run = eventRun(row);
  if (run === null) throw new ControlActionError("run_not_found");
  return run;
}

async function syntheticEvent(
  host: E2eControlHost,
  params: unknown,
): Promise<unknown> {
  const { account, permitted } = readParams(
    z.object({
      account: z.string(),
      resource: z.literal("plan"),
      permitted: z.boolean(),
    }),
    params,
  );
  const owner = accountOf(account);
  if (!permitted && account === "admin")
    throw new ControlActionError("no_forbidden_plan");
  const run = await runForEvent(host, {
    userId: owner.id,
    isPermitted: permitted,
  });
  const database = databaseOf(host);
  const [sequence] = await database.query(NEXT_EVENT_SEQUENCE, {
    run_id: run.id,
  });
  const seq = Number(sequence?.[0] ?? 1);
  const eventId = randomBytes(EVENT_ID_BYTES).toString("base64url");
  await database.execute(STORE_EVENT_SEQUENCE, { run_id: run.id, seq });
  await database.execute(INSERT_EVENT, {
    event_id: eventId,
    account_id: owner.id,
    plan_id: run.planId,
    run_id: run.id,
    seq,
    event_type: EVENT_TYPES[run.status] ?? "step_started",
    occurred_at: new Date().toISOString(),
  });
  const planName =
    Object.values(E2E_PLANS).find((plan) => plan.id === run.planId)?.name ??
    null;
  return { eventId, planName };
}

/**
 * The control actions on chats, media and notifications.
 * @remarks
 * `chat.webSession` reads what the web chat of Pages loads with the
 * repository of the chat; `chat.mentionRecipients` reads whom Pages stored
 * as mentioned in the newest message with the text, inside or outside code;
 * `notification.syntheticEvent` stores an event the way the notification
 * outbox does, for an own run or for a run of a plan the account may not see.
 */
export const CONTENT_CONTROL_ACTIONS: ControlActions = {
  "chat.webSession": webSession,
  "chat.mentionRecipients": mentionRecipients,
  "media.expireAttachment": expireAttachment,
  "notification.syntheticEvent": syntheticEvent,
};
