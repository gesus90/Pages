import {
  E2E_ACCOUNTS,
  E2E_AGENT,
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
// everything up to the sequence of the message named.
const MARK_READ_UNTIL = `
  UPDATE conversation_members
  SET read_sequence = (
      SELECT conversation_messages.sequence
      FROM conversation_messages
      WHERE conversation_messages.id = $message_id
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

/** A conversation of the fixtures with what each member has read. */
interface SeededConversation {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly memberIds: readonly string[];
  readonly messages: readonly SeedMessage[];
  readonly idBase: number;
  /** Per member, how many of the messages it has read; the rest is unread. */
  readonly readCounts: ReadonlyMap<string, number>;
}

const ANNA = E2E_ACCOUNTS.userA.id;
const BEN = E2E_ACCOUNTS.userB.id;
const ADMIN = E2E_ACCOUNTS.admin.id;

function directKey(memberIds: readonly string[]): string {
  return [...memberIds].sort().join(":");
}

/**
 * The three conversations. E2E Anna has not read the last message of the
 * direct chat with E2E Ben and of the group: two unread chats.
 */
function conversations(): readonly SeededConversation[] {
  return [
    {
      ...E2E_CONVERSATIONS.direct,
      memberIds: [ANNA, BEN],
      messages: [
        {
          senderId: BEN,
          text: "Hallo Anna, die Testdateien kommen gleich hier.",
          minutes: -50,
        },
        {
          senderId: ANNA,
          text: "Danke Ben, ich schaue sie mir an.",
          minutes: -45,
        },
        {
          senderId: BEN,
          text: "Hast du die Release-Notizen schon gesehen?",
          minutes: -40,
        },
      ],
      idBase: 201,
      readCounts: new Map([
        [ANNA, 2],
        [BEN, 3],
      ]),
    },
    {
      ...E2E_CONVERSATIONS.group,
      memberIds: [ADMIN, ANNA, BEN],
      messages: [
        {
          senderId: ADMIN,
          text: "Willkommen in der E2E Gruppe. Hier liegt auch ein Bild.",
          minutes: -30,
        },
        {
          senderId: BEN,
          text: "Das Bild ist angekommen.",
          minutes: -28,
        },
        {
          senderId: ANNA,
          text: "Bei mir auch.",
          minutes: -25,
        },
        {
          senderId: ADMIN,
          text: "Morgen ist die E2E Planungsrunde.",
          minutes: -20,
        },
      ],
      idBase: 211,
      readCounts: new Map([
        [ADMIN, 4],
        [ANNA, 3],
        [BEN, 4],
      ]),
    },
    {
      ...E2E_CONVERSATIONS.agent,
      memberIds: [ANNA, E2E_AGENT.id],
      messages: [
        {
          senderId: ANNA,
          text: "Hallo Agent, bist du da?",
          minutes: -15,
        },
        {
          senderId: E2E_AGENT.id,
          text: "Ja, ich antworte in diesem Testlauf über die Simulation.",
          minutes: -14,
        },
      ],
      idBase: 221,
      readCounts: new Map([
        [ANNA, 2],
        [E2E_AGENT.id, 2],
      ]),
    },
  ];
}

async function insertMessages(
  context: SeedContext,
  conversation: SeededConversation,
): Promise<readonly string[]> {
  const messageIds: string[] = [];
  for (const [index, message] of conversation.messages.entries()) {
    const id = fixedId(E2E_ID_GROUP.conversation, conversation.idBase + index);
    messageIds.push(id);
    await context.database.execute(INSERT_MESSAGE, {
      id,
      conversation_id: conversation.id,
      sender_id: message.senderId,
      client_message_id: id,
      text: message.text,
      created_at: context.clock.afterMinutes(message.minutes),
    });
  }
  return messageIds;
}

async function seedConversation(
  context: SeedContext,
  conversation: SeededConversation,
): Promise<readonly string[]> {
  const { database, clock } = context;
  const first = conversation.messages[0];
  const last = conversation.messages.at(-1);
  if (first === undefined || last === undefined)
    throw new Error("A seeded conversation needs messages.");
  await database.execute(INSERT_CONVERSATION, {
    id: conversation.id,
    kind: conversation.kind,
    name: conversation.name,
    direct_key:
      conversation.kind === "direct" ? directKey(conversation.memberIds) : null,
    created_by: first.senderId,
    created_at: clock.afterMinutes(first.minutes),
    last_activity_at: clock.afterMinutes(last.minutes),
  });
  for (const userId of conversation.memberIds)
    await database.execute(INSERT_MEMBER, {
      conversation_id: conversation.id,
      user_id: userId,
      joined_at: clock.afterMinutes(first.minutes),
    });
  const messageIds = await insertMessages(context, conversation);
  for (const [userId, count] of conversation.readCounts)
    await database.execute(MARK_READ_UNTIL, {
      conversation_id: conversation.id,
      user_id: userId,
      message_id: messageIds[count - 1] ?? null,
    });
  return messageIds;
}

async function seedGroupImage(
  context: SeedContext,
  messageId: string | null,
): Promise<void> {
  const file = await storeSeedFile(
    context.dataDirectory,
    "conversation-files",
    Buffer.from(E2E_PNG_BASE64, "base64"),
  );
  await context.database.execute(INSERT_ATTACHMENT, {
    id: E2E_CONVERSATIONS.groupImage.id,
    conversation_id: E2E_CONVERSATIONS.group.id,
    message_id: messageId,
    uploader_id: ADMIN,
    name: E2E_CONVERSATIONS.groupImage.name,
    mime_type: E2E_CONVERSATIONS.groupImage.mimeType,
    size_bytes: file.size,
    storage_name: file.storageName,
    created_at: context.clock.afterMinutes(-30),
    sha256: file.checksum,
  });
}

/**
 * Writes the saved conversations: the direct chat of E2E Anna and E2E Ben,
 * the group E2E Gruppe of the administrator and both, with a picture, and the
 * direct chat of E2E Anna with the simulated E2E Agent.
 * @param context - The database, the data directory and the fixed clock.
 * @returns What was written.
 * @remarks
 * A direct chat is named after the other member, so E2E Anna sees "E2E Ben"
 * and "E2E Agent", and E2E Ben sees "E2E Anna". E2E Anna has not read the
 * last message of the direct chat and of the group, which the app counts as
 * two unread chats; everybody else has read everything.
 */
export async function seedConversations(
  context: SeedContext,
): Promise<SeedCounts> {
  let messages = 0;
  for (const conversation of conversations()) {
    const messageIds = await seedConversation(context, conversation);
    if (conversation.id === E2E_CONVERSATIONS.group.id)
      await seedGroupImage(context, messageIds[0] ?? null);
    messages += messageIds.length;
  }
  return {
    conversations: conversations().length,
    conversationMessages: messages,
    conversationFiles: 1,
  };
}
