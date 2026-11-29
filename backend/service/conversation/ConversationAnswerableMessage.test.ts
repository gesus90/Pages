import { expect, it } from "vitest";

import { CONVERSATION_AGENT_INTERIM_PREFIX } from "@/definition/AgentChatQuestion";
import { CONVERSATION_AGENT_SEND_PREFIX } from "@/definition/Conversation";

import {
  answerableMessage,
  isAskingMessage,
  isInterimMention,
} from "./ConversationAnswerableMessage";

import type { ConversationMessage } from "@/definition/Conversation";
import type { ConversationAttachment } from "@/definition/ConversationContent";
import type { ConversationEvent } from "./ConversationEvents";

function messageWith(
  overrides: Partial<ConversationMessage> = {},
): ConversationMessage {
  return {
    id: "m1",
    conversationId: "c1",
    clientMessageId: "client-1",
    sender: { id: "p1", kind: "human", name: "Person", color: null },
    text: "Hello",
    createdAt: "2026-01-01T00:00:00.000Z",
    mentions: [],
    attachments: [],
    links: [],
    ...overrides,
  };
}

const agentSender = {
  id: "a1",
  kind: "agent",
  name: "Agent",
  color: null,
} as const;

const attachment: ConversationAttachment = {
  id: "f1",
  name: "a.txt",
  mimeType: "text/plain",
  sizeBytes: 1,
  kind: "file",
  url: "/files/f1",
};

function sent(message: ConversationMessage): ConversationEvent {
  return { kind: "message", message, recipientIds: [] };
}

function updated(message: ConversationMessage): ConversationEvent {
  return { kind: "message_updated", message, recipientIds: [] };
}

it("recognizes an interim message that names members", () => {
  const prefix = CONVERSATION_AGENT_INTERIM_PREFIX;

  expect(
    isInterimMention(
      messageWith({ clientMessageId: `${prefix}1`, mentions: ["a2"] }),
    ),
  ).toBe(true);
  expect(isInterimMention(messageWith({ clientMessageId: `${prefix}1` }))).toBe(
    false,
  );
  expect(isInterimMention(messageWith({ mentions: ["a2"] }))).toBe(false);
});

it("asks for an answer from persons, sends and interim mentions only", () => {
  const agentMessage = messageWith({ sender: agentSender });

  expect(isAskingMessage(messageWith())).toBe(true);
  expect(
    isAskingMessage({
      ...agentMessage,
      clientMessageId: `${CONVERSATION_AGENT_SEND_PREFIX}1`,
    }),
  ).toBe(true);
  expect(
    isAskingMessage({
      ...agentMessage,
      clientMessageId: `${CONVERSATION_AGENT_INTERIM_PREFIX}1`,
      mentions: ["a2"],
    }),
  ).toBe(true);
  expect(isAskingMessage(agentMessage)).toBe(false);
});

it("returns the message of a sent event that asks", () => {
  const message = messageWith();

  expect(answerableMessage(sent(message))).toBe(message);
});

it("ignores events that carry no message", () => {
  expect(
    answerableMessage({
      kind: "conversation",
      conversationId: "c1",
      recipientIds: [],
    }),
  ).toBeNull();
});

it("ignores a text update without voice", () => {
  expect(answerableMessage(updated(messageWith()))).toBeNull();
});

it("waits for the recognized text of a voice message", () => {
  const voice = {
    mimeType: "audio/wav",
    sizeBytes: 1,
    durationMs: 1,
    transcriptionState: "pending",
  } as const;

  expect(answerableMessage(updated(messageWith({ voice })))).toBeNull();
  expect(
    answerableMessage(
      updated(messageWith({ voice: { ...voice, transcriptionState: "done" } })),
    ),
  ).not.toBeNull();
});

it("ignores notices and empty messages but keeps attachment-only ones", () => {
  expect(
    answerableMessage(sent(messageWith({ notice: "agent_failed" }))),
  ).toBeNull();
  expect(answerableMessage(sent(messageWith({ text: "  " })))).toBeNull();
  expect(
    answerableMessage(
      sent(messageWith({ text: "", attachments: [attachment] })),
    ),
  ).not.toBeNull();
});

it("ignores a message that asks nobody", () => {
  expect(
    answerableMessage(sent(messageWith({ sender: agentSender }))),
  ).toBeNull();
});
