import { afterEach, expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { ConversationAccounts } from "./ConversationDirectory";
import { toConversationMessage } from "./ConversationReader";
import { ConversationService } from "./ConversationService";

import type { MockedObject } from "vitest";
import type * as LoggerModule from "@/backend/logging/Logger";
import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type {
  ConversationKind,
  ConversationSummary,
} from "@/definition/Conversation";
import type { User } from "@/definition/User";
import type { ConversationAccount } from "./ConversationDirectory";
import type { ConversationServiceDependencies } from "./ConversationService";
import type { StoredConversationVoiceFile } from "./ConversationVoiceStore";

vi.mock("@/backend/logging/Logger", async (importOriginal) => ({
  ...(await importOriginal<typeof LoggerModule>()),
  logEvent: vi.fn(),
  logCaughtError: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
});

function account(id: string, isAvailable = true): ConversationAccount {
  const user = {
    id,
    username: `user-${id}`,
    displayName: `Name ${id}`,
  } as unknown as User;
  return {
    user,
    participant: { id, kind: "human", name: user.displayName, color: null },
    role: "",
    isAvailable,
  };
}

const ME = account("u1").user;
const NOW = new Date("2026-03-04T05:06:07.000Z");

function storedMessage(
  overrides: Partial<StoredConversationMessage> = {},
): StoredConversationMessage {
  return {
    id: "m1",
    sequence: 4,
    conversationId: "c1",
    senderId: "u1",
    clientMessageId: "k1",
    text: "hello",
    mentions: [],
    createdAt: NOW.toISOString(),
    voice: null,
    notice: null,
    ...overrides,
  };
}

const VOICE_FILE: StoredConversationVoiceFile = {
  storageName: "s1",
  mimeType: "audio/wav",
  sizeBytes: 9,
  durationMs: 100,
};

function summaryOf(
  kind: ConversationKind,
  memberIds: readonly string[],
): ConversationSummary {
  return {
    id: "c1",
    kind,
    name: "Team",
    members: memberIds.map((id) => account(id).participant),
    lastMessage: null,
    lastActivityAt: NOW.toISOString(),
    unreadCount: 0,
    isMuted: false,
  };
}

type Mocks = {
  readonly [
    Name in Exclude<keyof ConversationServiceDependencies, "now" | "createId">
  ]: MockedObject<ConversationServiceDependencies[Name]>;
};

interface Built {
  readonly service: ConversationService;
  readonly mocks: Mocks;
}

interface BuildOptions {
  readonly kind?: ConversationKind;
  readonly members?: readonly string[];
  readonly unavailable?: boolean;
}

function createMocks(options: BuildOptions): Mocks {
  const accounts = new ConversationAccounts(
    new Map([
      ["u1", account("u1")],
      ["u2", account("u2", options.unavailable !== true)],
      ["u3", account("u3")],
      ["u4", account("u4", false)],
    ]),
  );
  const summary = summaryOf(
    options.kind ?? "group",
    options.members ?? ["u1", "u2"],
  );
  const mocks = {
    conversations: {
      findDirect: vi.fn(() => Promise.resolve(null)),
      create: vi.fn((input: { id: string }) =>
        Promise.resolve({ id: input.id, isNew: true }),
      ),
      exists: vi.fn(() => Promise.resolve(true)),
      addMembers: vi.fn(() => Promise.resolve()),
      markRead: vi.fn(() => Promise.resolve()),
      setMuted: vi.fn(() => Promise.resolve()),
      removeMember: vi.fn(() => Promise.resolve()),
      remove: vi.fn(() => Promise.resolve([])),
    },
    messages: {
      insert: vi.fn(() =>
        Promise.resolve({ message: storedMessage(), isNew: true }),
      ),
      findById: vi.fn(() => Promise.resolve(storedMessage())),
      find: vi.fn(() => Promise.resolve(storedMessage())),
      remove: vi.fn(() => Promise.resolve(storedMessage())),
      completeTranscription: vi.fn(() =>
        Promise.resolve(storedMessage({ text: "spoken" })),
      ),
    },
    reader: {
      summary: vi.fn(() => Promise.resolve(summary)),
      readState: vi.fn(() =>
        Promise.resolve({
          conversationId: "c1",
          upToMessageId: "m1",
          unreadCount: 0,
          totalUnread: 0,
        }),
      ),
      memberIds: vi.fn(() => Promise.resolve(["u1", "u2"])),
      messages: vi.fn(
        (
          stored: readonly StoredConversationMessage[],
          known: ConversationAccounts,
        ) =>
          Promise.resolve(
            stored.map((entry) => toConversationMessage(entry, known)),
          ),
      ),
    },
    attachments: {
      bind: vi.fn(() => Promise.resolve()),
      collect: vi.fn(() => Promise.resolve(() => Promise.resolve())),
      collectConversation: vi.fn(() =>
        Promise.resolve(() => Promise.resolve()),
      ),
    },
    directory: { read: vi.fn(() => Promise.resolve(accounts)) },
    voices: {
      declare: vi.fn(() => ({ format: "wav", durationMs: 100 })),
      store: vi.fn(() => Promise.resolve(VOICE_FILE)),
      discard: vi.fn(() => Promise.resolve()),
    },
    files: { open: vi.fn(), remove: vi.fn(() => Promise.resolve()) },
    transcriber: {
      transcribe: vi.fn(() => Promise.resolve({ ok: true, text: "spoken" })),
    },
    events: { publish: vi.fn() },
    publisher: { publish: vi.fn() },
  };
  return mocks as unknown as Mocks;
}

function build(options: BuildOptions = {}): Built {
  const mocks = createMocks(options);
  const service = new ConversationService({
    ...mocks,
    now: () => NOW,
    createId: () => "generated",
  });
  return { service, mocks };
}

async function codeOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error: unknown) {
    return error instanceof ConversationError ? error.code : error;
  }
  return "no error";
}

