import { beforeEach, expect, it, vi } from "vitest";

import { ConversationRoundRepository } from "@/backend/database/repositories/conversation/ConversationRoundRepository";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";
import { CONVERSATION_AGENT_INTERIM_PREFIX } from "@/definition/AgentChatQuestion";
import { CONVERSATION_NO_RULE_OVERRIDES } from "@/definition/ConversationDecision";
import { ROLE } from "@/definition/Role";

import { isAgentChainPaused } from "./ConversationAgentChain";
import { ConversationAgentReplies } from "./ConversationAgentReplies";
import { reopenFailedAnswer } from "./ConversationAnswerRetry";
import { ConversationAccounts } from "./ConversationDirectory";
import {
  logPausedHandoff,
  logPausedInterim,
  logStartFailure,
  logUnanswerable,
} from "./ConversationReplyLogs";
import { replyContextMessageIds } from "./ConversationResumeContext";

import type { ConversationRecord } from "@/backend/database/repositories/conversation/ConversationRepository";
import type { ConversationMessage } from "@/definition/Conversation";
import type { ConversationReplySettings } from "@/definition/ConversationDecision";
import type { User } from "@/definition/User";
import type { ConversationAgentRepliesDependencies } from "./ConversationAgentReplies";
import type { ConversationEvent } from "./ConversationEvents";
import type { ConversationReplyJob } from "./ConversationReplyTypes";
import type { ConversationRound } from "./ConversationReplyRunner";

const doubles = vi.hoisted(() => ({
  runner: {
    workingJobs: vi.fn(),
    queuedMessages: vi.fn(),
    steeredMessages: vi.fn(),
    queuedFor: vi.fn(),
    stop: vi.fn(),
    workingAgentIds: vi.fn(),
    holdUntilIdle: vi.fn(),
    run: vi.fn(),
  },
  followUps: {
    stop: vi.fn(),
    recover: vi.fn(),
    resume: vi.fn(),
    restore: vi.fn(),
    observe: vi.fn(),
  },
  startFollowUp: { starts: new Array<unknown>() },
}));

vi.mock("./ConversationReplyRunner", () => ({
  ConversationReplyRunner: vi.fn(function constructRunner() {
    return doubles.runner;
  }),
}));
vi.mock("./ConversationRoundFollowUps", () => ({
  ConversationRoundFollowUps: vi.fn(function constructFollowUps(
    ignored: unknown,
    start: unknown,
  ) {
    doubles.startFollowUp.starts.push(start);
    return doubles.followUps;
  }),
}));
vi.mock("./ConversationReplyLogs", () => ({
  logPausedHandoff: vi.fn(),
  logPausedInterim: vi.fn(),
  logRoundLimit: vi.fn(),
  logStartFailure: vi.fn(),
  logUnanswerable: vi.fn(),
}));
vi.mock("./ConversationResumeContext", () => ({
  replyContextMessageIds: vi.fn(),
}));
vi.mock("./ConversationAgentChain", () => ({ isAgentChainPaused: vi.fn() }));
vi.mock("./ConversationAnswerRetry", () => ({ reopenFailedAnswer: vi.fn() }));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: vi.fn(
    (origin: string, work: () => Promise<unknown>) => work(),
  ),
}));

const NOW = new Date("2026-01-01T00:00:00.000Z");

function userOf(id: string, isAgent = false): User {
  return {
    id,
    username: id,
    displayName: id,
    role: ROLE.EMPLOYEE,
    isActive: true,
    mustChangePassword: false,
    isAgent,
  };
}

const accounts = new ConversationAccounts(
  new Map(
    ["alice", "bob", "agent1", "agent2", "agent3"].map((id) => {
      const user = userOf(id, id.startsWith("agent"));
      return [
        id,
        {
          user,
          participant: {
            id,
            kind:
              user.isAgent === true ? ("agent" as const) : ("human" as const),
            name: id,
            color: null,
          },
          role: "",
          isAvailable: true,
        },
      ];
    }),
  ),
);

const group: ConversationRecord = {
  id: "c1",
  kind: "group",
  name: "Team",
  lastActivityAt: NOW.toISOString(),
  isMuted: false,
  unreadCount: 0,
};
const direct: ConversationRecord = { ...group, kind: "direct" };
const members = ["alice", "bob", "agent1", "agent2"];

function settingsOf(mode: "mentions" | "decision"): ConversationReplySettings {
  return {
    conversationId: "c1",
    mode,
    overrides: CONVERSATION_NO_RULE_OVERRIDES,
  };
}

