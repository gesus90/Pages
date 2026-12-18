import {
  E2E_ACCOUNTS,
  E2E_CHAT,
  E2E_ID_GROUP,
  E2E_PNG_BASE64,
  fixedId,
} from "./e2e-fixtures";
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

interface ChatExchange {
  readonly sessionId: string;
  readonly userId: string;
  readonly userMessage: { readonly id: string; readonly text: string };
  readonly answer: { readonly id: string; readonly text: string };
  readonly attachmentId: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly bytes: Buffer;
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
        text: "Danke, die Notizen sind angekommen. Heute steht die E2E Sprint-Planung an.",
      },
      attachmentId: E2E_CHAT.textAttachment.id,
      fileName: E2E_CHAT.textAttachment.fileName,
      contentType: E2E_CHAT.textAttachment.contentType,
      bytes: Buffer.from(E2E_CHAT.textAttachment.text, "utf8"),
      startMinutes: -90,
    },
    {
      sessionId: E2E_CHAT.userSession,
      userId: E2E_ACCOUNTS.user.id,
      userMessage: {
        id: fixedId(E2E_ID_GROUP.conversation, 111),
        text: "Pica, schau dir bitte dieses Bild an.",
      },
      answer: {
        id: fixedId(E2E_ID_GROUP.conversation, 112),
        text: "Das Bild ist ein einzelner Pixel und dient als Testdatei.",
      },
      attachmentId: E2E_CHAT.imageAttachment.id,
      fileName: E2E_CHAT.imageAttachment.fileName,
      contentType: E2E_CHAT.imageAttachment.contentType,
      bytes: Buffer.from(E2E_PNG_BASE64, "base64"),
      startMinutes: -60,
    },
  ];
}

async function seedExchange(
  context: SeedContext,
  exchange: ChatExchange,
): Promise<void> {
  const { database, clock } = context;
  const askedAt = clock.afterMinutes(exchange.startMinutes);
  const answeredAt = clock.afterMinutes(exchange.startMinutes + 1);
  const file = await storeSeedFile(
    context.dataDirectory,
    "chat-attachments",
    exchange.bytes,
  );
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
  await database.execute(INSERT_ATTACHMENT, {
    id: exchange.attachmentId,
    session_id: exchange.sessionId,
    message_id: exchange.userMessage.id,
    file_name: exchange.fileName,
    content_type: exchange.contentType,
    size: file.size,
    storage_name: file.storageName,
    created_at: askedAt,
  });
  await database.execute(INSERT_JOB, {
    id: fixedId(
      E2E_ID_GROUP.conversation,
      exchange.startMinutes < -70 ? 121 : 122,
    ),
    session_id: exchange.sessionId,
    user_id: exchange.userId,
    message_id: exchange.userMessage.id,
    created_at: askedAt,
    ended_at: answeredAt,
  });
}

/**
 * Writes the Pica chats: one finished exchange with a text file for the
 * administrator and one with a picture for the user.
 * @param context - The database, the data directory and the fixed clock.
 * @returns What was written.
 * @remarks
 * Pica is switched on, so the chat opens. Pica answers over a real provider
 * session, which a simulated instance does not have: the stored answers are
 * the history the app shows, and a new message is refused by Pages with the
 * code for a missing provider. The files lie in `chat-attachments` and are
 * served through the attachment routes.
 */
export async function seedChat(context: SeedContext): Promise<SeedCounts> {
  await context.database.execute(ENABLE_PICA, {});
  const all = exchanges();
  for (const exchange of all) await seedExchange(context, exchange);
  return {
    chatSessions: all.length,
    chatMessages: all.length * 2,
    chatFiles: all.length,
  };
}