it("sends a text message and announces it with its options", async () => {
  const { service, mocks } = build();
  const sent = await service.send(
    ME,
    {
      conversationId: "c1",
      clientMessageId: "k1",
      text: " hello @user-u2 ",
      attachmentIds: ["a1"],
    },
    { originId: "o1", delivery: "after" },
  );
  expect(sent).toMatchObject({ id: "m1", text: "hello" });
  expect(mocks.messages.insert).toHaveBeenCalledWith(
    expect.objectContaining({
      id: "generated",
      text: "hello @user-u2",
      mentions: ["u2"],
      voice: null,
      createdAt: NOW.toISOString(),
    }),
    expect.anything(),
  );
  expect(mocks.attachments.bind).toHaveBeenCalledWith(storedMessage(), ["a1"]);
  expect(mocks.events.publish).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "message",
      originId: "o1",
      delivery: "after",
      recipientIds: ["u1", "u2"],
    }),
  );
  await service.send(ME, {
    conversationId: "c1",
    clientMessageId: "k2",
    text: "plain",
  });
  expect(mocks.events.publish.mock.calls[1]?.[0]).not.toHaveProperty(
    "delivery",
  );
});

it("returns a repeated message without announcing it again", async () => {
  const { service, mocks } = build();
  mocks.messages.insert.mockResolvedValueOnce({
    message: storedMessage(),
    isNew: false,
  });
  const sent = await service.send(ME, {
    conversationId: "c1",
    clientMessageId: "k1",
    text: "hello",
  });
  expect(sent.id).toBe("m1");
  expect(mocks.attachments.bind).not.toHaveBeenCalled();
  expect(mocks.events.publish).not.toHaveBeenCalled();
});

it("validates what it is sent", async () => {
  const { service } = build();
  const base = { conversationId: "c1", clientMessageId: "k1", text: "x" };
  expect(await codeOf(service.send(ME, { ...base, text: " " }))).toBe(
    "invalid",
  );
  expect(await codeOf(service.send(ME, { ...base, clientMessageId: 4 }))).toBe(
    "invalid",
  );
  expect(await codeOf(service.send(ME, { ...base, attachmentIds: "a" }))).toBe(
    "invalid",
  );
});

