import { expect, it, vi } from "vitest";

import { ConversationRoundRepository } from "@/backend/database/repositories/conversation/ConversationRoundRepository";

import { replyContextMessageIds } from "./ConversationResumeContext";

import type { MockInstance } from "vitest";
import type { ConversationFollowUpRepository } from "@/backend/database/repositories/conversation/ConversationFollowUpRepository";
import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type { ConversationReplyContextDependencies } from "./ConversationResumeContext";

const ROUND = { conversationId: "c1", originMessageId: "o1" };

function message(
  id: string,
  senderId: string,
  notice: StoredConversationMessage["notice"] = null,
): StoredConversationMessage {
  return {
    id,
    sequence: 1,
    conversationId: "c1",
    senderId,
    clientMessageId: id,
    text: id,
    mentions: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    voice: null,
    notice,
  };
}

function dependencies(history: readonly StoredConversationMessage[]): {
  readonly stores: ConversationReplyContextDependencies;
  readonly context: MockInstance<ConversationFollowUpRepository["context"]>;
} {
  const rounds = new ConversationRoundRepository({
    query: vi.fn(async () => []),
    execute: vi.fn(async () => undefined),
    transaction: vi.fn(async () => {
      throw new Error("The database is not used.");
    }),
  });
  const context = vi
    .spyOn(rounds.followUps, "context")
    .mockResolvedValue(["f1", "f2"]);
  return {
    stores: { messages: { history: vi.fn(async () => [...history]) }, rounds },
    context,
  };
}

it("reads the round replies of a follow-up", async () => {
  const { stores, context } = dependencies([]);

  expect(
    await replyContextMessageIds(stores, ROUND, {
      agentId: "a1",
      triggerMessageId: "q1",
      isFollowUp: true,
    }),
  ).toEqual(["f1", "f2"]);
  expect(context).toHaveBeenCalledWith("o1", "q1");
});

it("reads only the history for an answer that resumes nothing", async () => {
  const { stores } = dependencies([]);
  const request = { agentId: "a1", triggerMessageId: "t1" };

  expect(await replyContextMessageIds(stores, ROUND, request)).toBeUndefined();
  expect(
    await replyContextMessageIds(stores, ROUND, {
      ...request,
      handoff: "pending",
    }),
  ).toBeUndefined();
});

it("collects the messages since the last one of the agent, oldest first", async () => {
  const { stores } = dependencies([
    message("m4", "u1"),
    message("m3", "u2", "agent_failed"),
    message("m2", "u2"),
    message("m1", "a1"),
    message("m0", "u1"),
  ]);

  expect(
    await replyContextMessageIds(stores, ROUND, {
      agentId: "a1",
      triggerMessageId: "t1",
      handoff: "paused",
    }),
  ).toEqual(["m2", "m4"]);
});

it("collects the whole history when the agent never wrote", async () => {
  const { stores } = dependencies([message("m2", "u1"), message("m1", "u1")]);

  expect(
    await replyContextMessageIds(stores, ROUND, {
      agentId: "a1",
      triggerMessageId: "t1",
      handoff: "paused",
    }),
  ).toEqual(["m1", "m2"]);
});
