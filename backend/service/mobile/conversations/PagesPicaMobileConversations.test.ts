import { Readable } from "node:stream";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";

import { PagesPicaMobileConversations } from "./PagesPicaMobileConversations";

import type { Mock } from "vitest";
import type { ConversationEvent } from "@/backend/service/conversation/ConversationEvents";
import type {
  PicaMobileConversationContext,
  PicaMobileConversationQuery,
  PicaMobileVoiceStart,
} from "./PicaMobileConversationsProvider";
import type { PicaMobileConversationServices } from "./PagesPicaMobileConversations";

const avatars = vi.hoisted(() => ({
  versions: vi.fn(),
  ofAccount: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("../PicaMobileAvatars", () => ({
  PicaMobileAvatars: class {
    public versions = avatars.versions;
    public ofAccount = avatars.ofAccount;
  },
}));

function stub<T>(value: unknown): T {
  return value as T;
}

const session = { userId: "user", sessionToken: "token" };
const context: PicaMobileConversationContext = {
  session,
  originId: "connection",
};
const activeUser = { id: "user", isActive: true, mustChangePassword: false };

function person(id: string): Record<string, unknown> {
  return { id, kind: "person", name: id, color: null };
}

function message(senderId: string): Record<string, unknown> {
  return { id: `m-${senderId}`, sender: person(senderId) };
}

function summary(lastSender: string | null): Record<string, unknown> {
  return {
    id: "c1",
    members: [person("a"), person("b")],
    lastMessage: lastSender === null ? null : message(lastSender),
  };
}

type Mocks = Record<string, ReturnType<typeof vi.fn>>;

type StoreVoice = (
  ticket: unknown,
  feed: AsyncIterable<Uint8Array>,
) => Promise<unknown>;

interface Setup {
  readonly provider: PagesPicaMobileConversations;
  readonly reader: Mocks;
  readonly writer: Mocks & { storeVoice: Mock<StoreVoice> };
  readonly auth: { getAuthenticatedUser: ReturnType<typeof vi.fn> };
  readonly subscribe: ReturnType<typeof vi.fn>;
}

function setup(): Setup {
  const reader: Mocks = {
    list: vi.fn(async () => ({ items: [summary("a")], nextCursor: null })),
    history: vi.fn(async () => ({ messages: [message("a")] })),
    contacts: vi.fn(async () => ({
      people: [person("a")],
      agents: [person("b")],
    })),
    summary: vi.fn(async () => summary(null)),
    readState: vi.fn(async () => ({ conversationId: "c1" })),
    openVoice: vi.fn(),
    isMember: vi.fn(),
    isVisibleParticipant: vi.fn(async () => true),
  };
  const writer: Mocks & { storeVoice: Mock<StoreVoice> } = {
    create: vi.fn(async () => summary("a")),
    send: vi.fn(async () => message("a")),
    markRead: vi.fn(async () => ({ conversationId: "c1" })),
    setMuted: vi.fn(async () => summary("a")),
    beginVoice: vi.fn(async () => ({ id: "ticket" })),
    storeVoice: vi.fn<StoreVoice>(async () => ({ path: "file" })),
    sendVoice: vi.fn(async () => message("a")),
    discardVoice: vi.fn(async () => undefined),
  };
  const auth = { getAuthenticatedUser: vi.fn(async () => activeUser) };
  const subscribe = vi.fn(() => vi.fn());
  const services = stub<PicaMobileConversationServices>({
    authService: auth,
    conversationReader: reader,
    conversationService: writer,
    userService: {},
    agentReplies: {
      retry: vi.fn(async () => true),
      stop: vi.fn(async () => true),
      workingJobs: vi.fn(() => new Map()),
      queuedFor: vi.fn(() => 0),
    },
    agentQuestions: {
      answer: vi.fn(),
      views: vi.fn(async () => new Map()),
    },
    agentDirectory: { read: vi.fn(async () => ({ find: () => undefined })) },
    agentSessions: { groupBriefs: vi.fn(async () => []) },
  });

  return {
    provider: new PagesPicaMobileConversations({
      resolveServices: async () => services,
      events: { subscribe },
    }),
    reader,
    writer,
    auth,
    subscribe,
  };
}

function query(
  type: string,
  payload: Record<string, unknown> = {},
): PicaMobileConversationQuery {
  return stub<PicaMobileConversationQuery>({ type, requestId: "r", payload });
}

beforeEach(() => {
  avatars.versions.mockReset();
  avatars.ofAccount.mockReset();
  avatars.versions.mockResolvedValue(new Map());
});

describe("PagesPicaMobileConversations answers", () => {
  it("ends the session for an account that no longer holds", async () => {
    const held = setup();
    held.auth.getAuthenticatedUser.mockResolvedValue(null);

    expect(
      await held.provider.answer(context, query("conversations_list")),
    ).toEqual({ kind: "sessionEnded" });
  });

  it("lists conversations with and without a cursor", async () => {
    const held = setup();

    await held.provider.answer(
      context,
      query("conversations_list", { cursor: "x" }),
    );
    await held.provider.answer(context, query("conversations_list"));

    expect(held.reader.list.mock.calls.map((call) => call[1])).toEqual([
      "x",
      null,
    ]);
  });

  it("reads the history with and without a start", async () => {
    const held = setup();

    await held.provider.answer(
      context,
      query("conversation_history", { conversationId: "c", beforeId: "b" }),
    );
    await held.provider.answer(
      context,
      query("conversation_history", { conversationId: "c" }),
    );

    expect(held.reader.history.mock.calls.map((call) => call[2])).toEqual([
      "b",
      null,
    ]);
  });

  it("answers the writes of the web with the same services", async () => {
    const held = setup();
    const answers = [];

    for (const type of [
      "conversation_participants",
      "conversation_create",
      "conversation_send",
      "conversation_read",
      "conversation_mute",
    ])
      answers.push(await held.provider.answer(context, query(type)));

    expect(
      answers.map((outcome) =>
        outcome.kind === "answer" ? outcome.answer.type : outcome.kind,
      ),
    ).toEqual([
      "conversation_participant_list",
      "conversation_event",
      "conversation_event",
      "conversation_event",
      "conversation_event",
    ]);
    expect(held.writer.send).toHaveBeenCalledWith(
      activeUser,
      {},
      { originId: "connection" },
    );
  });

  it("turns a conversation error into an error answer", async () => {
    const held = setup();
    held.writer.send.mockRejectedValue(new ConversationError("forbidden"));
    held.reader.list.mockRejectedValue(new ConversationError("invalid"));

    const named = await held.provider.answer(
      context,
      query("conversation_send", { conversationId: "c1" }),
    );
    const unnamed = await held.provider.answer(
      context,
      query("conversations_list"),
    );

    expect(named).toEqual({
      kind: "answer",
      answer: {
        type: "conversation_error",
        payload: { id: "c1", code: "forbidden" },
      },
    });
    expect(unnamed).toMatchObject({
      answer: { payload: { id: null, code: "invalid" } },
    });
  });

  it("rethrows any other failure", async () => {
    const held = setup();
    held.reader.list.mockRejectedValue(new Error("down"));

    await expect(
      held.provider.answer(context, query("conversations_list")),
    ).rejects.toThrow("down");
  });
});

describe("PagesPicaMobileConversations avatars", () => {
  it("adds the avatar versions to every member and sender", async () => {
    const held = setup();
    avatars.versions.mockResolvedValue(new Map([["a", "v1"]]));

    const list = await held.provider.answer(
      context,
      query("conversations_list"),
    );
    const history = await held.provider.answer(
      context,
      query("conversation_history", { conversationId: "c" }),
    );
    const contacts = await held.provider.answer(
      context,
      query("conversation_participants"),
    );
    const created = await held.provider.answer(
      context,
      query("conversation_create"),
    );
    const sent = await held.provider.answer(
      context,
      query("conversation_send"),
    );
    const read = await held.provider.answer(
      context,
      query("conversation_read"),
    );

    expect(JSON.stringify(list)).toContain('"avatarVersion":"v1"');
    expect(JSON.stringify(history)).toContain('"avatarVersion":"v1"');
    expect(JSON.stringify(contacts)).toContain('"avatarVersion":"v1"');
    expect(JSON.stringify(created)).toContain('"avatarVersion":"v1"');
    expect(JSON.stringify(sent)).toContain('"avatarVersion":"v1"');
    expect(JSON.stringify(read)).not.toContain("avatarVersion");
    expect(JSON.stringify(contacts)).not.toContain('"id":"b","avatarVersion"');
  });

  it("keeps the answer when the versions cannot be read", async () => {
    const held = setup();
    avatars.versions.mockRejectedValue(new Error("db"));

    const outcome = await held.provider.answer(
      context,
      query("conversations_list"),
    );

    expect(outcome.kind).toBe("answer");
  });

  it("skips the lookup when nobody is shown", async () => {
    const held = setup();
    held.reader.list.mockResolvedValue({ items: [], nextCursor: null });

    await held.provider.answer(context, query("conversations_list"));

    expect(avatars.versions).not.toHaveBeenCalled();
  });
});

describe("PagesPicaMobileConversations avatar requests", () => {
  it("delivers the avatar of a visible participant", async () => {
    const held = setup();
    avatars.ofAccount.mockResolvedValue({
      version: "v1",
      mimeType: "image/png",
      data: Buffer.from("img"),
    });

    const outcome = await held.provider.answer(
      context,
      query("conversation_avatar_get", {
        conversationId: "c1",
        userId: "a",
        version: "v1",
      }),
    );

    expect(outcome).toEqual({
      kind: "answer",
      answer: {
        type: "conversation_avatar",
        payload: {
          conversationId: "c1",
          userId: "a",
          version: "v1",
          mimeType: "image/png",
          data: Buffer.from("img").toString("base64"),
        },
      },
    });
  });

  it("refuses the avatar of an invisible, missing or changed image", async () => {
    const held = setup();
    const ask = (): Promise<unknown> =>
      held.provider.answer(
        context,
        query("conversation_avatar_get", {
          conversationId: "c1",
          userId: "a",
          version: "v1",
        }),
      );
    const code = (outcome: unknown): unknown =>
      (outcome as { answer: { payload: { code: string } } }).answer.payload
        .code;

    held.reader.isVisibleParticipant.mockResolvedValue(false);
    expect(code(await ask())).toBe("forbidden");

    held.reader.isVisibleParticipant.mockResolvedValue(true);
    avatars.ofAccount.mockResolvedValue(null);
    expect(code(await ask())).toBe("not_found");

    avatars.ofAccount.mockResolvedValue({
      version: "v2",
      mimeType: "image/png",
      data: Buffer.alloc(0),
    });
    expect(code(await ask())).toBe("not_found");
  });
});

describe("PagesPicaMobileConversations voice", () => {
  const start = stub<PicaMobileVoiceStart>({ id: "upload" });

  it("opens the audio of a message", async () => {
    const held = setup();
    const stream = Readable.from([]);
    held.reader.openVoice.mockResolvedValue({
      voice: { sizeBytes: 1 },
      stream,
    });

    expect(await held.provider.openVoice(session, "m")).toEqual({
      kind: "opened",
      voice: { sizeBytes: 1 },
      stream,
    });
  });

  it("answers not found, session ended or rethrows for the audio", async () => {
    const held = setup();
    held.reader.openVoice.mockRejectedValueOnce(
      new ConversationError("not_found"),
    );
    expect(await held.provider.openVoice(session, "m")).toEqual({
      kind: "notFound",
    });

    held.reader.openVoice.mockRejectedValueOnce(new Error("down"));
    await expect(held.provider.openVoice(session, "m")).rejects.toThrow("down");

    held.auth.getAuthenticatedUser.mockResolvedValue(null);
    expect(await held.provider.openVoice(session, "m")).toEqual({
      kind: "sessionEnded",
    });
  });

  it("answers the start of a voice message", async () => {
    const held = setup();

    expect((await held.provider.beginVoice(context, start)).kind).toBe(
      "started",
    );

    held.writer.beginVoice.mockRejectedValueOnce(
      new ConversationError("too_large"),
    );
    expect(await held.provider.beginVoice(context, start)).toEqual({
      kind: "failed",
      code: "too_large",
    });

    held.writer.beginVoice.mockRejectedValueOnce(new Error("down"));
    await expect(held.provider.beginVoice(context, start)).rejects.toThrow(
      "down",
    );

    held.auth.getAuthenticatedUser.mockResolvedValue(null);
    expect(await held.provider.beginVoice(context, start)).toEqual({
      kind: "sessionEnded",
    });
  });
});

describe("PagesPicaMobileConversations voice sink", () => {
  const start = stub<PicaMobileVoiceStart>({ id: "upload" });

  it("stores the chunks and sends the voice message", async () => {
    const held = setup();
    held.writer.storeVoice.mockImplementation(
      async (ticket: unknown, feed: AsyncIterable<Uint8Array>) => {
        const parts: string[] = [];
        for await (const chunk of feed)
          parts.push(Buffer.from(chunk).toString());
        return { parts };
      },
    );
    const outcome = await held.provider.beginVoice(context, start);
    if (outcome.kind !== "started") throw new Error("not started");

    outcome.sink.write(Buffer.from("ab"));
    const finished = await outcome.sink.finish();

    expect(held.writer.sendVoice).toHaveBeenCalledWith(
      activeUser,
      { ticket: { id: "ticket" }, file: { parts: ["ab"] } },
      { originId: "connection" },
    );
    expect(finished).toMatchObject({
      kind: "answer",
      answer: { type: "conversation_event" },
    });
  });

  it("answers an error when the store refuses the audio", async () => {
    const held = setup();
    held.writer.storeVoice.mockRejectedValue(new ConversationError("invalid"));
    const outcome = await held.provider.beginVoice(context, start);
    if (outcome.kind !== "started") throw new Error("not started");

    expect(await outcome.sink.finish()).toMatchObject({
      answer: { payload: { id: "upload", code: "invalid" } },
    });
  });

  it("rethrows an unexpected failure of the store and logs it", async () => {
    const held = setup();
    held.writer.storeVoice.mockRejectedValue(new Error("disk"));
    const outcome = await held.provider.beginVoice(context, start);
    if (outcome.kind !== "started") throw new Error("not started");

    await expect(outcome.sink.finish()).rejects.toThrow("disk");
  });

  it("drops the audio of a cancelled upload", async () => {
    const held = setup();
    held.writer.storeVoice.mockImplementation(
      async (ticket: unknown, feed: AsyncIterable<Uint8Array>) => {
        for await (const chunk of feed) void chunk;
        return {};
      },
    );
    const outcome = await held.provider.beginVoice(context, start);
    if (outcome.kind !== "started") throw new Error("not started");

    outcome.sink.cancel();
    await expect(outcome.sink.finish()).rejects.toThrow("cancelled");
  });

  it("discards the file when the session ended before sending", async () => {
    const held = setup();
    const outcome = await held.provider.beginVoice(context, start);
    if (outcome.kind !== "started") throw new Error("not started");
    held.auth.getAuthenticatedUser.mockResolvedValue(null);

    expect(await outcome.sink.finish()).toEqual({ kind: "sessionEnded" });
    expect(held.writer.discardVoice).toHaveBeenCalledWith({ path: "file" });
  });

  it("answers an error or rethrows when sending fails", async () => {
    const held = setup();
    const outcome = await held.provider.beginVoice(context, start);
    if (outcome.kind !== "started") throw new Error("not started");

    held.writer.sendVoice.mockRejectedValueOnce(
      new ConversationError("forbidden"),
    );
    expect(await outcome.sink.finish()).toMatchObject({
      answer: { payload: { id: "upload", code: "forbidden" } },
    });

    const again = await held.provider.beginVoice(context, start);
    if (again.kind !== "started") throw new Error("not started");
    held.writer.sendVoice.mockRejectedValueOnce(new Error("down"));
    await expect(again.sink.finish()).rejects.toThrow("down");
  });
});

describe("PagesPicaMobileConversations events", () => {
  function describeEvent(
    held: Setup,
    event: Record<string, unknown>,
  ): Promise<unknown> {
    return held.provider.describe(session, stub<ConversationEvent>(event));
  }

  it("describes messages with avatar versions", async () => {
    const held = setup();
    avatars.versions.mockResolvedValue(new Map([["a", "v1"]]));

    for (const kind of ["message", "message_updated"])
      expect(
        await describeEvent(held, { kind, message: message("a") }),
      ).toMatchObject({
        type: kind,
        data: { sender: { avatarVersion: "v1" } },
      });
  });

  it("passes live answers and typing through", async () => {
    const held = setup();

    expect(
      await describeEvent(held, { kind: "answer", payload: { x: 1 } }),
    ).toEqual({ x: 1 });
    expect(
      await describeEvent(held, {
        kind: "typing",
        conversationId: "c1",
        participantId: "p",
        isTyping: true,
        recipientIds: [],
      }),
    ).toEqual({
      type: "typing",
      data: { conversationId: "c1", participantId: "p", isTyping: true },
    });
  });

  it("describes the read state and the summary of a conversation", async () => {
    const held = setup();

    expect(
      await describeEvent(held, {
        kind: "read",
        conversationId: "c1",
        upToMessageId: "m",
      }),
    ).toEqual({ type: "read", data: { conversationId: "c1" } });
    expect(
      await describeEvent(held, { kind: "conversation", conversationId: "c1" }),
    ).toMatchObject({ type: "conversation" });
  });

  it("ends the session, hides lost conversations and rethrows failures", async () => {
    const held = setup();
    const event = { kind: "conversation", conversationId: "c1" };

    held.reader.summary.mockRejectedValueOnce(
      new ConversationError("not_found"),
    );
    expect(await describeEvent(held, event)).toBeNull();

    held.reader.summary.mockRejectedValueOnce(new Error("down"));
    await expect(describeEvent(held, event)).rejects.toThrow("down");

    held.auth.getAuthenticatedUser.mockResolvedValue(null);
    expect(await describeEvent(held, event)).toBe("sessionEnded");
  });

  it("follows the committed changes", () => {
    const held = setup();
    const listener = vi.fn();

    held.provider.follow(listener);

    expect(held.subscribe).toHaveBeenCalledWith(listener);
  });
});
