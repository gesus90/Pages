import { expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { openReplyLiveAnswer } from "./ConversationReplyLiveAnswer";

import type { LiveAnswerSink } from "./ConversationLiveAnswer";
import type { ConversationKind } from "@/definition/Conversation";
import type {
  ConversationAnswerStreamPort,
  ConversationReplyJob,
} from "./ConversationReplyTypes";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const SINK: LiveAnswerSink = {
  start: vi.fn(),
  complete: vi.fn(),
  journaled: vi.fn(),
  thought: vi.fn(),
  cancelTools: vi.fn(),
  useModel: vi.fn(),
  finish: vi.fn(),
};

function job(kind: ConversationKind): ConversationReplyJob {
  return {
    round: {
      originMessageId: "o1",
      conversation: {
        id: "c1",
        kind,
        name: "Team",
        lastActivityAt: "2026-01-01T00:00:00.000Z",
        isMuted: false,
        unreadCount: 0,
      },
      memberIds: ["u1", "u2", "a1"],
      person: {
        id: "u1",
        username: "ada",
        displayName: "Ada",
        role: "employee",
        isActive: true,
        mustChangePassword: false,
      },
    },
    agentId: "a1",
    trigger: "mention",
    triggerMessageId: "o1",
    reason: "reason",
  };
}

function stream(
  ownerOf: ConversationAnswerStreamPort["ownerOf"],
): ConversationAnswerStreamPort {
  return { open: vi.fn(() => SINK), ownerOf };
}

it("opens nothing without a stream", async () => {
  expect(await openReplyLiveAnswer({}, job("direct"), "j1")).toBeUndefined();
});

it("lets every other member read the thoughts of a direct conversation", async () => {
  const port = stream(vi.fn());

  expect(
    await openReplyLiveAnswer({ answerStream: port }, job("direct"), "j1"),
  ).toBe(SINK);
  expect(port.open).toHaveBeenCalledWith({
    agentId: "a1",
    chatKind: "conversation",
    chatId: "c1",
    recipientIds: ["u1", "u2"],
    thoughtRecipientIds: ["u1", "u2"],
    isTurnStored: false,
    job: { roundId: "o1", jobId: "j1" },
  });
  expect(port.ownerOf).not.toHaveBeenCalled();
});

it("shows the thoughts of a group only to its owner", async () => {
  const port = stream(vi.fn(async () => "u2"));
  await openReplyLiveAnswer({ answerStream: port }, job("group"), "j1");

  expect(port.open).toHaveBeenCalledWith(
    expect.objectContaining({ thoughtRecipientIds: ["u2"] }),
  );
});

it("shows the thoughts of a group to nobody without a member owner", async () => {
  const unknown = stream(vi.fn(async () => null));
  await openReplyLiveAnswer({ answerStream: unknown }, job("group"), "j1");
  const outside = stream(vi.fn(async () => "u9"));
  await openReplyLiveAnswer({ answerStream: outside }, job("group"), "j1");

  expect(unknown.open).toHaveBeenCalledWith(
    expect.objectContaining({ thoughtRecipientIds: [] }),
  );
  expect(outside.open).toHaveBeenCalledWith(
    expect.objectContaining({ thoughtRecipientIds: [] }),
  );
});

it("logs an owner lookup that fails and shows no thoughts", async () => {
  const error = new Error("down");
  const port = stream(vi.fn(async () => Promise.reject(error)));
  await openReplyLiveAnswer({ answerStream: port }, job("group"), "j1");

  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationAgentReplies",
    error,
  );
  expect(port.open).toHaveBeenCalledWith(
    expect.objectContaining({ thoughtRecipientIds: [] }),
  );
});
