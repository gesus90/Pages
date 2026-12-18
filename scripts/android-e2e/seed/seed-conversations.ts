import {
  E2E_ACCOUNTS,
  E2E_CONVERSATIONS,
  E2E_ID_GROUP,
  E2E_PNG_BASE64,
  fixedId,
} from "./e2e-fixtures";
import { storeSeedFile } from "./seed-support";

import type { SeedContext, SeedCounts } from "./seed-support";

const INSERT_CONVERSATION = `
  INSERT INTO conversations (
      id,
      kind,
      name,
      direct_key,
      created_by,
      created_at,
      last_activity_at
  )
  VALUES (
      $id,
      $kind,
      $name,
      $direct_key,
      $created_by,
      $created_at,
      $last_activity_at
  );
`;

const INSERT_MEMBER = `
  INSERT INTO conversation_members (
      conversation_id,
      user_id,
      joined_at
  )
  VALUES (
      $conversation_id,
      $user_id,
      $joined_at
  );
`;

// The sequence of a message is a database-wide counter; a member has read
// everything up to the highest sequence of the conversation.
const MARK_READ = `
  UPDATE conversation_members
  SET read_sequence = COALESCE(
      (
          SELECT MAX(conversation_messages.sequence)
          FROM conversation_messages
          WHERE conversation_messages.conversation_id = $conversation_id
      ),
      0
  )
  WHERE conversation_id = $conversation_id
      AND user_id = $user_id;
`;

const INSERT_MESSAGE = `
  INSERT INTO conversation_messages (
      id,
      conversation_id,
      sender_id,
      client_message_id,
      text,
      created_at
  )
  VALUES (
      $id,
      $conversation_id,
      $sender_id,
      $client_message_id,
      $text,
      $created_at
  );
`;

const INSERT_ATTACHMENT = `
  INSERT INTO conversation_attachments (
      id,
      conversation_id,
      message_id,
      uploader_id,
      name,
      mime_type,
      size_bytes,
      storage_name,
      position,
      created_at,
      sha256,
      media_width,
      media_height
  )
  VALUES (
      $id,
      $conversation_id,
      $message_id,
      $uploader_id,
      $name,
      $mime_type,
      $size_bytes,
      $storage_name,
      0,
      $created_at,
      $sha256,
      1,
      1
  );
`;

interface SeedMessage {
  readonly senderId: string;
  readonly text: string;
  readonly minutes: number;
}

const DIRECT_MESSAGES: readonly SeedMessage[] = [
  {
    senderId: E2E_ACCOUNTS.admin.id,
    text: "Hallo Uwe, das Dashboard zeigt jetzt deine Tickets.",
    minutes: -50,
  },
  {
    senderId: E2E_ACCOUNTS.user.id,
    text: "Danke Erika, ich prüfe die Login-Maske heute noch.",
    minutes: -45,
  },
];

const GROUP_MESSAGES: readonly SeedMessage[] = [
  {
    senderId: E2E_ACCOUNTS.admin.id,
    text: "Willkommen im E2E Plattform-Chat. Hier liegt auch ein Bild.",
    minutes: -30,
  },
  {
    senderId: E2E_ACCOUNTS.user.id,
    text: "Das Bild ist angekommen.",
    minutes: -25,
  },
];

async function seedConversation(
  context: SeedContext,
  conversation: {
    readonly id: string;
    readonly kind: string;
    readonly name: string;
    readonly directKey: string | null;
    readonly memberIds: readonly string[];
    readonly messages: readonly SeedMessage[];
    readonly idBase: number;
  },
): Promise<readonly string[]> {
  const { database, clock } = context;
  const first = conversation.messages[0];
  const last = conversation.messages[conversation.messages.length - 1];
  if (first === undefined || last === undefined)
    throw new Error("A seeded conversation needs messages.");
  await database.execute(INSERT_CONVERSATION, {
    id: conversation.id,
    kind: conversation.kind,
    name: conversation.name,
    direct_key: conversation.directKey,
    created_by: E2E_ACCOUNTS.admin.id,
    created_at: clock.afterMinutes(first.minutes),
    last_activity_at: clock.afterMinutes(last.minutes),
  });
  for (const userId of conversation.memberIds)
    await database.execute(INSERT_MEMBER, {
      conversation_id: conversation.id,
      user_id: userId,
      joined_at: clock.afterMinutes(first.minutes),
    });
  const messageIds: string[] = [];
  for (const [index, message] of conversation.messages.entries()) {
    const id = fixedId(E2E_ID_GROUP.conversation, conversation.idBase + index);
    messageIds.push(id);
    await database.execute(INSERT_MESSAGE, {
      id,
      conversation_id: conversation.id,
      sender_id: message.senderId,
      client_message_id: id,
      text: message.text,
      created_at: clock.afterMinutes(message.minutes),
    });
  }
  await database.execute(MARK_READ, {
    conversation_id: conversation.id,
    user_id: E2E_ACCOUNTS.admin.id,
  });
  return messageIds;
}

/**
 * Writes the saved conversations: a direct one between the administrator and
 * the user, and a group of both with a picture.
 * @param context - The database, the data directory and the fixed clock.
 * @returns What was written.
 * @remarks
 * The reader belongs to neither, so the conversation list differs by account.
 * The administrator has read everything; the user has not read the first
 * message of the administrator in either conversation, which the unread
 * badge of the app shows.
 */
export async function seedConversations(
  context: SeedContext,
): Promise<SeedCounts> {
  const pair = [E2E_ACCOUNTS.admin.id, E2E_ACCOUNTS.user.id];
  await seedConversation(context, {
    id: E2E_CONVERSATIONS.direct.id,
    kind: E2E_CONVERSATIONS.direct.kind,
    name: E2E_CONVERSATIONS.direct.name,
    directKey: [...pair].sort().join(":"),
    memberIds: pair,
    messages: DIRECT_MESSAGES,
    idBase: 201,
  });
  const groupMessages = await seedConversation(context, {
    id: E2E_CONVERSATIONS.group.id,
    kind: E2E_CONVERSATIONS.group.kind,
    name: E2E_CONVERSATIONS.group.name,
    directKey: null,
    memberIds: pair,
    messages: GROUP_MESSAGES,
    idBase: 211,
  });
  const image = Buffer.from(E2E_PNG_BASE64, "base64");
  const file = await storeSeedFile(
    context.dataDirectory,
    "conversation-files",
    image,
  );
  await context.database.execute(INSERT_ATTACHMENT, {
    id: E2E_CONVERSATIONS.groupImage.id,
    conversation_id: E2E_CONVERSATIONS.group.id,
    message_id: groupMessages[0] ?? null,
    uploader_id: E2E_ACCOUNTS.admin.id,
    name: E2E_CONVERSATIONS.groupImage.name,
    mime_type: E2E_CONVERSATIONS.groupImage.mimeType,
    size_bytes: file.size,
    storage_name: file.storageName,
    created_at: context.clock.afterMinutes(GROUP_MESSAGES[0]?.minutes ?? 0),
    sha256: file.checksum,
  });
  return {
    conversations: 2,
    conversationMessages: DIRECT_MESSAGES.length + GROUP_MESSAGES.length,
    conversationFiles: 1,
  };
}
