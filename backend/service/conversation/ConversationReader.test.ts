import { createReadStream } from "node:fs";

import { expect, it, vi } from "vitest";

import { ConversationDecisionRepository } from "@/backend/database/repositories/conversation/ConversationDecisionRepository";
import { ConversationDeliveryRepository } from "@/backend/database/repositories/conversation/ConversationDeliveryRepository";
import { ConversationMessageRepository } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import { ConversationRepository } from "@/backend/database/repositories/conversation/ConversationRepository";
import { ConversationError } from "@/backend/error/ConversationError";

import { ConversationAccounts } from "./ConversationDirectory";
import {
  ConversationReader,
  readConversationIdentifier,
  toConversationMessage,
} from "./ConversationReader";

import type { StoredConversationDecision } from "@/backend/database/repositories/conversation/ConversationDecisionRepository";
import type {
  StoredConversationMessage,
  StoredConversationVoice,
} from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type { ConversationRecord } from "@/backend/database/repositories/conversation/ConversationRepository";
import type { ConversationKind } from "@/definition/Conversation";
import type { StoredAgentAnswer } from "@/definition/ConversationLiveAnswer";
import type { User } from "@/definition/User";
import type { ConversationAccount } from "./ConversationDirectory";
import type { ConversationReaderDependencies } from "./ConversationReader";

const TIME = "2026-02-03T04:05:06.000Z";
const ANSWER: StoredAgentAnswer = {
  answerId: "answer",
  durationMs: 5,
  tools: [],
};
const VOICE: StoredConversationVoice = {
  storageName: "file-1",
  mimeType: "audio/webm",
  sizeBytes: 10,
  durationMs: 2_000,
  transcriptionState: "done",
};

function user(id: string, isAgent: boolean): User {
  return {
    id,
    username: `user-${id}`,
    displayName: id.toUpperCase(),
    role: "employee",
    isActive: true,
    mustChangePassword: false,
    ...(isAgent ? { isAgent: true } : {}),
  };
}

function account(id: string, isAgent: boolean): ConversationAccount {
  return {
    user: user(id, isAgent),
    participant: {
      id,
      kind: isAgent ? "agent" : "human",
      name: `Name ${id}`,
      color: null,
    },
    role: isAgent ? "Helper" : "",
    isAvailable: true,
  };
}

const ACCOUNTS = new ConversationAccounts(
  new Map([
    ["u1", account("u1", false)],
    ["u2", account("u2", false)],
    ["a1", account("a1", true)],
  ]),
);
const PERSON = user("u1", false);

function stored(
  id: string,
  senderId: string,
  overrides: Partial<StoredConversationMessage> = {},
): StoredConversationMessage {
  return {
    id,
    sequence: Number(id.slice(1)),
    conversationId: "c1",
    senderId,
    clientMessageId: `client-${id}`,
    text: `text ${id}`,
    mentions: [],
    createdAt: TIME,
    voice: null,
    notice: null,
    ...overrides,
  };
}

function record(
  id: string,
  kind: ConversationKind,
  name = "Team",
): ConversationRecord {
  return {
    id,
    kind,
    name,
    lastActivityAt: TIME,
    isMuted: true,
    unreadCount: 3,
  };
}

function decision(
  messageId: string,
  outcome: StoredConversationDecision["outcome"],
): StoredConversationDecision {
  return {
    messageId,
    conversationId: "c1",
    outcome,
    fallback: "none",
    responderIds: ["a1"],
    model: "m",
    answerProbability: 0.9,
    choices: [{ agentId: null, probability: 0.1 }],
    createdAt: TIME,
  };
}

function idleDatabase(): {
  readonly query: ReturnType<typeof vi.fn<() => Promise<never[]>>>;
  readonly execute: ReturnType<typeof vi.fn<() => Promise<undefined>>>;
  readonly transaction: ReturnType<typeof vi.fn<() => Promise<never>>>;
} {
  return {
    query: vi.fn(async () => []),
    execute: vi.fn(async () => undefined),
    transaction: vi.fn(async () => {
      throw new Error("The database is not used.");
    }),
  };
}

interface Setup {
  readonly reader: ConversationReader;
  readonly conversations: ConversationRepository;
  readonly messages: ConversationMessageRepository;
  readonly decisions: ConversationDecisionRepository;
  readonly deliveries: ConversationDeliveryRepository;
  readonly dependencies: ConversationReaderDependencies;
}

