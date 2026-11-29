import { afterEach, expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";

import { ConversationAccounts } from "./ConversationDirectory";
import { toConversationMessage } from "./ConversationReader";
import { ConversationService, SYSTEM_LINE_PREFIX } from "./ConversationService";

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

it("opens an existing direct conversation instead of creating one", async () => {
  const { service, mocks } = build({ kind: "direct" });
  mocks.conversations.findDirect.mockResolvedValueOnce("c1");
  const summary = await service.create(ME, {
    kind: "direct",
    participantIds: ["u2", "u2"],
  });
  expect(summary.id).toBe("c1");
  expect(mocks.conversations.findDirect).toHaveBeenCalledWith("u1:u2");
  expect(mocks.conversations.create).not.toHaveBeenCalled();
});

it("creates a direct conversation and announces it once", async () => {
  const { service, mocks } = build({ kind: "direct" });
  await service.create(
    ME,
    { kind: "direct", participantIds: ["u2"] },
    { originId: "o1" },
  );
  expect(mocks.conversations.create).toHaveBeenCalledWith(
    {
      id: "generated",
      kind: "direct",
      name: "",
      directKey: "u1:u2",
      memberIds: ["u1", "u2"],
      createdBy: "u1",
      createdAt: NOW.toISOString(),
    },
    { type: "conversation.changed", id: "generated" },
  );
  expect(mocks.publisher.publish).toHaveBeenCalledWith({
    type: "conversation.changed",
    id: "generated",
  });
  expect(mocks.events.publish).toHaveBeenCalledWith({
    kind: "conversation",
    conversationId: "generated",
    recipientIds: ["u1", "u2"],
    originId: "o1",
  });
  mocks.conversations.create.mockResolvedValueOnce({
    id: "generated",
    isNew: false,
  });
  await service.openDirect(ME, "u2");
  expect(mocks.events.publish).toHaveBeenCalledTimes(1);
});

it("refuses participants that cannot be added", async () => {
  const { service } = build();
  for (const participantIds of [["u1"], ["nobody"], ["u4"]])
    expect(
      await codeOf(
        service.create(ME, { kind: "group", participantIds, name: "G" }),
      ),
    ).toBe("invalid");
  expect(
    await codeOf(
      service.create(ME, { kind: "direct", participantIds: ["u2", "u3"] }),
    ),
  ).toBe("invalid");
  expect(
    await codeOf(service.create(ME, { kind: "direct", participantIds: [] })),
  ).toBe("invalid");
});

it("creates a group of valid size with a valid name", async () => {
  const { service, mocks } = build();
  expect(
    await codeOf(
      service.create(ME, { kind: "group", participantIds: [], name: "G" }),
    ),
  ).toBe("invalid");
  expect(
    await codeOf(
      service.create(ME, { kind: "group", participantIds: ["u2"], name: " " }),
    ),
  ).toBe("invalid");
  expect(
    await codeOf(service.create(ME, { kind: "group", participantIds: ["u2"] })),
  ).toBe("invalid");
  await service.create(ME, {
    kind: "group",
    participantIds: ["u2", "u3"],
    name: " Team ",
  });
  expect(mocks.conversations.create).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "group",
      name: "Team",
      directKey: null,
      memberIds: ["u1", "u2", "u3"],
    }),
    expect.anything(),
  );
});

it("refuses a group with too many participants", async () => {
  const { service, mocks } = build();
  const many = Array.from({ length: 50 }, (_, index) => `x${String(index)}`);
  const accounts = new ConversationAccounts(
    new Map(many.map((id): [string, ConversationAccount] => [id, account(id)])),
  );
  mocks.directory.read.mockResolvedValue(accounts);
  expect(
    await codeOf(
      service.create(ME, { kind: "group", participantIds: many, name: "G" }),
    ),
  ).toBe("invalid");
});

it("refuses to open conversations with oneself, strangers or unavailable accounts", async () => {
  const { service } = build();
  expect(await codeOf(service.openDirect(ME, "u1"))).toBe("invalid");
  expect(await codeOf(service.openDirect(ME, "nobody"))).toBe("invalid");
  expect(await codeOf(service.openDirect(ME, "u4"))).toBe("invalid");
});

it("opens a direct conversation with an unavailable account that already exists", async () => {
  const { service, mocks } = build({ kind: "direct" });
  mocks.conversations.findDirect.mockResolvedValueOnce("c1");
  expect((await service.openDirect(ME, "u4")).id).toBe("c1");
});

it("uses the real clock and random IDs by default", async () => {
  const { mocks } = build();
  const service = new ConversationService(mocks);
  await service.openDirect(ME, "u2");
  const [created] = mocks.conversations.create.mock.calls[0] as unknown as [
    { id: string; createdAt: string },
  ];
  expect(created.id).toMatch(/^[0-9a-f-]{36}$/u);
  expect(Date.parse(created.createdAt)).toBeGreaterThan(
    Date.parse("2026-01-01"),
  );
});

it("adopts a new group with the members that exist", async () => {
  const { service, mocks } = build();
  mocks.conversations.exists.mockResolvedValue(false);
  await service.adoptGroup(ME, {
    id: "g1",
    name: " Old ",
    memberIds: ["u2", "nobody"],
  });
  expect(mocks.conversations.create).toHaveBeenCalledWith(
    expect.objectContaining({ id: "g1", name: "Old", memberIds: ["u1", "u2"] }),
    expect.anything(),
  );
  expect(
    await codeOf(
      service.adoptGroup(ME, { id: "bad id", name: "x", memberIds: [] }),
    ),
  ).toBe("invalid");
});