it("forbids writing to a direct conversation whose partner is unavailable", async () => {
  const unavailable = build({ kind: "direct", unavailable: true });
  expect(
    await codeOf(
      unavailable.service.send(ME, {
        conversationId: "c1",
        clientMessageId: "k1",
        text: "x",
      }),
    ),
  ).toBe("forbidden");
  const alone = build({ kind: "direct", members: ["u1"] });
  expect(
    await alone.service.send(ME, {
      conversationId: "c1",
      clientMessageId: "k1",
      text: "x",
    }),
  ).toMatchObject({ id: "m1" });
  const available = build({ kind: "direct" });
  expect(
    await available.service.send(ME, {
      conversationId: "c1",
      clientMessageId: "k1",
      text: "x",
    }),
  ).toMatchObject({ id: "m1" });
});

it("takes the message back when its attachments are refused", async () => {
  const { service, mocks } = build();
  const refusal = new ConversationError("invalid");
  mocks.attachments.bind.mockRejectedValueOnce(refusal);
  expect(
    await codeOf(
      service.send(ME, {
        conversationId: "c1",
        clientMessageId: "k1",
        text: "x",
        attachmentIds: ["a1"],
      }),
    ),
  ).toBe("invalid");
  expect(mocks.messages.remove).toHaveBeenCalledWith(storedMessage(), {
    type: "conversation.changed",
    id: "c1",
  });
  expect(mocks.events.publish).not.toHaveBeenCalled();
});

it("announces a message with text even when its content cannot be read", async () => {
  const { service, mocks } = build();
  mocks.reader.messages.mockRejectedValueOnce(new Error("content"));
  const sent = await service.send(ME, {
    conversationId: "c1",
    clientMessageId: "k1",
    text: "hello",
  });
  expect(sent).toMatchObject({
    id: "m1",
    text: "hello",
    attachments: [],
    links: [],
  });
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      event: "conversation.message.content_failed",
      metadata: { conversationId: "c1", messageId: "m1" },
    }),
  );
  expect(mocks.events.publish).toHaveBeenCalled();
});

it("throws when the content of a message without text cannot be read", async () => {
  const { service, mocks } = build();
  mocks.messages.insert.mockResolvedValueOnce({
    message: storedMessage({ text: " " }),
    isNew: true,
  });
  mocks.reader.messages.mockResolvedValueOnce([]);
  await expect(
    service.send(ME, {
      conversationId: "c1",
      clientMessageId: "k1",
      text: "",
      attachmentIds: ["a1"],
    }),
  ).rejects.toThrow("The stored message is missing.");
  expect(mocks.events.publish).not.toHaveBeenCalled();
});

it("checks, stores and discards announced voice messages", async () => {
  const { service, mocks } = build();
  const ticket = await service.beginVoice(ME, {
    conversationId: "c1",
    clientMessageId: "k1",
    mimeType: "audio/wav",
    durationMs: 100,
  });
  expect(ticket).toEqual({
    conversationId: "c1",
    clientMessageId: "k1",
    intent: { format: "wav", durationMs: 100 },
  });
  expect(
    await codeOf(
      service.beginVoice(ME, {
        conversationId: "c1",
        clientMessageId: "bad id",
        mimeType: "audio/wav",
        durationMs: 1,
      }),
    ),
  ).toBe("invalid");
  async function* audio(): AsyncGenerator<Uint8Array> {
    await Promise.resolve();
    yield new Uint8Array();
  }
  expect(await service.storeVoice(ticket, audio())).toBe(VOICE_FILE);
  await service.discardVoice(VOICE_FILE);
  expect(mocks.voices.discard).toHaveBeenCalledWith(VOICE_FILE);
});

