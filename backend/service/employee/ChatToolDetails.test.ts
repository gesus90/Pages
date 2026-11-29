import { expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";

import {
  CHAT_TOOL_DETAILS_PATH,
  ChatToolDetails,
  deferToolDetails,
} from "./ChatToolDetails";

import type { ChatToolDetailsDependencies } from "./ChatToolDetails";
import type { User } from "@/definition/User";
import type {
  VirtualChatMessage,
  VirtualToolUse,
} from "@/definition/VirtualChat";

const person = { id: "person" } as unknown as User;

function use(overrides: Partial<VirtualToolUse>): VirtualToolUse {
  return { name: "tool", detail: "d", ...overrides };
}

function message(toolUses: VirtualToolUse[]): VirtualChatMessage {
  return { id: "m1", toolUses } as unknown as VirtualChatMessage;
}

it("keeps messages without tool calls and calls that cannot be deferred", () => {
  const plain = message([]);
  const keep = [
    use({}),
    use({ callId: "c", status: "running", input: "i" }),
    use({ callId: "c", input: "", output: "" }),
    use({ callId: "c" }),
  ];

  const [first, second] = deferToolDetails([plain, message(keep)], {
    agentId: "a",
  });

  expect(first).toBe(plain);
  expect(second?.toolUses).toEqual(keep);
});

it("defers the details of finished calls to an address", () => {
  const full = use({
    callId: "c1",
    input: "in",
    output: "out",
    status: "completed",
    durationMs: 5,
    isNative: true,
    summary: "s",
  });
  const bare = use({ callId: "c2", output: "out" });

  const [result] = deferToolDetails([message([full, bare])], {
    conversationId: "conv",
  });

  expect(result?.toolUses[0]).toEqual({
    name: "tool",
    detail: "d",
    callId: "c1",
    status: "completed",
    durationMs: 5,
    isNative: true,
    summary: "s",
    detailsUrl: `${CHAT_TOOL_DETAILS_PATH}?conversation=conv&message=m1&call=c1`,
  });
  expect(result?.toolUses[1]).toEqual({
    name: "tool",
    detail: "d",
    callId: "c2",
    detailsUrl: `${CHAT_TOOL_DETAILS_PATH}?conversation=conv&message=m1&call=c2`,
  });
  const [session] = deferToolDetails([message([bare])], { agentId: "ag" });
  expect(session?.toolUses[0]?.detailsUrl).toBe(
    `${CHAT_TOOL_DETAILS_PATH}?agent=ag&message=m1&call=c2`,
  );
});

interface Setup {
  readonly details: ChatToolDetails;
  readonly agentAnswer: ReturnType<typeof vi.fn>;
  readonly oversightAnswer: ReturnType<typeof vi.fn>;
  readonly findMessage: ReturnType<typeof vi.fn>;
}

function setup(options: {
  readonly answer?: unknown;
  readonly answerError?: Error;
  readonly hasOversight?: boolean;
  readonly conversation?: unknown;
  readonly stored?: unknown;
  readonly agent?: unknown;
  readonly calls?: unknown;
  readonly hasCalls?: boolean;
}): Setup {
  const agentAnswer = vi.fn(() =>
    options.answerError
      ? Promise.reject(options.answerError)
      : Promise.resolve(options.answer ?? null),
  );
  const oversightAnswer = vi.fn(() => Promise.resolve(options.answer ?? null));
  const findMessage = vi.fn(() => Promise.resolve(options.stored ?? null));
  const dependencies = {
    store: {
      conversations: () => ({
        find: () => Promise.resolve(options.conversation ?? null),
      }),
    },
    users: { findById: () => Promise.resolve(options.agent ?? null) },
    messages: { findMessage },
    conversations: { agentAnswer },
    ...(options.hasOversight === true
      ? { oversight: { agentAnswer: oversightAnswer } }
      : {}),
    ...(options.hasCalls === true
      ? { toolCalls: () => Promise.resolve(options.calls) }
      : {}),
  } as unknown as ChatToolDetailsDependencies;
  return {
    details: new ChatToolDetails(dependencies),
    agentAnswer,
    oversightAnswer,
    findMessage,
  };
}

const conversationQuery = {
  conversationId: "conv",
  agentId: null,
  messageId: "m1",
  callId: "c1",
};
const sessionQuery = {
  conversationId: null,
  agentId: "agent",
  messageId: "m1",
  callId: "c1",
};

const answer = {
  tools: [
    { callId: "other" },
    { callId: "c1", input: "in", output: "out", error: "bad" },
  ],
};

it("reads the details of a stored conversation answer", async () => {
  const { details } = setup({ answer });

  expect(await details.read(person, conversationQuery)).toEqual({
    input: "in",
    output: "out",
    detail: "bad",
  });
});

it("leaves out absent input and output", async () => {
  const { details } = setup({ answer: { tools: [{ callId: "c1" }] } });

  expect(await details.read(person, conversationQuery)).toEqual({ detail: "" });
});

it("answers not found for a missing call or answer", async () => {
  await expect(
    setup({}).details.read(person, conversationQuery),
  ).rejects.toMatchObject({ code: "not_found" });
  await expect(
    setup({ answer: { tools: [] } }).details.read(person, conversationQuery),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("refuses malformed queries", async () => {
  const { details } = setup({});

  for (const query of [
    { ...conversationQuery, messageId: null },
    { ...conversationQuery, callId: null },
    { ...conversationQuery, callId: "" },
    { ...conversationQuery, callId: "x".repeat(201) },
    { ...conversationQuery, conversationId: "no good" },
    { ...sessionQuery, agentId: null },
  ])
    await expect(details.read(person, query)).rejects.toMatchObject({
      code: "invalid",
    });
});

it("reads through the oversight when the person is no member", async () => {
  const { details, oversightAnswer } = setup({
    answerError: new ConversationError("not_found"),
    hasOversight: true,
    answer,
  });

  expect((await details.read(person, conversationQuery)).detail).toBe("bad");
  expect(oversightAnswer).toHaveBeenCalledOnce();
});

it("rethrows what the oversight does not handle", async () => {
  const notFound = new ConversationError("not_found");
  await expect(
    setup({ answerError: notFound }).details.read(person, conversationQuery),
  ).rejects.toBe(notFound);
  await expect(
    setup({
      answerError: new ConversationError("invalid"),
      hasOversight: true,
    }).details.read(person, conversationQuery),
  ).rejects.toMatchObject({ code: "invalid" });
  await expect(
    setup({ answerError: new Error("boom"), hasOversight: true }).details.read(
      person,
      conversationQuery,
    ),
  ).rejects.toThrow("boom");
});

it("reads the answer stored with a message of a chat session", async () => {
  const { details, findMessage } = setup({
    conversation: { sessionId: "s" },
    stored: { agentAnswer: answer },
  });

  expect((await details.read(person, sessionQuery)).input).toBe("in");
  expect(findMessage).toHaveBeenCalledWith("s", "m1");
});

it("answers not found without a conversation or message of the session", async () => {
  await expect(
    setup({}).details.read(person, sessionQuery),
  ).rejects.toMatchObject({ code: "not_found" });
  await expect(
    setup({ conversation: { sessionId: "s" } }).details.read(
      person,
      sessionQuery,
    ),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("reads the tool calls of the jobs for an answer stored without them", async () => {
  const base = {
    conversation: { sessionId: "s" },
    stored: { agentAnswer: null },
    hasCalls: true,
  };
  const calls = {
    byMessage: {
      m1: [
        { callId: "x", detail: "no" },
        { callId: "c1", detail: "yes", input: "in", output: "out" },
      ],
    },
  };

  expect(
    await setup({ ...base, agent: { isAgent: true }, calls }).details.read(
      person,
      sessionQuery,
    ),
  ).toEqual({ input: "in", output: "out", detail: "yes" });
  expect(
    await setup({
      ...base,
      agent: { isAgent: true },
      calls: { byMessage: { m1: [{ callId: "c1", detail: "y" }] } },
    }).details.read(person, sessionQuery),
  ).toEqual({ detail: "y" });
});

it("answers not found when no tool call can be read for the session", async () => {
  const base = {
    conversation: { sessionId: "s" },
    stored: { agentAnswer: null },
  };
  const cases = [
    { ...base, hasCalls: true, agent: { isAgent: false } },
    { ...base, hasCalls: true },
    { ...base, agent: { isAgent: true } },
    {
      ...base,
      hasCalls: true,
      agent: { isAgent: true },
      calls: { byMessage: {} },
    },
    {
      ...base,
      hasCalls: true,
      agent: { isAgent: true },
      calls: { byMessage: { m1: [{ callId: "x", detail: "" }] } },
    },
  ];

  for (const options of cases)
    await expect(
      setup(options).details.read(person, sessionQuery),
    ).rejects.toMatchObject({ code: "not_found" });
});