function setup(options: { readonly withDeliveries?: boolean } = {}): Setup {
  const conversations = new ConversationRepository(idleDatabase());
  const records = new Map([
    ["c1", record("c1", "group")],
    ["d1", record("d1", "direct")],
  ]);
  vi.spyOn(conversations, "findForMember").mockImplementation(
    async (id: string) => records.get(id) ?? null,
  );
  vi.spyOn(conversations, "totalUnread").mockResolvedValue(9);
  vi.spyOn(conversations, "memberIds").mockImplementation(
    async (ids: readonly string[]) =>
      new Map(
        ids
          .filter((id) => id !== "none")
          .map((id) => [id, id === "d1" ? ["u1", "a1"] : ["u1", "u2"]]),
      ),
  );
  vi.spyOn(conversations, "listForMember").mockResolvedValue([
    record("c1", "group"),
    record("d1", "direct"),
  ]);
  const messages = new ConversationMessageRepository(idleDatabase());
  vi.spyOn(messages, "latest").mockResolvedValue(
    new Map([["c1", stored("m9", "u2")]]),
  );
  vi.spyOn(messages, "history").mockResolvedValue([
    stored("m3", "u2"),
    stored("m2", "a1", { agentAnswer: ANSWER }),
    stored("m1", "u1"),
  ]);
  vi.spyOn(messages, "find").mockImplementation(
    async (conversationId: string, id: string) =>
      id === "m1" ? stored("m1", "u1", { agentAnswer: ANSWER }) : null,
  );
  vi.spyOn(messages, "hasSender").mockResolvedValue(false);
  vi.spyOn(messages, "findById").mockImplementation(async (id: string) => {
    if (id === "voice") return stored("m5", "u1", { voice: VOICE });
    return id === "plain" ? stored("m6", "u1") : null;
  });
  const decisions = new ConversationDecisionRepository(idleDatabase());
  vi.spyOn(decisions, "forMessages").mockResolvedValue(
    new Map([
      ["m3", decision("m3", "nobody")],
      ["m1", decision("m1", "mention")],
    ]),
  );
  vi.spyOn(decisions, "forReplies").mockResolvedValue(
    new Map([["m2", decision("m2", "responders")]]),
  );
  const deliveries = new ConversationDeliveryRepository(idleDatabase());
  vi.spyOn(deliveries, "forMessages").mockResolvedValue(
    new Map([["m1", [{ agentId: "a1", intent: "task", state: "started" }]]]),
  );
  const dependencies: ConversationReaderDependencies = {
    conversations,
    messages,
    directory: { read: vi.fn(async () => ACCOUNTS) },
    files: { open: vi.fn() },
    decisions,
    content: { describe: vi.fn(async () => new Map()) },
    ...(options.withDeliveries === false ? {} : { deliveries }),
  };
  return {
    reader: new ConversationReader(dependencies),
    conversations,
    messages,
    decisions,
    deliveries,
    dependencies,
  };
}

it("turns a stored message into the message of the clients", () => {
  const plain = toConversationMessage(stored("m1", "u1"), ACCOUNTS);

  expect(plain).toEqual({
    id: "m1",
    conversationId: "c1",
    clientMessageId: "client-m1",
    sender: ACCOUNTS.participant("u1"),
    text: "text m1",
    createdAt: TIME,
    mentions: [],
    attachments: [],
    links: [],
  });
  const reference = {
    attachmentId: "att",
    state: "available" as const,
    name: "file",
    sourceMessageId: "m0",
    senderName: "Ada",
  };
  const rich = toConversationMessage(
    stored("m2", "u1", { notice: "agent_failed", voice: VOICE }),
    ACCOUNTS,
    { attachments: [], links: [], references: [reference] },
  );
  expect(rich).toMatchObject({
    notice: "agent_failed",
    references: [reference],
    voice: {
      durationMs: 2_000,
      transcriptionState: "done",
      mimeType: "audio/webm",
      sizeBytes: 10,
    },
  });
  expect(rich).not.toHaveProperty("voice.storageName");
  expect(
    toConversationMessage(stored("m3", "u1"), ACCOUNTS, {
      attachments: [],
      links: [],
      references: [],
    }),
  ).not.toHaveProperty("references");
});

it("accepts only identifiers of Pages", () => {
  expect(readConversationIdentifier("abc-123")).toBe("abc-123");
  expect(() => readConversationIdentifier(5)).toThrow(
    new ConversationError("invalid"),
  );
  expect(() => readConversationIdentifier("bad id")).toThrow(
    new ConversationError("invalid"),
  );
});