it("adds the members an adopted group gained", async () => {
  const { service, mocks } = build();
  await service.adoptGroup(ME, { id: "g1", name: "Old", memberIds: ["u2"] });
  expect(mocks.conversations.addMembers).not.toHaveBeenCalled();
  await service.adoptGroup(ME, {
    id: "g1",
    name: "Old",
    memberIds: ["u2", "u3"],
  });
  expect(mocks.conversations.addMembers).toHaveBeenCalledWith(
    "g1",
    { ids: ["u3"], joinedAt: NOW.toISOString() },
    { type: "conversation.changed", id: "g1" },
  );
  expect(mocks.events.publish).toHaveBeenCalledWith({
    kind: "conversation",
    conversationId: "g1",
    recipientIds: ["u1", "u2", "u3"],
  });
  mocks.reader.memberIds.mockResolvedValueOnce(["u2"]);
  expect(
    await codeOf(
      service.adoptGroup(ME, { id: "g1", name: "Old", memberIds: [] }),
    ),
  ).toBe("not_found");
});

it("marks a conversation as read", async () => {
  const { service, mocks } = build();
  const state = await service.markRead(
    ME,
    { conversationId: "c1", upToMessageId: "m1" },
    { originId: "o1" },
  );
  expect(state.upToMessageId).toBe("m1");
  expect(mocks.conversations.markRead).toHaveBeenCalledWith("c1", "u1", 4);
  expect(mocks.events.publish).toHaveBeenCalledWith({
    kind: "read",
    conversationId: "c1",
    upToMessageId: "m1",
    recipientIds: ["u1"],
    originId: "o1",
  });
  mocks.messages.find.mockResolvedValueOnce(null);
  expect(
    await codeOf(
      service.markRead(ME, { conversationId: "c1", upToMessageId: "m9" }),
    ),
  ).toBe("invalid");
});

it("mutes a conversation for the person alone", async () => {
  const { service, mocks } = build();
  await service.setMuted(
    ME,
    { conversationId: "c1", isMuted: true },
    { originId: "o1" },
  );
  expect(mocks.conversations.setMuted).toHaveBeenCalledWith("c1", "u1", true);
  expect(mocks.events.publish).toHaveBeenCalledWith({
    kind: "conversation",
    conversationId: "c1",
    recipientIds: ["u1"],
    originId: "o1",
  });
});

it("posts a system line that asks no agent", async () => {
  const { service, mocks } = build();
  await service.postSystemLine(ME, {
    conversationId: "c1",
    text: "😀".repeat(16_001),
  });
  const [line] = mocks.messages.insert.mock.calls[0] as unknown as [
    { text: string; clientMessageId: string; notice: string },
  ];
  expect(Array.from(line.text)).toHaveLength(16_000);
  expect(line.clientMessageId).toBe(`${SYSTEM_LINE_PREFIX}generated`);
  expect(line.notice).toBe("session_event");
  expect(mocks.events.publish).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "message", recipientIds: ["u1", "u2"] }),
  );
  mocks.reader.messages.mockResolvedValueOnce([]);
  await service.postSystemLine(ME, { conversationId: "c1", text: "again" });
  expect(mocks.events.publish).toHaveBeenCalledTimes(1);
});

it("removes a member from a group", async () => {
  const { service, mocks } = build();
  await service.removeMember(ME, { conversationId: "c1", memberId: "u2" });
  expect(mocks.conversations.removeMember).toHaveBeenCalledWith("c1", "u2", {
    type: "conversation.changed",
    id: "c1",
  });
  expect(mocks.events.publish).toHaveBeenCalledWith({
    kind: "conversation",
    conversationId: "c1",
    recipientIds: ["u1", "u2"],
  });
  await service.removeMember(ME, { conversationId: "c1", memberId: "u3" });
  expect(mocks.conversations.removeMember).toHaveBeenCalledTimes(1);
  expect(
    await codeOf(
      service.removeMember(ME, { conversationId: "c1", memberId: "u1" }),
    ),
  ).toBe("invalid");
  const direct = build({ kind: "direct" });
  expect(
    await codeOf(
      direct.service.removeMember(ME, { conversationId: "c1", memberId: "u2" }),
    ),
  ).toBe("invalid");
});

it("deletes a group with everything it holds", async () => {
  const { service, mocks } = build();
  const removeAttachments = vi.fn(() => Promise.resolve());
  mocks.attachments.collectConversation.mockResolvedValueOnce(
    removeAttachments,
  );
  mocks.conversations.remove.mockResolvedValueOnce(["v1", "v2"]);
  await service.removeGroup(ME, "c1");
  expect(removeAttachments).toHaveBeenCalled();
  expect(mocks.files.remove).toHaveBeenCalledWith(["v1", "v2"]);
  expect(mocks.events.publish).toHaveBeenCalledWith({
    kind: "conversation",
    conversationId: "c1",
    recipientIds: ["u1", "u2"],
  });
  await service.removeGroup(ME, "c1");
  expect(mocks.files.remove).toHaveBeenCalledTimes(1);
  const direct = build({ kind: "direct" });
  expect(await codeOf(direct.service.removeGroup(ME, "c1"))).toBe("invalid");
});
