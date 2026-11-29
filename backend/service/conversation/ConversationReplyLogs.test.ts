import { expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";

import {
  logPausedHandoff,
  logPausedInterim,
  logRoundLimit,
  logStartFailure,
  logUnanswerable,
} from "./ConversationReplyLogs";

import type { ConversationMessage } from "@/definition/Conversation";
import type { ConversationRound } from "./ConversationReplyTypes";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));

const MESSAGE: ConversationMessage = {
  id: "m1",
  conversationId: "c1",
  clientMessageId: "client",
  sender: { id: "u1", kind: "human", name: "Ada", color: null },
  text: "secret text",
  createdAt: "2026-01-01T00:00:00.000Z",
  mentions: [],
  attachments: [],
  links: [],
};

function lastEvent(): Parameters<typeof logEvent>[0] {
  const event = vi.mocked(logEvent).mock.calls.at(-1)?.[0];
  if (!event) throw new Error("No event was logged.");
  return event;
}

it("logs a paused hand-over without text", () => {
  logPausedHandoff(
    {
      triggerMessageId: "t1",
      agentId: "a1",
      originMessageId: "o1",
      conversationId: "c1",
      requestedBy: null,
      reason: "private reason",
    },
    "restart",
  );

  expect(lastEvent()).toMatchObject({
    level: "info",
    event: "conversation.agent_reply.paused",
    metadata: {
      conversationId: "c1",
      agentId: "a1",
      triggerMessageId: "t1",
      reason: "restart",
    },
  });
});

it("logs a paused interim message", () => {
  logPausedInterim(MESSAGE);

  expect(lastEvent().metadata).toEqual({
    conversationId: "c1",
    messageId: "m1",
    reason: "agent_streak",
  });
});

it("logs the round limit", () => {
  const round: ConversationRound = {
    originMessageId: "o1",
    conversation: {
      id: "c1",
      kind: "group",
      name: "Team",
      lastActivityAt: "2026-01-01T00:00:00.000Z",
      isMuted: false,
      unreadCount: 0,
    },
    memberIds: ["u1", "a1"],
    person: {
      id: "u1",
      username: "ada",
      displayName: "Ada",
      role: "employee",
      isActive: true,
      mustChangePassword: false,
    },
  };
  logRoundLimit(round, "a1");

  expect(lastEvent()).toMatchObject({
    event: "conversation.agent_reply.limit",
    metadata: { conversationId: "c1", agentId: "a1" },
  });
});

it("logs a start failure with the error but not the text", () => {
  const error = new Error("boom");
  logStartFailure(MESSAGE, error);

  const event = lastEvent();
  expect(event).toMatchObject({ level: "error", error });
  expect(JSON.stringify(event)).not.toContain("secret text");
});

it("logs an unanswerable message", () => {
  logUnanswerable(MESSAGE, "no_sender");

  expect(lastEvent()).toMatchObject({
    level: "warn",
    metadata: { messageId: "m1", reason: "no_sender" },
  });
});