function messageOf(
  overrides: Partial<ConversationMessage> = {},
): ConversationMessage {
  const senderId = overrides.sender?.id ?? "alice";
  return {
    id: "m1",
    conversationId: "c1",
    clientMessageId: "client-1",
    sender: accounts.participant(senderId),
    text: "hello",
    createdAt: NOW.toISOString(),
    mentions: [],
    attachments: [],
    links: [],
    ...overrides,
  };
}

function agentMessage(
  prefix: string,
  overrides: Partial<ConversationMessage> = {},
): ConversationMessage {
  return messageOf({
    sender: accounts.participant("agent1"),
    clientMessageId: `${prefix}x`,
    ...overrides,
  });
}

function roundOf(record: ConversationRecord = group): ConversationRound {
  return {
    originMessageId: "m1",
    conversation: record,
    memberIds: members,
    person: userOf("alice"),
  };
}

const database = { query: vi.fn(), execute: vi.fn(), transaction: vi.fn() };
const rounds = new ConversationRoundRepository(database);
let claim = vi.spyOn(rounds, "claim");
let interruptStale = vi.spyOn(rounds, "interruptStale");
let pauseUnstarted = vi.spyOn(rounds.handoffs, "pauseUnstarted");
let pausedHandoffs = vi.spyOn(rounds.handoffs, "paused");
let requestHandoffs = vi.spyOn(rounds.handoffs, "request");

const dependencies = {
  conversations: { findForMember: vi.fn(), memberIds: vi.fn() },
  messages: {
    find: vi.fn(),
    findById: vi.fn(),
    history: vi.fn(),
    insert: vi.fn(),
    contextCount: vi.fn(),
    removeFailureNotice: vi.fn(),
  },
  directory: { read: vi.fn() },
  runner: { answer: vi.fn(), cancelTool: vi.fn() },
  contexts: { promptContext: vi.fn() },
  replySettings: { find: vi.fn() },
  decisions: { decide: vi.fn(), recordMention: vi.fn() },
  events: { subscribe: vi.fn(), publish: vi.fn() },
  publisher: { publish: vi.fn() },
  guard: { isPaused: vi.fn() },
  agentFiles: { select: vi.fn(), open: vi.fn() },
  attachments: {
    stage: vi.fn(),
    bind: vi.fn(),
    release: vi.fn(),
    open: vi.fn(),
  },
  content: { describe: vi.fn() },
  now: () => NOW,
};

function repliesOf(
  overrides: Partial<ConversationAgentRepliesDependencies> = {},
): ConversationAgentReplies {
  return new ConversationAgentReplies({
    ...dependencies,
    rounds,
    ...overrides,
  });
}

function flush(): Promise<void> {
  return vi.waitFor(() => {
    expect(doubles.runner.run).toHaveBeenCalled();
  });
}

beforeEach(() => {
  claim = vi.spyOn(rounds, "claim");
  interruptStale = vi.spyOn(rounds, "interruptStale");
  pauseUnstarted = vi.spyOn(rounds.handoffs, "pauseUnstarted");
  pausedHandoffs = vi.spyOn(rounds.handoffs, "paused");
  requestHandoffs = vi.spyOn(rounds.handoffs, "request");
  dependencies.directory.read.mockResolvedValue(accounts);
  dependencies.conversations.findForMember.mockResolvedValue(group);
  dependencies.replySettings.find.mockResolvedValue(settingsOf("mentions"));
  dependencies.guard.isPaused.mockResolvedValue(false);
  doubles.runner.workingAgentIds.mockReturnValue([]);
  doubles.runner.run.mockResolvedValue(null);
  doubles.followUps.resume.mockResolvedValue(undefined);
  doubles.followUps.observe.mockResolvedValue(new Set());
  claim.mockResolvedValue("claimed");
  pausedHandoffs.mockResolvedValue([]);
  requestHandoffs.mockResolvedValue([]);
  vi.mocked(isAgentChainPaused).mockResolvedValue(false);
  vi.mocked(replyContextMessageIds).mockResolvedValue(undefined);
});

