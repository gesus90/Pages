import { expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";
import { CONVERSATION_NAME_MAXIMUM_LENGTH } from "@/definition/Conversation";

import { AgentChatService } from "./AgentChatService";

import type { AgentChatSendRequest } from "@/definition/AgentChat";
import type { User } from "@/definition/User";
import type { AgentChatServiceDependencies } from "./AgentChatService";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const agent = doubleOf<User>({
  id: "a1",
  isAgent: true,
  isActive: true,
  displayName: "Agent",
});
const human = { id: "p1", isAgent: false, displayName: "Pat" };
const otherAgent = { id: "a2", isAgent: true, displayName: "Other" };

const reachable = { canReach: vi.fn(async () => true) };
const blocked = { canReach: vi.fn(async () => false) };

function sender(id: string, kind: "human" | "agent" = "human"): unknown {
  return { id, name: id, kind };
}

function message(overrides: Record<string, unknown> = {}): never {
  return doubleOf({
    id: "m1",
    conversationId: "c1",
    sender: sender("a1", "agent"),
    text: "hi",
    createdAt: "t",
    mentions: [],
    ...overrides,
  });
}

function setup(
  users: Record<string, unknown> = { a1: agent },
  hasCreateId = true,
): {
  service: AgentChatService;
  mocks: Record<string, ReturnType<typeof vi.fn>>;
  emit: (event: unknown) => void;
} {
  let listener: (event: unknown) => void = () => undefined;
  const mocks = {
    list: vi.fn(),
    history: vi.fn(),
    summary: vi.fn(async () => ({
      id: "c1",
      kind: "direct",
      members: [{ id: "a1" }, { id: "a2" }],
    })),
    send: vi.fn(async () => message()),
    openDirect: vi.fn(async () => ({ id: "direct1" })),
    adoptGroup: vi.fn(async () => undefined),
    markRead: vi.fn(async () => undefined),
    isPaused: vi.fn(async () => false),
    requireRunning: vi.fn(async () => undefined),
    requireQuota: vi.fn(async () => undefined),
    findDirect: vi.fn(async () => null),
    findAll: vi.fn(async () => [
      { id: "g1", name: "Team", memberIds: ["p1"] },
      { id: "bad/id", name: "Odd", memberIds: [] },
    ]),
  };
  const accounts = {
    find: (id: string) => {
      const known: Record<string, unknown> = { a2: otherAgent, p1: human };
      const user = known[id];
      return user ? { user } : undefined;
    },
  };
  const dependencies: AgentChatServiceDependencies = {
    users: doubleOf({ findById: async (id: string) => users[id] ?? null }),
    groups: doubleOf({ findAll: mocks.findAll }),
    conversations: doubleOf({ findDirect: mocks.findDirect }),
    reader: doubleOf({
      list: mocks.list,
      history: mocks.history,
      summary: mocks.summary,
    }),
    service: doubleOf({
      send: mocks.send,
      openDirect: mocks.openDirect,
      adoptGroup: mocks.adoptGroup,
      markRead: mocks.markRead,
    }),
    directory: doubleOf({ read: async () => accounts }),
    guard: doubleOf({
      isPaused: mocks.isPaused,
      requireRunning: mocks.requireRunning,
      requireQuota: mocks.requireQuota,
    }),
    events: {
      subscribe: (next) => {
        listener = doubleOf(next);
        return () => undefined;
      },
    },
    ...(hasCreateId ? { createId: () => "id1" } : {}),
  };
  return {
    service: new AgentChatService(dependencies),
    mocks,
    emit: (event) => {
      listener(event);
    },
  };
}

function request(
  overrides: Record<string, unknown> = {},
): AgentChatSendRequest {
  return doubleOf({
    chatId: "c1",
    text: " hello ",
    waitForReply: false,
    timeoutSeconds: 5,
    ...overrides,
  });
}

function context(
  reachability = reachable,
  signal = new AbortController().signal,
): { reachability: typeof reachable; signal: AbortSignal } {
  return { reachability, signal };
}

it("refuses an agent that is unknown, no agent or inactive", async () => {
  for (const user of [
    undefined,
    { id: "a1", isAgent: false, isActive: true },
    { id: "a1", isAgent: true, isActive: false },
  ]) {
    const { service } = setup(user ? { a1: user } : {});
    await expect(service.list("a1", { cursor: null })).rejects.toMatchObject({
      code: "agent_unavailable",
    });
  }
});

it("lists chats with previews and the pause state of agent-ended chats", async () => {
  const { service, mocks } = setup();
  const long = "x".repeat(305);
  mocks.list?.mockResolvedValue({
    items: [
      {
        id: "c1",
        kind: "group",
        name: "G",
        members: [sender("p1")],
        lastMessage: message({ text: long, notice: "n" }),
        unreadCount: 2,
        lastActivityAt: "a",
      },
      {
        id: "c2",
        kind: "direct",
        name: "D",
        members: [],
        lastMessage: message({
          sender: sender("p1"),
          text: "short",
        }),
        unreadCount: 0,
        lastActivityAt: "b",
      },
      {
        id: "c3",
        kind: "direct",
        name: "E",
        members: [],
        lastMessage: null,
        unreadCount: 0,
        lastActivityAt: "c",
      },
    ],
    nextCursor: "next",
    totalUnread: 2,
  });
  mocks.isPaused?.mockResolvedValue(true);

  const page = await service.list("a1", { cursor: "cur" });

  expect(mocks.list).toHaveBeenCalledWith(agent, "cur");
  expect(page.nextCursor).toBe("next");
  expect(page.totalUnread).toBe(2);
  expect(page.chats.map((chat) => chat.isPaused)).toEqual([true, false, false]);
  expect(page.chats[0]?.lastMessage?.text).toBe(`${"x".repeat(300)}…`);
  expect(page.chats[0]?.lastMessage).toMatchObject({ notice: "n" });
  expect(page.chats[0]?.participants).toEqual([
    { id: "p1", name: "p1", kind: "human" },
  ]);
  expect(page.chats[1]?.lastMessage?.text).toBe("short");
  expect(page.chats[1]?.lastMessage).not.toHaveProperty("notice");
  expect(page.chats[2]?.lastMessage).toBeNull();
});

it("translates refusals of the conversations", async () => {
  const { service, mocks } = setup();

  for (const [code, expected] of [
    ["not_found", "chat_not_found"],
    ["forbidden", "forbidden_target"],
    ["invalid", "invalid_request"],
  ] as const) {
    mocks.list?.mockRejectedValueOnce(new ConversationError(code));
    await expect(service.list("a1", { cursor: null })).rejects.toMatchObject({
      code: expected,
    });
  }
  const failure = new Error("db");
  mocks.list?.mockRejectedValueOnce(failure);
  await expect(service.list("a1", { cursor: null })).rejects.toBe(failure);
});

it("reads a page and marks the newest page as read", async () => {
  const { service, mocks } = setup();
  mocks.history?.mockResolvedValue({
    conversationId: "c1",
    messages: [message({ id: "m1" }), message({ id: "m2" })],
    hasMore: true,
  });

  const page = await service.read("a1", {
    chatId: "c1",
    beforeMessageId: null,
  });

  expect(mocks.markRead).toHaveBeenCalledWith(agent, {
    conversationId: "c1",
    upToMessageId: "m2",
  });
  expect(page).toMatchObject({ chatId: "c1", hasMore: true, isPaused: false });
  expect(page.messages).toHaveLength(2);
});

it("marks nothing as read for an older page or an empty chat", async () => {
  const { service, mocks } = setup();
  mocks.history?.mockResolvedValueOnce({
    conversationId: "c1",
    messages: [message()],
    hasMore: false,
  });
  await service.read("a1", { chatId: "c1", beforeMessageId: "m9" });
  mocks.history?.mockResolvedValueOnce({
    conversationId: "c1",
    messages: [],
    hasMore: false,
  });
  await service.read("a1", { chatId: "c1", beforeMessageId: null });

  expect(mocks.markRead).not.toHaveBeenCalled();
});

it("sends to a named chat without waiting", async () => {
  const { service, mocks } = setup();

  const result = await service.send("a1", request(), context());

  expect(result).toEqual({ chatId: "c1", messageId: "m1", status: "sent" });
  expect(mocks.send).toHaveBeenCalledWith(agent, {
    conversationId: "c1",
    clientMessageId: "agent-send-id1",
    text: "hello",
  });
  expect(mocks.requireRunning).toHaveBeenCalledWith("c1");
  expect(mocks.requireQuota).toHaveBeenCalledWith("a1");
});

it("refuses an unusable text", async () => {
  const { service } = setup();

  for (const text of ["  ", "x".repeat(100_000), "api_key=abcdefgh12345"])
    await expect(
      service.send("a1", request({ text }), context()),
    ).rejects.toMatchObject({
      code: text.startsWith("api")
        ? "credentials_in_message"
        : "invalid_message",
    });
});

it("reports a paused chat", async () => {
  const { service, mocks } = setup();
  mocks.isPaused?.mockResolvedValue(true);

  const result = await service.send("a1", request(), context());

  expect(result.status).toBe("paused");
});

it("sends without waiting when the message asks no agent", async () => {
  const { service, mocks } = setup();
  mocks.summary?.mockResolvedValue({
    id: "c1",
    kind: "group",
    members: [],
  });
  mocks.send.mockResolvedValue(message({ mentions: ["p1", "a1", "unknown"] }));

  const result = await service.send(
    "a1",
    request({ waitForReply: true }),
    context(),
  );

  expect(result.status).toBe("sent");
});

it("waits for the reply of the agent that is asked", async () => {
  const { service, mocks, emit } = setup();
  const pending = service.send(
    "a1",
    request({ waitForReply: true }),
    context(),
  );
  await vi.waitFor(() => {
    expect(mocks.summary).toHaveBeenCalled();
  });

  emit({
    kind: "message",
    message: message({
      id: "r1",
      clientMessageId: "reply-m1",
      sender: sender("a2", "agent"),
    }),
  });

  expect(await pending).toMatchObject({
    status: "replied",
    reply: { id: "r1" },
  });
});

it("answers pending when no reply comes in time", async () => {
  const { service } = setup();
  const abort = new AbortController();
  const pending = service.send(
    "a1",
    request({ waitForReply: true }),
    context(reachable, abort.signal),
  );
  await vi.waitFor(() => undefined);
  abort.abort();

  expect((await pending).status).toBe("pending");
});

it("sends to a person and opens the direct chat on first use", async () => {
  const { service, mocks } = setup();

  const result = await service.send(
    "a1",
    request({ chatId: undefined, target: { type: "person", id: "p1" } }),
    context(),
  );

  expect(result.status).toBe("sent");
  expect(mocks.findDirect).toHaveBeenCalledWith("a1:p1");
  expect(mocks.openDirect).toHaveBeenCalledWith(agent, "p1");
  expect(mocks.send.mock.calls[0]?.[1]).toMatchObject({
    conversationId: "direct1",
  });
});

it("skips the reachability check for an existing direct chat", async () => {
  const { service, mocks } = setup();
  mocks.findDirect.mockResolvedValue({ id: "x" });

  await service.send(
    "a1",
    request({ chatId: undefined, target: { type: "agent", id: "a2" } }),
    context(blocked),
  );

  expect(blocked.canReach).not.toHaveBeenCalled();
});

it("refuses a person the agent may not reach", async () => {
  const { service } = setup();

  await expect(
    service.send(
      "a1",
      request({ chatId: undefined, target: { type: "person", id: "p1" } }),
      context(blocked),
    ),
  ).rejects.toMatchObject({ code: "forbidden_target" });
});

it("refuses a target that is unknown, the agent itself or of another type", async () => {
  const { service } = setup();

  for (const target of [
    { type: "person", id: "nobody" },
    { type: "agent", id: "a1" },
    { type: "agent", id: "p1" },
    { type: "person", id: "a2" },
  ])
    await expect(
      service.send("a1", request({ chatId: undefined, target }), context()),
    ).rejects.toMatchObject({ code: "invalid_request" });
});

it("refuses a request that names both or neither of chat and target", async () => {
  const { service } = setup();

  for (const overrides of [
    { target: { type: "person", id: "p1" } },
    { chatId: undefined },
  ])
    await expect(
      service.send("a1", request(overrides), context()),
    ).rejects.toMatchObject({ code: "invalid_request" });
});

it("sends to the group chat of a user group", async () => {
  const { service, mocks } = setup();

  const result = await service.send(
    "a1",
    request({ chatId: undefined, target: { type: "group", id: "g1" } }),
    context(),
  );

  expect(result.status).toBe("sent");
  expect(mocks.adoptGroup).toHaveBeenCalledWith(agent, {
    id: "usergroup-g1-a1",
    name: "Agent → Team",
    memberIds: ["p1"],
  });
  expect(mocks.send.mock.calls[0]?.[1]).toMatchObject({
    conversationId: "usergroup-g1-a1",
  });
});

it("refuses an unknown, malformed or unreachable group", async () => {
  const { service } = setup();
  const send = (id: string, reachability = reachable): Promise<unknown> =>
    service.send(
      "a1",
      request({ chatId: undefined, target: { type: "group", id } }),
      context(reachability),
    );

  await expect(send("none")).rejects.toMatchObject({
    code: "forbidden_target",
  });
  await expect(send("bad/id")).rejects.toMatchObject({
    code: "forbidden_target",
  });
  await expect(send("g1", blocked)).rejects.toMatchObject({
    code: "forbidden_target",
  });
});

it("cuts a long group chat name", async () => {
  const { service, mocks } = setup();
  mocks.findAll.mockResolvedValue([
    { id: "g1", name: "n".repeat(500), memberIds: [] },
  ]);

  await service.send(
    "a1",
    request({ chatId: undefined, target: { type: "group", id: "g1" } }),
    context(),
  );

  expect(mocks.adoptGroup).toHaveBeenCalledWith(agent, {
    id: "usergroup-g1-a1",
    name: Array.from(`Agent → ${"n".repeat(500)}`)
      .slice(0, CONVERSATION_NAME_MAXIMUM_LENGTH)
      .join(""),
    memberIds: [],
  });
});

it("stores the result of an automation once per run key", async () => {
  const { service, mocks } = setup();

  await service.postResult("a1", {
    conversationId: "c9",
    key: "run7",
    text: " done ",
  });

  expect(mocks.send).toHaveBeenCalledWith(agent, {
    conversationId: "c9",
    clientMessageId: "reply-automation:run7",
    text: "done",
  });
});

it("uses random message IDs by default", async () => {
  const { service, mocks } = setup({ a1: agent }, false);

  await service.send("a1", request(), context());

  const input: unknown = mocks.send.mock.calls[0]?.[1];
  expect(JSON.stringify(input)).toMatch(/"agent-send-[0-9a-f-]{36}"/u);
});
