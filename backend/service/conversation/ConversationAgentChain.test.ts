import { expect, it, vi } from "vitest";

import { ROLE } from "@/definition/Role";
import { CONVERSATION_DECISION_LIMITS } from "@/definition/ConversationDecision";

import { isAgentChainPaused } from "./ConversationAgentChain";
import { ConversationAccounts } from "./ConversationDirectory";

import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type { ConversationMessageRepository } from "@/backend/database/repositories/conversation/ConversationMessageRepository";

const accounts = new ConversationAccounts(
  new Map(
    [
      ["agent", true],
      ["person", false],
    ].map(([id, isAgent]) => [
      String(id),
      {
        user: {
          id: String(id),
          username: String(id),
          displayName: String(id),
          role: ROLE.EMPLOYEE,
          isActive: true,
          mustChangePassword: false,
          isAgent: isAgent === true,
        },
        participant: {
          id: String(id),
          kind: isAgent === true ? ("agent" as const) : ("human" as const),
          name: String(id),
          color: null,
        },
        role: "",
        isAvailable: true,
      },
    ]),
  ),
);

function messageFrom(senderId: string): StoredConversationMessage {
  return {
    id: `m-${senderId}`,
    sequence: 1,
    conversationId: "c1",
    senderId,
    clientMessageId: "x",
    text: "",
    mentions: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    voice: null,
    notice: null,
  };
}

function messagesOf(
  senders: readonly string[],
): Pick<ConversationMessageRepository, "history"> {
  return {
    history: vi.fn(() => Promise.resolve(senders.map(messageFrom))),
  };
}

const streak = CONVERSATION_DECISION_LIMITS.agentStreak;

it("pauses when the newest messages are all of agents", async () => {
  const messages = messagesOf(Array.from({ length: streak }, () => "agent"));

  await expect(isAgentChainPaused(messages, accounts, "c1")).resolves.toBe(
    true,
  );
  expect(messages.history).toHaveBeenCalledWith("c1", null, streak);
});

it("does not pause for a message of a person in the streak", async () => {
  const senders = Array.from({ length: streak }, () => "agent");
  senders[3] = "person";

  await expect(
    isAgentChainPaused(messagesOf(senders), accounts, "c1"),
  ).resolves.toBe(false);
});

it("does not pause for a short history or an unknown sender", async () => {
  await expect(
    isAgentChainPaused(messagesOf(["agent"]), accounts, "c1"),
  ).resolves.toBe(false);
  await expect(
    isAgentChainPaused(
      messagesOf(Array.from({ length: streak }, () => "ghost")),
      accounts,
      "c1",
    ),
  ).resolves.toBe(false);
});