it("sends a voice message and announces the recognized text afterwards", async () => {
  const { service, mocks } = build();
  const ticket = {
    conversationId: "c1",
    clientMessageId: "k1",
    intent: { format: "wav", durationMs: 100 },
  } as const;
  mocks.messages.insert.mockResolvedValueOnce({
    message: storedMessage({
      text: "",
      voice: { ...VOICE_FILE, transcriptionState: "pending" },
    }),
    isNew: true,
  });
  const sent = await service.sendVoice(
    ME,
    { ticket, file: VOICE_FILE },
    { originId: "o1" },
  );
  expect(sent.id).toBe("m1");
  await vi.waitFor(() => {
    expect(mocks.events.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "message_updated",
        recipientIds: ["u1", "u2"],
      }),
    );
  });
  expect(mocks.messages.insert).toHaveBeenCalledWith(
    expect.objectContaining({
      voice: { ...VOICE_FILE, transcriptionState: "pending" },
    }),
    expect.anything(),
  );
  expect(mocks.voices.discard).not.toHaveBeenCalled();
});

it("logs a failing background recognition", async () => {
  const { service, mocks } = build();
  const failure = new Error("recognizer");
  mocks.transcriber.transcribe.mockRejectedValueOnce(failure);
  mocks.messages.insert.mockResolvedValueOnce({
    message: storedMessage({
      voice: { ...VOICE_FILE, transcriptionState: "pending" },
    }),
    isNew: true,
  });
  const ticket = {
    conversationId: "c1",
    clientMessageId: "k1",
    intent: { format: "wav", durationMs: 100 },
  } as const;
  await service.sendVoice(ME, { ticket, file: VOICE_FILE });
  await vi.waitFor(() => {
    expect(logCaughtError).toHaveBeenCalledWith("ConversationService", failure);
  });
});

it("drops the audio of a repeated or refused voice message", async () => {
  const { service, mocks } = build({ kind: "direct", unavailable: true });
  const ticket = {
    conversationId: "c1",
    clientMessageId: "k1",
    intent: { format: "wav", durationMs: 100 },
  } as const;
  expect(
    await codeOf(service.sendVoice(ME, { ticket, file: VOICE_FILE })),
  ).toBe("forbidden");
  expect(mocks.voices.discard).toHaveBeenCalledWith(VOICE_FILE);
  const repeated = build();
  repeated.mocks.messages.insert.mockResolvedValueOnce({
    message: storedMessage(),
    isNew: false,
  });
  await repeated.service.sendVoice(ME, { ticket, file: VOICE_FILE });
  expect(repeated.mocks.voices.discard).toHaveBeenCalledWith(VOICE_FILE);
});

it("deletes an own message with its files, voice and announces it", async () => {
  const { service, mocks } = build();
  const removeFiles = vi.fn(() => Promise.resolve());
  mocks.attachments.collect.mockResolvedValueOnce(removeFiles);
  mocks.messages.remove.mockResolvedValueOnce(
    storedMessage({ voice: { ...VOICE_FILE, transcriptionState: "done" } }),
  );
  await service.deleteMessage(ME, "m1", { originId: "o1" });
  expect(mocks.messages.remove).toHaveBeenCalledWith(
    { id: "m1", senderId: "u1" },
    { type: "conversation.changed", id: "c1" },
  );
  expect(removeFiles).toHaveBeenCalled();
  expect(mocks.voices.discard).toHaveBeenCalled();
  expect(mocks.events.publish).toHaveBeenCalledWith({
    kind: "conversation",
    conversationId: "c1",
    recipientIds: ["u1", "u2"],
    originId: "o1",
  });
  await service.deleteMessage(ME, "m1");
  expect(mocks.voices.discard).toHaveBeenCalledTimes(1);
});

it("refuses to delete unknown messages and those of others", async () => {
  const { service, mocks } = build();
  mocks.messages.findById.mockResolvedValueOnce(null);
  expect(await codeOf(service.deleteMessage(ME, "m1"))).toBe("not_found");
  mocks.messages.remove.mockResolvedValueOnce(null);
  expect(await codeOf(service.deleteMessage(ME, "m1"))).toBe("forbidden");
  expect(await codeOf(service.deleteMessage(ME, 5))).toBe("invalid");
});