it("lists the conversations with summaries and the unread total", async () => {
  const { reader, conversations } = setup();

  const page = await reader.list(PERSON, null);

  expect(page.totalUnread).toBe(9);
  expect(page.nextCursor).toBeNull();
  expect(page.items.map((item) => item.name)).toEqual(["Team", "Name a1"]);
  expect(page.items[0]).toMatchObject({
    id: "c1",
    isMuted: true,
    unreadCount: 3,
    lastMessage: { id: "m9" },
  });
  expect(page.items[1]?.lastMessage).toBeNull();
  expect(conversations.listForMember).toHaveBeenCalledWith("u1", null, 51);
  expect((await reader.list(PERSON, "")).items).toHaveLength(2);
});

it("names a direct conversation of the person with itself by the person", async () => {
  const { reader, conversations } = setup();
  vi.spyOn(conversations, "memberIds").mockResolvedValue(new Map());
  vi.spyOn(conversations, "listForMember").mockResolvedValue([
    record("d1", "direct"),
  ]);

  const page = await reader.list(PERSON, null);

  expect(page.items[0]).toMatchObject({ name: "Name u1", members: [] });
});

it("pages with a cursor", async () => {
  const { reader, conversations } = setup();
  const many = Array.from({ length: 51 }, (_, index) =>
    record(`c${String(index)}`, "group"),
  );
  vi.spyOn(conversations, "listForMember").mockResolvedValue(many);

  const first = await reader.list(PERSON, null);

  expect(first.items).toHaveLength(50);
  expect(first.nextCursor).not.toBeNull();
  await reader.list(PERSON, first.nextCursor);
  expect(conversations.listForMember).toHaveBeenLastCalledWith(
    "u1",
    { lastActivityAt: TIME, id: "c49" },
    51,
  );
});

it.each([
  { name: "no base64 json", cursor: "!!!" },
  { name: "no array", cursor: Buffer.from('{"a":1}').toString("base64url") },
  {
    name: "a wrong length",
    cursor: Buffer.from('["a"]').toString("base64url"),
  },
  {
    name: "a wrong first type",
    cursor: Buffer.from('[1,"b"]').toString("base64url"),
  },
  {
    name: "a wrong second type",
    cursor: Buffer.from('["a",2]').toString("base64url"),
  },
])("refuses a cursor with $name", async ({ cursor }) => {
  await expect(setup().reader.list(PERSON, cursor)).rejects.toThrow(
    new ConversationError("invalid"),
  );
});

it("reads one conversation of a member and refuses others", async () => {
  const { reader } = setup();

  expect(await reader.summary(PERSON, "c1")).toMatchObject({
    id: "c1",
    members: [ACCOUNTS.participant("u1"), ACCOUNTS.participant("u2")],
  });
  await expect(reader.summary(PERSON, "other")).rejects.toThrow(
    new ConversationError("not_found"),
  );
});

it("reads a history page with decisions and deliveries", async () => {
  const { reader } = setup();

  const page = await reader.history(PERSON, "c1", null, {
    withDecisions: true,
    withAgentAnswers: true,
  });

  expect(page).toMatchObject({ conversationId: "c1", hasMore: false });
  const [first, second, third] = page.messages;
  expect(first?.id).toBe("m1");
  expect(first).toMatchObject({
    deliveries: [{ agentId: "a1", intent: "task", state: "started" }],
  });
  // A decision that chose responders stays hidden under a message of a person.
  expect(first).not.toHaveProperty("decision");
  expect(second).toMatchObject({
    id: "m2",
    agentAnswer: ANSWER,
    decision: { outcome: "responders" },
  });
  expect(second).not.toHaveProperty("deliveries");
  expect(third).toMatchObject({
    id: "m3",
    decision: {
      outcome: "nobody",
      choices: [{ agentId: null, name: "", probability: 0.1 }],
    },
    deliveries: [],
  });
});

it("leaves messages without a stored decision as they are", async () => {
  const { reader, decisions } = setup();
  vi.spyOn(decisions, "forMessages").mockResolvedValue(new Map());
  vi.spyOn(decisions, "forReplies").mockResolvedValue(new Map());

  const page = await reader.history(PERSON, "d1", null, {
    withDecisions: true,
  });

  expect(page.messages.every((message) => !("decision" in message))).toBe(true);
  expect(page.messages.every((message) => !("deliveries" in message))).toBe(
    true,
  );
});

it("reads a plain history without decisions", async () => {
  const { reader, decisions } = setup();

  const page = await reader.history(PERSON, "c1", null);

  expect(decisions.forMessages).not.toHaveBeenCalled();
  expect(page.messages.every((message) => !("agentAnswer" in message))).toBe(
    true,
  );
});

