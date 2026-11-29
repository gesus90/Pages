import { beforeEach, expect, it, vi } from "vitest";

import { ConversationRoundRepository } from "@/backend/database/repositories/conversation/ConversationRoundRepository";
import { logCaughtError } from "@/backend/logging/Logger";
import { CONVERSATION_AGENT_SEND_PREFIX } from "@/definition/Conversation";
import { CONVERSATION_NO_RULE_OVERRIDES } from "@/definition/ConversationDecision";
import { CONVERSATION_OBSERVER_LIMITS } from "@/definition/ConversationObserver";
import { ROLE } from "@/definition/Role";

import { isAgentChainPaused } from "./ConversationAgentChain";
import { ConversationAgentReplies } from "./ConversationAgentReplies";
import { ConversationAccounts } from "./ConversationDirectory";
import { logPausedHandoff, logRoundLimit } from "./ConversationReplyLogs";
import { replyContextMessageIds } from "./ConversationResumeContext";

import type { NewConversationHandoff } from "@/backend/database/repositories/conversation/ConversationHandoffRepository";
import type { ConversationRecord } from "@/backend/database/repositories/conversation/ConversationRepository";
import type { ConversationMessage } from "@/definition/Conversation";
import type { ConversationReplySettings } from "@/definition/ConversationDecision";
import type { User } from "@/definition/User";
import type { ConversationAgentRepliesDependencies } from "./ConversationAgentReplies";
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
let roundOfOrigin = vi.spyOn(rounds, "round");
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

