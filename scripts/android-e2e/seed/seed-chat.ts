import { E2E_ACCOUNTS, E2E_CHAT, E2E_ID_GROUP, fixedId } from "./e2e-fixtures";
import { storeSeedFile } from "./seed-support";

import type { SeedContext, SeedCounts } from "./seed-support";

const ENABLE_PICA = `
  UPDATE pica_settings
  SET
      is_enabled = TRUE,
      legacy_checked = TRUE
  WHERE id = 1;
`;

const INSERT_SESSION = `
  INSERT INTO chat_sessions (
      id,
      user_id,
      created_at,
      last_message_at
  )
  VALUES (
      $id,
      $user_id,
      $created_at,
      $last_message_at
  );
`;

const INSERT_MESSAGE = `
  INSERT INTO chat_messages (
      id,
      session_id,
      position,
      role,
      content,
      created_at,
      client_message_id
  )
  VALUES (
      $id,
      $session_id,
      $position,
      $role,
      $content,
      $created_at,
      $client_message_id
  );
`;

const INSERT_ATTACHMENT = `
  INSERT INTO chat_attachments (
      id,
      session_id,
      message_id,
      file_name,
      content_type,
      size,
      storage_name,
      created_at,
      origin
  )
  VALUES (
      $id,
      $session_id,
      $message_id,
      $file_name,
      $content_type,
      $size,
      $storage_name,
      $created_at,
      'user'
  );
`;

const INSERT_JOB = `
  INSERT INTO chat_jobs (
      id,
      session_id,
      user_id,
      message_id,
      state,
      created_at,
      ended_at
  )
  VALUES (
      $id,
      $session_id,
      $user_id,
      $message_id,
      'completed',
      $created_at,
      $ended_at
  );
`;

/** A file the person sent with the question. */
interface ChatFile {
  readonly id: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly bytes: Buffer;
}

interface ChatExchange {
  readonly sessionId: string;
  readonly userId: string;
  readonly userMessage: { readonly id: string; readonly text: string };
  readonly answer: { readonly id: string; readonly text: string };
  readonly jobId: string;
  readonly file: ChatFile | null;
  readonly startMinutes: number;
}

function exchanges(): readonly ChatExchange[] {
  return [
    {
      sessionId: E2E_CHAT.adminSession,
      userId: E2E_ACCOUNTS.admin.id,
      userMessage: {
        id: fixedId(E2E_ID_GROUP.conversation, 101),
        text: "Hallo Pica, hier sind meine Notizen für heute.",
      },
      answer: {
        id: fixedId(E2E_ID_GROUP.conversation, 102),
        text: "Danke, die Notizen sind angekommen. Morgen steht die E2E Planungsrunde an.",
      },
      jobId: fixedId(E2E_ID_GROUP.conversation, 121),
      file: {
        id: E2E_CHAT.textAttachment.id,
        fileName: E2E_CHAT.textAttachment.fileName,
        contentType: E2E_CHAT.textAttachment.contentType,
        bytes: Buffer.from(E2E_CHAT.textAttachment.text, "utf8"),
      },
      startMinutes: -90,
    },
    {
      sessionId: E2E_CHAT.userSession,
      userId: E2E_ACCOUNTS.userA.id,
      userMessage: {
        id: fixedId(E2E_ID_GROUP.conversation, 111),
        text: "Pica, was steht heute für mich an?",
      },
      answer: {
        id: fixedId(E2E_ID_GROUP.conversation, 112),
        text: "Du hast zwei offene Aufgaben und ein Ticket in der Prüfung.",
      },
      jobId: fixedId(E2E_ID_GROUP.conversation, 122),
      file: null,
      startMinutes: -60,
    },
  ];
}

async function seedFile(
  context: SeedContext,
  exchange: ChatExchange,
  file: ChatFile,
): Promise<void> {
  const stored = await storeSeedFile(
    context.dataDirectory,
    "chat-attachments",
    file.bytes,
  );
  await context.database.execute(INSERT_ATTACHMENT, {
    id: file.id,
    session_id: exchange.sessionId,
    message_id: exchange.userMessage.id,
    file_name: file.fileName,
    content_type: file.contentType,
    size: stored.size,
    storage_name: stored.storageName,
    created_at: context.clock.storedAfterMinutes(exchange.startMinutes),
  });
}

async function seedExchange(
  context: SeedContext,
  exchange: ChatExchange,
): Promise<void> {
  const { database, clock } = context;
  // Pages writes these times itself and sorts sessions by them as text, so
  // they use its form; a seeded session never outranks a newer one.
  const askedAt = clock.storedAfterMinutes(exchange.startMinutes);
  const answeredAt = clock.storedAfterMinutes(exchange.startMinutes + 1);
  await database.execute(INSERT_SESSION, {
    id: exchange.sessionId,
    user_id: exchange.userId,
    created_at: askedAt,
    last_message_at: answeredAt,
  });
  const messages = [
    { ...exchange.userMessage, role: "user", at: askedAt, position: 1 },
    { ...exchange.answer, role: "assistant", at: answeredAt, position: 2 },
  ];
  for (const message of messages)
    await database.execute(INSERT_MESSAGE, {
      id: message.id,
      session_id: exchange.sessionId,
      position: message.position,
      role: message.role,
      content: message.text,
      created_at: message.at,
      client_message_id: message.role === "user" ? message.id : null,
    });
  if (exchange.file !== null) await seedFile(context, exchange, exchange.file);
  await database.execute(INSERT_JOB, {
    id: exchange.jobId,
    session_id: exchange.sessionId,
    user_id: exchange.userId,
    message_id: exchange.userMessage.id,
    created_at: askedAt,
    ended_at: answeredAt,
  });
}

/**
 * Writes the Pica chats: a finished exchange with a text file for the
 * administrator and one for E2E Anna.
 * @param context - The database, the data directory and the fixed clock.
 * @returns What was written.
 * @remarks
 * Pica is switched on, so the chat opens and its history is served. Pica
 * answers over a provider session, which a simulated instance does not have:
 * Pages refuses a new message to Pica with `server_unavailable`. The session
 * identifiers have the five-word form Pages gives a session, because the app
 * names a session by it. The file lies in `chat-attachments` and is served
 * through the attachment routes.
 */
export async function seedChat(context: SeedContext): Promise<SeedCounts> {
  await context.database.execute(ENABLE_PICA, {});
  const all = exchanges();
  for (const exchange of all) await seedExchange(context, exchange);
  return {
    chatSessions: all.length,
    chatMessages: all.length * 2,
    chatFiles: all.filter((exchange) => exchange.file !== null).length,
  };
}
