import { expect, it, vi } from "vitest";

import { ROLE } from "@/definition/Role";

import { reopenFailedAnswer } from "./ConversationAnswerRetry";

import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type { ConversationReopenedAnswer } from "@/backend/database/repositories/conversation/ConversationRoundRepository";
import type { ConversationRecord } from "@/backend/database/repositories/conversation/ConversationRepository";
import type { ConversationAnswerRetryDependencies } from "./ConversationAnswerRetry";
import type {
  ConversationReplyJob,
  ConversationRound,
} from "./ConversationReplyTypes";

const NOW = "2026-01-01T00:00:00.000Z";

const person = {
  id: "p1",
  username: "p1",
  displayName: "P1",
  role: ROLE.EMPLOYEE,
  isActive: true,
  mustChangePassword: false,
};

const notice: StoredConversationMessage = {
  id: "n1",
  sequence: 4,
  conversationId: "c1",
  senderId: "a1",
  clientMessageId: "x",
  text: "failed",
  mentions: [],
  createdAt: NOW,
  voice: null,
  notice: "agent_failed",
};

const conversation: ConversationRecord = {
  id: "c1",
  kind: "group",
  name: "Team",
  lastActivityAt: NOW,
  isMuted: false,
  unreadCount: 0,
};

const reopened: ConversationReopenedAnswer = {
  originMessageId: "o1",
  personId: "p1",
  agentId: "a1",
  trigger: "mention",
  triggerMessageId: "t1",
  reason: "because",
};

const round: ConversationRound = {
  originMessageId: "o1",
  conversation,
  memberIds: ["p1", "a1"],
  person,
};

interface RetrySetup {
  readonly dependencies: ConversationAnswerRetryDependencies;
  readonly run: () => Promise<ConversationReplyJob | null>;
}

function setup(
  options: {
    readonly stored?: StoredConversationMessage | null;
    readonly member?: boolean;
    readonly reopened?: ConversationReopenedAnswer | null;
    readonly round?: ConversationRound | null;
  } = {},
): RetrySetup {
  const dependencies = {
    conversations: {
      findForMember: vi.fn(() =>
        Promise.resolve(options.member === false ? null : conversation),
      ),
    },
    messages: {
      findById: vi.fn(() =>
        Promise.resolve(options.stored === undefined ? notice : options.stored),
      ),
      removeFailureNotice: vi.fn(() => Promise.resolve(true)),
    },
    rounds: {
      reopenFailed: vi.fn(() =>
        Promise.resolve(
          options.reopened === undefined ? reopened : options.reopened,
        ),
      ),
      setTargetState: vi.fn(() => Promise.resolve()),
    },
    followUps: {
      restore: vi.fn(() =>
        Promise.resolve(options.round === undefined ? round : options.round),
      ),
    },
  } satisfies ConversationAnswerRetryDependencies;
  const run = (): Promise<ConversationReplyJob | null> =>
    reopenFailedAnswer(dependencies, {
      person,
      messageId: "n1",
      now: NOW,
    });
  return { dependencies, run };
}

it("hides a message that is no failure hint", async () => {
  await expect(setup({ stored: null }).run()).rejects.toMatchObject({
    code: "not_found",
  });
  await expect(
    setup({ stored: { ...notice, notice: null } }).run(),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("hides a hint of a conversation the person is no member of", async () => {
  const { dependencies, run } = setup({ member: false });

  await expect(run()).rejects.toMatchObject({ code: "not_found" });
  expect(dependencies.rounds.reopenFailed).not.toHaveBeenCalled();
});

it("returns nothing when the answer already started again", async () => {
  const { dependencies, run } = setup({ reopened: null });

  await expect(run()).resolves.toBeNull();
  expect(dependencies.followUps.restore).not.toHaveBeenCalled();
});

it("marks the answer failed again when its round cannot be restored", async () => {
  const { dependencies, run } = setup({ round: null });

  await expect(run()).resolves.toBeNull();
  expect(dependencies.rounds.setTargetState).toHaveBeenCalledWith(reopened, {
    state: "failed",
    replyMessageId: "n1",
    notice: "agent_failed",
    updatedAt: NOW,
  });
  expect(dependencies.messages.removeFailureNotice).not.toHaveBeenCalled();
});

it("removes the hint and returns the job of the original round", async () => {
  const { dependencies, run } = setup();

  await expect(run()).resolves.toEqual({
    round,
    agentId: "a1",
    trigger: "mention",
    triggerMessageId: "t1",
    reason: "because",
  });
  expect(dependencies.rounds.reopenFailed).toHaveBeenCalledWith({
    replyMessageId: "n1",
    agentId: "a1",
    now: NOW,
  });
  expect(dependencies.messages.removeFailureNotice).toHaveBeenCalledWith(
    { id: "n1", senderId: "a1" },
    { type: "conversation.changed", id: "c1" },
  );
});
