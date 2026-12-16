import { describe, expect, it, vi } from "vitest";

import { PagesPicaMobileConversations } from "./PagesPicaMobileConversations";

import type { ConversationEvent } from "@/backend/service/conversation/ConversationEvents";
import type {
  PicaMobileConversationContext,
  PicaMobileConversationQuery,
} from "./PicaMobileConversationsProvider";
import type { PicaMobileConversationServices } from "./PagesPicaMobileConversations";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("../PicaMobileAvatars", () => ({
  PicaMobileAvatars: class {
    public versions = async (): Promise<ReadonlyMap<string, string>> =>
      new Map();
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

type Mocks = Record<string, ReturnType<typeof vi.fn>>;

interface Setup {
  readonly provider: PagesPicaMobileConversations;
  readonly reader: Mocks;
  readonly questions: Mocks;
  readonly directory: Mocks;
  readonly auth: Mocks;
}

function setup(): Setup {
  const reader: Mocks = {
    summary: vi.fn(async () => ({ id: "c1", members: [] })),
    message: vi.fn(),
    agentAnswer: vi.fn(async () => null),
  };
  const questions: Mocks = {
    answer: vi.fn(),
    views: vi.fn(async () => new Map()),
  };
  const directory: Mocks = { read: vi.fn() };
  const auth: Mocks = {
    getAuthenticatedUser: vi.fn(async () => activeUser),
  };
  const services = stub<PicaMobileConversationServices>({
    authService: auth,
    conversationReader: reader,
    userService: {},
    agentReplies: {
      retry: vi.fn(async () => true),
      stop: vi.fn(async () => true),
    },
    agentQuestions: questions,
    agentDirectory: directory,
  });

  return {
    provider: new PagesPicaMobileConversations({
      resolveServices: async () => services,
      events: { subscribe: () => () => undefined },
    }),
    reader,
    questions,
    directory,
    auth,
  };
}

function query(
  type: string,
  payload: Record<string, unknown> = {},
): PicaMobileConversationQuery {
  return stub<PicaMobileConversationQuery>({ type, requestId: "r", payload });
}

describe("PagesPicaMobileConversations agent controls", () => {
  function answerOf(outcome: unknown): unknown {
    return (outcome as { answer: unknown }).answer;
  }

  it("retries, stops and answers with the web services", async () => {
    const held = setup();
    held.questions.answer.mockResolvedValue({ id: "q1" });

    const retried = await held.provider.answer(
      context,
      query("conversation_retry", { messageId: "m1" }),
    );
    const stopped = await held.provider.answer(
      context,
      query("conversation_stop", { conversationId: "c1", agentId: "a" }),
    );
    const answered = await held.provider.answer(
      context,
      query("conversation_question_answer", { questionId: "q1" }),
    );
    const streaming = await held.provider.answer(
      context,
      query("conversation_stream_start"),
    );

    expect(answerOf(retried)).toEqual({
      type: "conversation_retried",
      payload: { messageId: "m1", isStarted: true },
    });
    expect(answerOf(stopped)).toEqual({
      type: "conversation_stopped",
      payload: { conversationId: "c1", agentId: "a", isStopped: true },
    });
    expect(answerOf(answered)).toEqual({
      type: "conversation_question",
      payload: { question: { id: "q1" } },
    });
    expect(held.questions.answer).toHaveBeenCalledWith(
      activeUser,
      { questionId: "q1" },
      { originId: "connection" },
    );
    expect(answerOf(streaming)).toEqual({
      type: "conversation_event",
      payload: { type: "answer_sync_complete", data: {} },
    });
  });

  it("answers the mention directory of a conversation", async () => {
    const held = setup();
    held.directory.read.mockResolvedValue({
      find: () => undefined,
      mentionsFor: () => ({ selfId: "user", aliases: [], members: [] }),
    });

    const outcome = await held.provider.answer(
      context,
      query("conversation_mentions", { conversationId: "c1" }),
    );

    expect(answerOf(outcome)).toMatchObject({
      type: "conversation_mention_directory",
      payload: { conversationId: "c1", selfId: "user" },
    });
  });
});

describe("PagesPicaMobileConversations agent events", () => {
  const agentMessage = {
    id: "m1",
    conversationId: "c1",
    sender: { id: "bot", kind: "agent" },
  };
  const stored = { answerId: "x", durationMs: 5, tools: [] };

  it("adds the answer details to the message of an agent", async () => {
    const held = setup();
    held.reader.agentAnswer.mockResolvedValue(stored);

    const payload = await held.provider.describe(
      session,
      stub<ConversationEvent>({ kind: "message", message: agentMessage }),
    );

    expect(payload).toEqual({
      type: "message",
      data: { ...agentMessage, agentAnswer: stored },
    });
  });

  it("ends the session before it reads the answer of an agent", async () => {
    const held = setup();
    held.auth.getAuthenticatedUser.mockResolvedValue(null);

    const payload = await held.provider.describe(
      session,
      stub<ConversationEvent>({ kind: "message", message: agentMessage }),
    );

    expect(payload).toBe("sessionEnded");
    expect(held.reader.agentAnswer).not.toHaveBeenCalled();
  });

  it("sends the message whose question card changed", async () => {
    const held = setup();
    held.reader.message.mockResolvedValue(agentMessage);
    held.questions.views.mockResolvedValue(new Map([["m1", { id: "q" }]]));

    const payload = await held.provider.describe(
      session,
      stub<ConversationEvent>({ kind: "question", messageId: "m1" }),
    );

    expect(payload).toMatchObject({
      type: "message_updated",
      data: { id: "m1", question: { id: "q" } },
    });
  });
});
