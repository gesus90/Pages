import { expect, it, vi } from "vitest";

import { AgentChatContext, chatOfTarget } from "./AgentChatContext";

import type { AgentChatContextDependencies } from "./AgentChatContext";

import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => ({
  dream: vi.fn((text: string) => `dream:${text}`),
  parse: vi.fn((text: string) => ({
    preamble: `pre:${text}`,
    entries: [{ title: "Loaded" }],
  })),
  render: vi.fn(
    (document: { preamble: string }) => `memory:${document.preamble}`,
  ),
}));

vi.mock("./AgentDreamDocument", () => ({ activeDreamDocument: mocks.dream }));
vi.mock("./AgentMemoryDocument", () => ({
  parseMemoryDocument: mocks.parse,
  renderMemoryDocument: mocks.render,
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const person = doubleOf<User>({ id: "p" });

function messages(count: number): { id: string }[] {
  return Array.from({ length: count }, (_, index) => ({ id: `m${index}` }));
}

interface Options {
  transcript?: ReturnType<typeof messages>;
  stored?: { throughId: string; summary: string } | null;
  employee?: { memory: string; dream: string } | null;
  people?: string[];
}

function build(options: Options = {}): { context: AgentChatContext } {
  const memory = {
    share: vi.fn(async (...[, entries]: unknown[]) => entries),
    related: vi.fn(async () => [{ title: "Loaded" }, { title: "Other" }]),
  };
  const context = new AgentChatContext({
    store: doubleOf<AgentChatContextDependencies["store"]>({
      employees: () => ({
        find: async () =>
          options.employee === undefined
            ? { memory: "mem", dream: "dr" }
            : options.employee,
      }),
      chats: () => ({
        summary: async () => options.stored ?? null,
        conversationPeople: async () => options.people ?? ["x", "y"],
      }),
    }),
    messages: doubleOf<AgentChatContextDependencies["messages"]>({
      messages: async () => options.transcript ?? messages(3),
    }),
    memory: doubleOf<AgentChatContextDependencies["memory"]>(memory),
  });
  return { context };
}

it("names the chat of a target", () => {
  expect(chatOfTarget({ agentId: "a", person, conversationId: "c" })).toEqual({
    kind: "conversation",
    conversationId: "c",
  });
  expect(chatOfTarget({ agentId: "a", person })).toEqual({
    kind: "person",
    personId: "p",
  });
  expect(chatOfTarget({ agentId: "a", person: null })).toBeNull();
});

it("gives a run without a chat an empty context", async () => {
  const result = await build().context.forJob(
    { agent: { id: "a" }, person, purpose: doubleOf<"chat">("dream") },
    { sessionId: "s", message: "m" },
  );

  expect(result).toEqual({
    audience: { agentId: "a", chat: null, people: [] },
    memory: "",
    dream: "",
    related: [],
    history: [],
    summary: null,
    isChat: false,
  });
});

it("reads the audience of a direct chat and of a conversation", async () => {
  const { context } = build();

  expect((await context.audience({ agentId: "a", person })).people).toEqual([
    "p",
  ]);
  expect(
    (await context.audience({ agentId: "a", person, conversationId: "c" }))
      .people,
  ).toEqual(["x", "y"]);
});

it("briefs a direct chat without a summary", async () => {
  const { context } = build();

  const result = await context.forJob(
    { agent: { id: "a" }, person, purpose: "chat" },
    { sessionId: "s", message: "m" },
  );

  expect(result.isChat).toBe(true);
  expect(result.memory).toBe("memory:pre:mem");
  expect(result.dream).toBe("dream:dr");
  expect(result.related).toEqual([{ title: "Other" }]);
  expect(result.history).toHaveLength(3);
  expect(result.summary).toBeNull();
});

it("uses the conversation of a conversation job and hides free text from groups", async () => {
  const { context } = build({ employee: null });

  const withConversation = await context.forJob(
    {
      agent: { id: "a" },
      person,
      purpose: "conversation",
      conversationId: "c",
    },
    { sessionId: "s", message: "m" },
  );
  const without = await context.forJob(
    { agent: { id: "a" }, person, purpose: "conversation" },
    { sessionId: "s", message: "m" },
  );

  expect(withConversation.memory).toBe("memory:");
  expect(withConversation.audience.chat).toEqual({
    kind: "conversation",
    conversationId: "c",
  });
  expect(without.audience.chat).toEqual({ kind: "person", personId: "p" });
});

it("keeps at least the recent messages behind a summary", async () => {
  const { context } = build({
    transcript: messages(30),
    stored: { throughId: "m25", summary: "sum" },
  });

  const result = await context.brief(
    { agentId: "a", person },
    { sessionId: "s", message: "m" },
  );

  expect(result.history).toHaveLength(10);
  expect(result.summary).toBe("sum");
});

it("starts after the summary when few messages are covered", async () => {
  const { context } = build({
    transcript: messages(30),
    stored: { throughId: "m3", summary: "sum" },
  });

  const result = await context.brief(
    { agentId: "a", person },
    { sessionId: "s", message: "m" },
  );

  expect(result.history).toHaveLength(26);
});

it("drops a summary of a stale boundary", async () => {
  const { context } = build({ stored: { throughId: "gone", summary: "sum" } });

  const result = await context.brief(
    { agentId: "a", person },
    { sessionId: "s", message: "m" },
  );

  expect(result.summary).toBeNull();
  expect(result.history).toHaveLength(3);
});

it("treats an empty summary as a renewed session", async () => {
  const { context } = build({ stored: { throughId: "m0", summary: "" } });

  const result = await context.brief(
    { agentId: "a", person },
    { sessionId: "s", message: "m" },
  );

  expect(result.summary).toBeNull();
  expect(result.history).toEqual([{ id: "m1" }, { id: "m2" }]);
});