beforeEach(() => {
  claim = vi.spyOn(rounds, "claim");
  roundOfOrigin = vi.spyOn(rounds, "round");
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

it("resumes paused hand-overs when a person writes in a group", async () => {
  pausedHandoffs.mockResolvedValue([
    rowOf("m5"),
    { ...rowOf("m6"), originMessageId: "m7" },
    { ...rowOf("m8"), originMessageId: "m9" },
  ]);
  roundOfOrigin.mockImplementation(async (origin) =>
    origin === "m7"
      ? null
      : { personId: "alice", automaticCount: 0, agentIds: [] },
  );
  doubles.followUps.restore.mockImplementation(async (stored) =>
    stored.originMessageId === "m9" ? null : roundOf(),
  );

  await repliesOf().answer(messageOf(), members);

  expect(doubles.followUps.resume).toHaveBeenCalledWith("c1");
  expect(claim).toHaveBeenCalledTimes(1);
  expect(claim).toHaveBeenCalledWith(
    expect.objectContaining({ handoff: "paused", agentId: "agent2" }),
  );
});

function rowOf(triggerMessageId: string): NewConversationHandoff {
  return {
    triggerMessageId,
    agentId: "agent2",
    originMessageId: "m0",
    conversationId: "c1",
    requestedBy: null,
    reason: "",
    personId: "alice",
    state: "paused",
    pauseReason: "agent_streak",
    createdAt: NOW.toISOString(),
  };
}

it("answers every partner of a direct conversation", async () => {
  dependencies.conversations.findForMember.mockResolvedValue(direct);

  await repliesOf().answer(messageOf(), ["alice", "agent1"]);

  expect(claim).toHaveBeenCalledWith(
    expect.objectContaining({ agentId: "agent1", trigger: "direct" }),
  );
});

it("holds a direct message after the running answer", async () => {
  dependencies.conversations.findForMember.mockResolvedValue(direct);
  doubles.runner.workingAgentIds.mockReturnValue(["agent1", "alice", "bob"]);

  await repliesOf().answer(messageOf(), ["alice", "agent1"], "after");
  expect(doubles.runner.holdUntilIdle).toHaveBeenCalledWith("c1", "m1", [
    "agent1",
  ]);

  doubles.runner.holdUntilIdle.mockClear();
  doubles.runner.workingAgentIds.mockReturnValue([]);
  await repliesOf().answer(messageOf(), ["alice", "agent1"], "after");
  expect(doubles.runner.holdUntilIdle).not.toHaveBeenCalled();
});

it("steers an unaddressed group message into every running answer", async () => {
  doubles.runner.workingAgentIds.mockReturnValue(["agent1", "agent2"]);

  await repliesOf().answer(messageOf(), members, "steer");

  expect(claim).toHaveBeenCalledTimes(2);
  expect(claim).toHaveBeenCalledWith(
    expect.objectContaining({ trigger: "mention", deliveryIntent: "steer" }),
  );
});

it("routes a steered message with an @ or without running answers normally", async () => {
  doubles.runner.workingAgentIds.mockReturnValue(["agent1"]);
  await repliesOf().answer(
    messageOf({ mentions: ["agent2"] }),
    members,
    "steer",
  );
  expect(claim).toHaveBeenCalledWith(
    expect.objectContaining({ agentId: "agent2", deliveryIntent: "steer" }),
  );

  claim.mockClear();
  doubles.runner.workingAgentIds.mockReturnValue([]);
  await repliesOf().answer(messageOf(), members, "steer");
  expect(claim).not.toHaveBeenCalled();
});

it("hands a mention to each named agent member once and records it", async () => {
  dependencies.replySettings.find.mockResolvedValue(settingsOf("decision"));

  await repliesOf().answer(
    messageOf({ mentions: ["agent2", "agent2", "alice", "bob", "agent3"] }),
    members,
    "after",
  );

  expect(claim).toHaveBeenCalledTimes(1);
  expect(claim).toHaveBeenCalledWith(
    expect.objectContaining({ agentId: "agent2", deliveryIntent: "after" }),
  );
  expect(dependencies.decisions.recordMention).toHaveBeenCalledWith({
    conversationId: "c1",
    messageId: "m1",
    agentIds: ["agent2"],
  });
});

it("does not record mentions outside the decision mode or of agents", async () => {
  await repliesOf().answer(messageOf({ mentions: ["agent2"] }), members);
  expect(dependencies.decisions.recordMention).not.toHaveBeenCalled();

  dependencies.replySettings.find.mockResolvedValue(settingsOf("decision"));
  await repliesOf().answer(
    agentMessage(CONVERSATION_AGENT_SEND_PREFIX, { mentions: ["agent2"] }),
    members,
  );
  expect(dependencies.decisions.recordMention).not.toHaveBeenCalled();
});

it("logs a failure to record a mention and still answers", async () => {
  const failure = new Error("store");
  dependencies.replySettings.find.mockResolvedValue(settingsOf("decision"));
  dependencies.decisions.recordMention.mockRejectedValue(failure);

  await repliesOf().answer(messageOf({ mentions: ["agent2"] }), members);

  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationAgentReplies",
    failure,
  );
  expect(claim).toHaveBeenCalledTimes(1);
});

it("asks nobody for a message that names only people or comes from an agent", async () => {
  dependencies.replySettings.find.mockResolvedValue(settingsOf("decision"));

  await repliesOf().answer(messageOf({ mentions: ["bob"] }), members);
  await repliesOf().answer(
    agentMessage(CONVERSATION_AGENT_SEND_PREFIX),
    members,
  );

  expect(dependencies.decisions.decide).not.toHaveBeenCalled();
  expect(claim).not.toHaveBeenCalled();
});

it("asks nobody for an unaddressed message in the mentions mode", async () => {
  await repliesOf().answer(messageOf(), members);

  expect(dependencies.decisions.decide).not.toHaveBeenCalled();
});

it("starts the agents the decision model chose as new tasks", async () => {
  dependencies.replySettings.find.mockResolvedValue(settingsOf("decision"));
  dependencies.decisions.decide.mockResolvedValue([
    { agentId: "agent1", trigger: "context", reason: "r".repeat(2000) },
  ]);

  await repliesOf().answer(messageOf(), members);

  const request = claim.mock.calls[0]?.[0];
  expect(request).toMatchObject({
    agentId: "agent1",
    isAutomatic: true,
    deliveryIntent: "task",
  });
  expect(Array.from(request?.reason ?? "")).toHaveLength(
    CONVERSATION_OBSERVER_LIMITS.routingReasonCharacters,
  );
});

it("logs a round limit and skips a duplicate claim", async () => {
  dependencies.replySettings.find.mockResolvedValue(settingsOf("decision"));
  dependencies.decisions.decide.mockResolvedValue([
    { agentId: "agent1", trigger: "context", reason: "" },
  ]);

  claim.mockResolvedValue("limit");
  await repliesOf().answer(messageOf(), members);
  expect(logRoundLimit).toHaveBeenCalledWith(expect.anything(), "agent1");

  claim.mockResolvedValue("duplicate");
  await repliesOf().answer(messageOf(), members);

  expect(logRoundLimit).toHaveBeenCalledTimes(1);
  expect(doubles.runner.run).not.toHaveBeenCalled();
});

it("runs a claimed answer with the context of a continuation", async () => {
  vi.mocked(replyContextMessageIds).mockResolvedValue(["m3"]);

  await repliesOf().answer(messageOf({ mentions: ["agent2"] }), members);

  expect(doubles.runner.run).toHaveBeenCalledWith(
    expect.objectContaining({ contextMessageIds: ["m3"] }),
  );
});

it("runs a follow-up of a question batch as a hand-over", async () => {
  repliesOf();
  const start = doubles.startFollowUp.starts.at(-1);
  if (typeof start !== "function") throw new Error("no start");

  await start(roundOf(), {
    agentId: "agent2",
    questionMessageId: "q1",
    reason: "batch",
  });

  expect(claim).toHaveBeenCalledWith(
    expect.objectContaining({
      agentId: "agent2",
      trigger: "handoff",
      isFollowUp: true,
      triggerMessageId: "q1",
    }),
  );
});

function answerWith(mentions: string[]): ConversationMessage {
  return agentMessage(CONVERSATION_AGENT_SEND_PREFIX, {
    id: "a1",
    mentions,
  });
}

async function answerAfterRun(
  answer: ConversationMessage,
  replies: ConversationAgentReplies = repliesOf(),
): Promise<void> {
  doubles.runner.run.mockResolvedValueOnce(answer).mockResolvedValue(null);
  await replies.answer(messageOf({ mentions: ["agent1"] }), members);
}

it("hands an answer over to the other agents it names", async () => {
  requestHandoffs.mockResolvedValue([]);
  await answerAfterRun(answerWith(["agent2", "agent2", "agent1", "alice"]));

  expect(requestHandoffs).toHaveBeenCalledWith([
    expect.objectContaining({ agentId: "agent2", state: "pending" }),
  ]);
  expect(claim).toHaveBeenLastCalledWith(
    expect.objectContaining({ agentId: "agent2", handoff: "pending" }),
  );
});

it("leaves an answer that names nobody without a hand-over", async () => {
  await answerAfterRun(answerWith([]));

  expect(requestHandoffs).not.toHaveBeenCalled();
  expect(doubles.followUps.observe).not.toHaveBeenCalled();
});

it("stores and logs the hand-overs of a paused chain without starting them", async () => {
  const stored = { ...rowOf("a1") };
  vi.mocked(isAgentChainPaused).mockResolvedValue(true);
  requestHandoffs.mockResolvedValue([stored]);

  await answerAfterRun(answerWith(["agent2"]));

  expect(requestHandoffs).toHaveBeenCalledWith([
    expect.objectContaining({ state: "paused", pauseReason: "agent_streak" }),
  ]);
  expect(logPausedHandoff).toHaveBeenCalledWith(stored, "agent_streak");
  expect(claim).toHaveBeenCalledTimes(1);
});

it("leaves out the agents a question batch already holds", async () => {
  doubles.followUps.observe.mockResolvedValue(new Set(["agent2"]));

  await answerAfterRun(answerWith(["agent2"]));

  expect(requestHandoffs).toHaveBeenCalledWith([]);
  expect(claim).toHaveBeenCalledTimes(1);
});

it("takes the current time when no clock is given", async () => {
  await answerAfterRun(answerWith(["agent2"]), repliesOf({ now: undefined }));

  const stored = requestHandoffs.mock.calls[0]?.[0][0];
  expect(typeof stored?.createdAt).toBe("string");
  expect(stored?.createdAt).not.toBe(NOW.toISOString());
});
