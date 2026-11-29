import { expect, it, vi } from "vitest";

import { ChatAgentHistories } from "./ChatAgentHistory";

import type { User } from "@/definition/User";

vi.mock("./AgentToolCallView", () => ({
  virtualAgentAnswer: (answer: unknown, calls: unknown) => ({ answer, calls }),
}));
vi.mock("./ChatConversationView", () => ({
  isShownWithAgentChat: (message: { shown: boolean }) => message.shown,
  toVirtualMessage: (message: { id: string }) => ({ id: `w-${message.id}` }),
}));
vi.mock("./ChatDirectoryView", () => ({
  mergeByTime: (chat: unknown[], written: unknown[]) => [...chat, ...written],
}));
vi.mock("./ChatMessageQueues", () => ({
  queuedChatMessages: (queued: unknown[]) =>
    queued.map((message, index) => ({ id: `q${String(index)}`, message })),
  markQueuedMessages: (messages: unknown[], waiting: unknown) => {
    void waiting;
    return messages;
  },
  markSteeredMessages: (messages: unknown[]) => messages,
  waitingInChat: () => new Set<string>(),
}));
vi.mock("./ChatToolDetails", () => ({
  deferToolDetails: (messages: unknown[]) => messages,
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const person = doubleOf<User>({ id: "p" });
const agent = doubleOf<User>({ id: "a", isAgent: true });

interface Options {
  conversation?: unknown;
  employee?: unknown;
  working?: boolean;
  full?: boolean;
  queued?: unknown[];
}

function build(options: Options = {}): {
  histories: ChatAgentHistories;
  directBrief: ReturnType<typeof vi.fn>;
} {
  const directBrief = vi.fn(async () => "brief");
  const dependencies = {
    store: {
      conversations: () => ({
        find: async () =>
          options.conversation === undefined
            ? { sessionId: "s" }
            : options.conversation,
      }),
      employees: () => ({
        find: async () =>
          options.employee === undefined
            ? { access: "yolo" }
            : options.employee,
      }),
    },
    messages: {
      newestMessages: async () => [
        { id: "m1", role: "user", content: "hi", createdAt: "t1" },
        {
          id: "m2",
          role: "assistant",
          content: "yo",
          createdAt: "t2",
          isFromPreview: true,
        },
      ],
    },
    isWorking: async () => options.working ?? false,
    ...(options.full === true
      ? {
          toolCalls: async () => ({
            byMessage: { m2: "calls" },
            current: ["live"],
          }),
          injectedInJob: async () => new Set(["m1"]),
          waitingInJob: async () => new Set(["m2"]),
          withFiles: async (...[, , messages]: [string, string, unknown[]]) =>
            messages,
          agentSessions: { directBrief },
          queuedAgentMessages: () => options.queued ?? [],
        }
      : {}),
  };
  return {
    histories: new ChatAgentHistories(dependencies as never),
    directBrief,
  };
}

const chat = doubleOf<never>({
  messages: [
    { id: "x", shown: true },
    { id: "y", shown: false },
  ],
  summary: { id: "conv" },
});

it("reads no history of a person", async () => {
  expect(
    await build().histories.read(person, person, { withMessages: true }),
  ).toBeNull();
});

it("reads a missing chat session with or without messages", async () => {
  const { histories } = build({ conversation: null, employee: null });

  expect(await histories.read(person, agent, { withMessages: true })).toEqual({
    messages: [],
    isWorking: false,
    liveTools: [],
    accessLevel: undefined,
  });
  expect(
    await histories.read(person, agent, {
      withMessages: true,
      agentChat: chat,
    }),
  ).toMatchObject({
    messages: [{ id: "w-x" }],
  });
  const queued = build({ conversation: null, full: true, queued: ["one"] });
  expect(
    await queued.histories.read(person, agent, { withMessages: false }),
  ).toMatchObject({
    messages: [],
    isWorking: true,
  });
  expect(
    await queued.histories.read(person, agent, { withMessages: true }),
  ).toMatchObject({
    messages: [{ id: "q0" }],
  });
});

it("reads only the state of an unopened chat", async () => {
  const plain = await build({ working: true }).histories.read(person, agent, {
    withMessages: false,
  });
  const full = build({ full: true, queued: ["one"] });
  const detailed = await full.histories.read(person, agent, {
    withMessages: false,
  });

  expect(plain).toMatchObject({
    messages: [],
    isWorking: true,
    accessLevel: "yolo",
    session: undefined,
  });
  expect(detailed).toMatchObject({ isWorking: true, session: "brief" });
  expect(full.directBrief).toHaveBeenCalledWith("a", "p", {
    isWorking: true,
    waitingMessages: 2,
  });
});

it("reads the messages of an opened chat without optional services", async () => {
  const result = await build().histories.read(person, agent, {
    withMessages: true,
  });

  expect(result?.messages).toEqual([
    {
      id: "m1",
      authorId: null,
      content: "hi",
      answer: undefined,
      calls: undefined,
    },
    {
      id: "m2",
      authorId: "a",
      content: "yo",
      answer: undefined,
      calls: undefined,
      isFromPreview: true,
    },
  ]);
  expect(result?.liveTools).toEqual([]);
});

it("reads an opened chat with everything and merges written messages", async () => {
  const { histories, directBrief } = build({
    full: true,
    working: true,
    queued: ["one"],
  });

  const result = await histories.read(person, agent, {
    withMessages: true,
    agentChat: chat,
  });

  expect(result?.messages.map((message) => message.id)).toEqual([
    "m1",
    "m2",
    "w-x",
    "q0",
  ]);
  expect(result?.messages[0]).toMatchObject({ createdAt: "t1" });
  expect(result).toMatchObject({
    isWorking: true,
    liveTools: ["live"],
    session: "brief",
  });
  expect(directBrief).toHaveBeenCalled();
});