it("delegates the working state to the reply runner", () => {
  const replies = repliesOf();
  const jobs = new Map();
  doubles.runner.workingJobs.mockReturnValue(jobs);
  doubles.runner.queuedMessages.mockReturnValue(jobs);
  doubles.runner.steeredMessages.mockReturnValue(jobs);
  doubles.runner.queuedFor.mockReturnValue(3);

  expect(replies.workingJobs("c1")).toBe(jobs);
  expect(replies.queuedMessages("c1")).toBe(jobs);
  expect(replies.steeredMessages("c1")).toBe(jobs);
  expect(replies.queuedFor("c1", "agent1")).toBe(3);
});

it("follows events until it is stopped", () => {
  const unsubscribe = vi.fn();
  dependencies.events.subscribe.mockReturnValue(unsubscribe);

  repliesOf().start()();

  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(doubles.followUps.stop).toHaveBeenCalledOnce();
});

function subscribed(): (event: ConversationEvent) => void {
  dependencies.events.subscribe.mockReturnValue(vi.fn());
  repliesOf().start();
  const listener: unknown = dependencies.events.subscribe.mock.calls[0]?.[0];
  if (typeof listener !== "function") throw new Error("no listener");
  return (event) => {
    listener(event);
  };
}

it("answers a message event with its delivery", async () => {
  const receive = subscribed();
  doubles.runner.workingAgentIds.mockReturnValue(["agent2"]);

  receive({
    kind: "message",
    message: messageOf(),
    recipientIds: members,
    delivery: "steer",
  });
  await flush();

  expect(doubles.runner.run).toHaveBeenCalledWith(
    expect.objectContaining({ agentId: "agent2", delivery: "steer" }),
  );
});

it("answers an updated voice message without a delivery", async () => {
  const receive = subscribed();
  const voice = {
    durationMs: 1,
    transcriptionState: "done" as const,
    mimeType: "audio/wav",
    sizeBytes: 1,
  };
  dependencies.conversations.findForMember.mockResolvedValue(direct);

  receive({
    kind: "message_updated",
    message: messageOf({ voice }),
    recipientIds: ["alice", "agent1"],
  });
  await flush();

  expect(doubles.runner.run).toHaveBeenCalledWith(
    expect.objectContaining({ agentId: "agent1", trigger: "direct" }),
  );
});

it("ignores events that ask for no answer", () => {
  const receive = subscribed();

  receive({
    kind: "conversation",
    conversationId: "c1",
    recipientIds: members,
  });

  expect(dependencies.directory.read).not.toHaveBeenCalled();
});

it("logs a start failure of a followed message", async () => {
  const receive = subscribed();
  const failure = new Error("down");
  dependencies.directory.read.mockRejectedValue(failure);
  const message = messageOf();

  receive({ kind: "message", message, recipientIds: members });

  await vi.waitFor(() => {
    expect(logStartFailure).toHaveBeenCalledWith(message, failure);
  });
});

it("pauses unstarted hand-overs and counts interrupted answers on recovery", async () => {
  const handoff = {
    triggerMessageId: "m1",
    agentId: "agent1",
    originMessageId: "m1",
    conversationId: "c1",
    requestedBy: null,
    reason: "",
  };
  pauseUnstarted.mockResolvedValue([handoff]);
  interruptStale.mockResolvedValue(2);

  await repliesOf().recover(NOW);

  expect(logPausedHandoff).toHaveBeenCalledWith(handoff, "restart");
  expect(doubles.followUps.recover).toHaveBeenCalledOnce();
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({ metadata: { count: 2 } }),
  );
});

it("stays quiet on recovery when nothing was interrupted", async () => {
  pauseUnstarted.mockResolvedValue([]);
  interruptStale.mockResolvedValue(0);

  await repliesOf().recover(NOW);

  expect(logEvent).not.toHaveBeenCalled();
});