it("skips deliveries without a delivery store", async () => {
  const { reader } = setup({ withDeliveries: false });

  const page = await reader.history(PERSON, "c1", null, {
    withDecisions: true,
  });

  expect(page.messages.every((message) => !("deliveries" in message))).toBe(
    true,
  );
});

it("reads the page before a message and refuses one outside the conversation", async () => {
  const { reader, messages } = setup();

  await reader.history(PERSON, "c1", "m1");
  expect(messages.history).toHaveBeenCalledWith("c1", 1, 51);
  await expect(reader.history(PERSON, "c1", "m404")).rejects.toThrow(
    new ConversationError("invalid"),
  );
  await expect(reader.history(PERSON, "nope", null)).rejects.toThrow(
    new ConversationError("not_found"),
  );
});

it("limits a history page by its number of messages and characters", async () => {
  const { reader, messages } = setup();
  const long = "x".repeat(300_000);
  vi.spyOn(messages, "history").mockResolvedValue([
    stored("m3", "u1", { text: long }),
    stored("m2", "u1", { text: long }),
    stored("m1", "u1"),
  ]);

  const page = await reader.history(PERSON, "c1", null);

  expect(page.messages.map((message) => message.id)).toEqual(["m3"]);
  expect(page.hasMore).toBe(true);
  const big = Array.from({ length: 51 }, (_, index) =>
    stored(`m${String(100 - index)}`, "u1"),
  );
  vi.spyOn(messages, "history").mockResolvedValue(big);
  const capped = await reader.history(PERSON, "c1", null);
  expect(capped.messages).toHaveLength(50);
  expect(capped.hasMore).toBe(true);
});

it("inspects the history of a conversation of agents with their answers", async () => {
  const { reader } = setup();

  const page = await reader.inspectHistory("c1", null);

  expect(page.messages.find((message) => message.id === "m2")).toMatchObject({
    agentAnswer: ANSWER,
  });
});

it("inspects conversations of agents with their newest messages", async () => {
  const { reader, messages } = setup();
  const records = [
    { id: "c1", kind: "group" as const, name: "Team", lastActivityAt: TIME },
    { id: "d1", kind: "direct" as const, name: "", lastActivityAt: TIME },
  ];

  const everything = await reader.inspect(PERSON, records);
  const filtered = await reader.inspect(PERSON, records, {
    withMessages: (summary) => summary.id === "c1",
  });

  expect(everything).toHaveLength(2);
  expect(everything[0]?.summary).toMatchObject({
    unreadCount: 0,
    isMuted: false,
  });
  expect(everything[0]?.messages.map((message) => message.id)).toEqual([
    "m1",
    "m2",
    "m3",
  ]);
  expect(filtered[1]).toMatchObject({ messages: [], hasMore: false });
  expect(filtered[0]?.messages).toHaveLength(3);
  expect(messages.history).toHaveBeenCalledTimes(3);
});

it("reads the answer details of a message", async () => {
  const { reader } = setup();

  expect(await reader.inspectAgentAnswer("c1", "m1")).toBe(ANSWER);
  expect(await reader.inspectAgentAnswer("c1", "m404")).toBeNull();
  expect(await reader.agentAnswer(PERSON, "c1", "m1")).toBe(ANSWER);
  await expect(reader.agentAnswer(PERSON, "c1", 4)).rejects.toThrow(
    new ConversationError("invalid"),
  );
  await expect(reader.agentAnswer(PERSON, "nope", "m1")).rejects.toThrow(
    new ConversationError("not_found"),
  );
});

it("reads a message without stored answer details as none", async () => {
  const { reader, messages } = setup();
  vi.spyOn(messages, "find").mockResolvedValue(stored("m1", "u1"));

  expect(await reader.inspectAgentAnswer("c1", "m1")).toBeNull();
});

it("lists the contacts by kind", async () => {
  const { reader } = setup();

  const contacts = await reader.contacts(PERSON);

  expect(contacts.people.map((contact) => contact.id)).toEqual(["u2"]);
  expect(contacts.agents).toEqual([
    {
      ...ACCOUNTS.participant("a1"),
      username: "user-a1",
      role: "Helper",
    },
  ]);
});

it("tells whether an account is a member", async () => {
  const { reader } = setup();

  expect(await reader.isMember("u1", "c1")).toBe(true);
  expect(await reader.isMember("u1", "other")).toBe(false);
  expect(await reader.isMember("u1", "bad id")).toBe(false);
});