it("stops an answer only in a conversation of the person", async () => {
  doubles.runner.stop.mockReturnValue(true);

  expect(await repliesOf().stop(userOf("alice"), "c1", "agent1")).toBe(true);

  dependencies.conversations.findForMember.mockResolvedValue(null);
  await expect(
    repliesOf().stop(userOf("alice"), "c1", "agent1"),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("cancels a tool of an answer through the agent runner", async () => {
  dependencies.runner.cancelTool.mockResolvedValue(true);

  expect(await repliesOf().cancelTool(userOf("alice"), "c1", "agent1")).toBe(
    true,
  );
  expect(dependencies.runner.cancelTool).toHaveBeenCalledWith("agent1", "c1");
});

it("reports no cancelled tool for a runner that cannot cancel", async () => {
  const replies = repliesOf({ runner: { answer: vi.fn() } });

  expect(await replies.cancelTool(userOf("alice"), "c1", "agent1")).toBe(false);

  dependencies.conversations.findForMember.mockResolvedValue(null);
  await expect(
    replies.cancelTool(userOf("alice"), "c1", "agent1"),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("does not retry an answer that already started again", async () => {
  vi.mocked(reopenFailedAnswer).mockResolvedValue(null);

  expect(await repliesOf().retry(userOf("alice"), "m9")).toBe(false);
  expect(doubles.runner.run).not.toHaveBeenCalled();
});

function jobOf(record: ConversationRecord): ConversationReplyJob {
  return {
    round: roundOf(record),
    agentId: "agent1",
    trigger: "mention",
    triggerMessageId: "m1",
    reason: "",
  };
}

it("retries a failed group answer and hands its mentions over", async () => {
  vi.mocked(reopenFailedAnswer).mockResolvedValue(jobOf(group));
  doubles.runner.run.mockResolvedValue(agentMessage("answer-"));

  expect(await repliesOf().retry(userOf("alice"), "m9")).toBe(true);

  await vi.waitFor(() => {
    expect(isAgentChainPaused).toHaveBeenCalled();
  });
});

it("retries answers of a direct conversation and of no text without a hand-over", async () => {
  vi.mocked(reopenFailedAnswer).mockResolvedValue(jobOf(direct));
  doubles.runner.run.mockResolvedValue(agentMessage("answer-"));
  await repliesOf().retry(userOf("alice"), "m9");
  await flush();

  vi.mocked(reopenFailedAnswer).mockResolvedValue(jobOf(group));
  doubles.runner.run.mockResolvedValue(null);
  await repliesOf().retry(userOf("alice"), "m9");
  await vi.waitFor(() => {
    expect(doubles.runner.run).toHaveBeenCalledTimes(2);
  });

  expect(isAgentChainPaused).not.toHaveBeenCalled();
});

it("logs a failed retry run", async () => {
  const failure = new Error("boom");
  vi.mocked(reopenFailedAnswer).mockResolvedValue(jobOf(group));
  doubles.runner.run.mockRejectedValue(failure);

  await repliesOf().retry(userOf("alice"), "m9");

  await vi.waitFor(() => {
    expect(logCaughtError).toHaveBeenCalledWith(
      "ConversationAgentReplies",
      failure,
    );
  });
});

it("ignores a message that asks for no answer", async () => {
  await repliesOf().answer(
    messageOf({ sender: accounts.participant("agent1"), clientMessageId: "z" }),
    members,
  );

  expect(dependencies.directory.read).not.toHaveBeenCalled();
});

it("logs a message of an unknown sender or of a non-member", async () => {
  const stranger = {
    id: "ghost",
    kind: "human" as const,
    name: "g",
    color: null,
  };
  await repliesOf().answer(messageOf({ sender: stranger }), members);
  expect(logUnanswerable).toHaveBeenLastCalledWith(
    expect.anything(),
    "no_sender",
  );

  dependencies.conversations.findForMember.mockResolvedValue(null);
  await repliesOf().answer(messageOf(), members);
  expect(logUnanswerable).toHaveBeenLastCalledWith(
    expect.anything(),
    "no_membership",
  );
  expect(doubles.runner.run).not.toHaveBeenCalled();
});

it("lets an interim message ask nobody in a direct conversation", async () => {
  dependencies.conversations.findForMember.mockResolvedValue(direct);

  await repliesOf().answer(
    agentMessage(CONVERSATION_AGENT_INTERIM_PREFIX, { mentions: ["agent2"] }),
    members,
  );

  expect(claim).not.toHaveBeenCalled();
});

it("keeps an interim message of a paused group quiet", async () => {
  dependencies.guard.isPaused.mockResolvedValue(true);
  const message = agentMessage(CONVERSATION_AGENT_INTERIM_PREFIX, {
    mentions: ["agent2"],
  });

  await repliesOf().answer(message, members);

  expect(logPausedInterim).toHaveBeenCalledWith(message);
  expect(claim).not.toHaveBeenCalled();
});

it("starts the agents an interim message names, with or without a guard", async () => {
  const message = agentMessage(CONVERSATION_AGENT_INTERIM_PREFIX, {
    mentions: ["agent2"],
  });

  await repliesOf().answer(message, members);
  await repliesOf({ guard: undefined }).answer(message, members);

  expect(claim).toHaveBeenCalledTimes(2);
  expect(doubles.followUps.resume).not.toHaveBeenCalled();
});