it("tells whether an account is visible in a conversation", async () => {
  const { reader, messages } = setup();

  expect(await reader.isVisibleParticipant(PERSON, "c1", "u2")).toBe(true);
  expect(await reader.isVisibleParticipant(PERSON, "c1", "u9")).toBe(false);
  vi.spyOn(messages, "hasSender").mockResolvedValue(true);
  expect(await reader.isVisibleParticipant(PERSON, "c1", "u9")).toBe(true);
  await expect(
    reader.isVisibleParticipant(PERSON, "c1", "bad id"),
  ).rejects.toThrow(new ConversationError("invalid"));
});

it("reads the member ids of a conversation", async () => {
  const { reader } = setup();

  expect(await reader.memberIds("c1")).toEqual(["u1", "u2"]);
  expect(await reader.memberIds("none")).toEqual([]);
});

it("reads the unread counts after a change of the read state", async () => {
  const { reader } = setup();

  expect(await reader.readState(PERSON, "c1", "m3")).toEqual({
    conversationId: "c1",
    upToMessageId: "m3",
    unreadCount: 3,
    totalUnread: 9,
  });
});

it("opens the audio of a voice message", async () => {
  const { reader, dependencies } = setup();
  const stream = createReadStream("/dev/null");
  vi.mocked(dependencies.files.open).mockReturnValue(stream);

  const opened = await reader.openVoice(PERSON, "voice");

  expect(opened).toEqual({
    messageId: "m5",
    voice: {
      durationMs: 2_000,
      transcriptionState: "done",
      mimeType: "audio/webm",
      sizeBytes: 10,
    },
    stream,
  });
  expect(dependencies.files.open).toHaveBeenCalledWith("file-1");
  stream.destroy();
});

it("refuses the audio of a missing message or one without audio", async () => {
  const { reader } = setup();

  await expect(reader.openVoice(PERSON, "missing")).rejects.toThrow(
    new ConversationError("not_found"),
  );
  await expect(reader.openVoice(PERSON, "plain")).rejects.toThrow(
    new ConversationError("not_found"),
  );
  await expect(reader.openVoice(PERSON, 5)).rejects.toThrow(
    new ConversationError("invalid"),
  );
});

it("reads every conversation of the person with its newest messages", async () => {
  const { reader, conversations } = setup();

  const views = await reader.views(PERSON, {
    withMessages: (summary) => summary.kind === "group",
  });

  expect(conversations.listForMember).toHaveBeenCalledWith("u1", null, 500);
  expect(views.map((view) => view.messages.length)).toEqual([3, 0]);
  expect(await reader.views(PERSON)).toHaveLength(2);
});

it("describes stored messages with their content", async () => {
  const { reader, dependencies } = setup();
  vi.mocked(dependencies.content.describe).mockResolvedValue(
    new Map([["m1", { attachments: [], links: [] }]]),
  );

  const messages = await reader.messages(
    [stored("m1", "u1", { agentAnswer: ANSWER }), stored("m2", "u1")],
    ACCOUNTS,
  );

  expect(messages.map((message) => message.id)).toEqual(["m1", "m2"]);
  expect(messages[0]).not.toHaveProperty("agentAnswer");
});

it("reads one message of a conversation of the person", async () => {
  const { reader, messages } = setup();
  vi.spyOn(messages, "findById").mockResolvedValue(
    stored("m6", "a1", { agentAnswer: ANSWER }),
  );

  const plain = await reader.message(PERSON, "m6");
  const detailed = await reader.message(PERSON, "m6", {
    withAgentAnswers: true,
  });

  expect(plain).toMatchObject({ id: "m6", text: "text m6" });
  expect(plain).not.toHaveProperty("agentAnswer");
  expect(detailed).toMatchObject({ agentAnswer: ANSWER });
});

it("refuses a single message that is missing or not of the person", async () => {
  const { reader, messages } = setup();

  await expect(reader.message(PERSON, "missing")).rejects.toThrow(
    new ConversationError("not_found"),
  );
  await expect(reader.message(PERSON, 5)).rejects.toThrow(
    new ConversationError("invalid"),
  );
  vi.spyOn(messages, "findById").mockResolvedValue(
    stored("m7", "u2", { conversationId: "nope" }),
  );
  await expect(reader.message(PERSON, "m7")).rejects.toThrow(
    new ConversationError("not_found"),
  );
});

it("counts the unread conversations of the person", async () => {
  const { reader, conversations } = setup();
  const count = vi
    .spyOn(conversations, "unreadConversationCount")
    .mockResolvedValue(4);

  await expect(reader.unreadConversationCount(PERSON)).resolves.toBe(4);
  expect(count).toHaveBeenCalledWith("u1");
});
