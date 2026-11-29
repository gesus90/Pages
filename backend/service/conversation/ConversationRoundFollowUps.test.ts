import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ConversationRoundRepository } from "@/backend/database/repositories/conversation/ConversationRoundRepository";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { ConversationAccounts } from "./ConversationDirectory";
import { ConversationRoundFollowUps } from "./ConversationRoundFollowUps";

import type { MockInstance } from "vitest";
import type {
  ConversationFollowUp,
  ConversationFollowUpRepository,
} from "@/backend/database/repositories/conversation/ConversationFollowUpRepository";
import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type { ConversationMessage } from "@/definition/Conversation";
import type { User } from "@/definition/User";
import type { ConversationAgentRepliesDependencies } from "./ConversationAgentReplies";
import type { ConversationAccount } from "./ConversationDirectory";
import type { ConversationRound } from "./ConversationReplyRunner";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: vi.fn(
    async (origin: string, work: () => Promise<unknown>) => work(),
  ),
}));

const NOW = new Date("2026-02-03T04:05:06.000Z");
const PAST = "2026-02-03T04:00:00.000Z";
const FUTURE = "2026-02-03T04:10:00.000Z";

function user(id: string, isAgent: boolean): User {
  return {
    id,
    username: id,
    displayName: id.toUpperCase(),
    role: "employee",
    isActive: true,
    mustChangePassword: false,
    ...(isAgent ? { isAgent: true } : {}),
  };
}

function account(id: string, isAgent: boolean): ConversationAccount {
  return {
    user: user(id, isAgent),
    participant: {
      id,
      kind: isAgent ? "agent" : "human",
      name: `Name ${id}`,
      color: null,
    },
    role: "",
    isAvailable: true,
  };
}

const ACCOUNTS = new ConversationAccounts(
  new Map([
    ["u1", account("u1", false)],
    ["a1", account("a1", true)],
    ["a2", account("a2", true)],
  ]),
);

const ROUND: ConversationRound = {
  originMessageId: "o1",
  conversation: {
    id: "c1",
    kind: "group",
    name: "Team",
    lastActivityAt: PAST,
    isMuted: false,
    unreadCount: 0,
  },
  memberIds: ["u1", "a1", "a2"],
  person: user("u1", false),
};

function question(
  overrides: Partial<ConversationFollowUp> = {},
): ConversationFollowUp {
  return {
    questionMessageId: "q1",
    originMessageId: "o1",
    conversationId: "c1",
    personId: "u1",
    agentId: "a1",
    deadlineAt: FUTURE,
    answers: [{ agentId: "a2", replyMessageId: "r1" }],
    ...overrides,
  };
}

function storedMessage(senderId: string): StoredConversationMessage {
  return {
    id: senderId,
    sequence: 1,
    conversationId: "c1",
    senderId,
    clientMessageId: senderId,
    text: "",
    mentions: [],
    createdAt: PAST,
    voice: null,
    notice: null,
  };
}

function idleDatabase(): {
  readonly query: ReturnType<typeof vi.fn<() => Promise<never[]>>>;
  readonly execute: ReturnType<typeof vi.fn<() => Promise<undefined>>>;
  readonly transaction: ReturnType<typeof vi.fn<() => Promise<never>>>;
} {
  return {
    query: vi.fn(async () => []),
    execute: vi.fn(async () => undefined),
    transaction: vi.fn(async () => {
      throw new Error("The database is not used.");
    }),
  };
}

interface Setup {
  readonly followUps: ConversationRoundFollowUps;
  readonly start: ReturnType<typeof vi.fn>;
  readonly rounds: ConversationRoundRepository;
  readonly dependencies: ConversationAgentRepliesDependencies;
  readonly history: ReturnType<typeof vi.fn>;
  readonly pending: MockInstance<ConversationFollowUpRepository["pending"]>;
  readonly consume: MockInstance<ConversationFollowUpRepository["consume"]>;
}

function setup(options: { readonly withClock?: boolean } = {}): Setup {
  const rounds = new ConversationRoundRepository(idleDatabase());
  const pending = vi
    .spyOn(rounds.followUps, "pending")
    .mockResolvedValue([question()]);
  const consume = vi.spyOn(rounds.followUps, "consume").mockResolvedValue(true);
  vi.spyOn(rounds.followUps, "open").mockResolvedValue(undefined);
  vi.spyOn(rounds.followUps, "record").mockResolvedValue(new Set(["a2"]));
  const history = vi.fn(async () => [storedMessage("u1")]);
  const dependencies: ConversationAgentRepliesDependencies = {
    conversations: {
      findForMember: vi.fn(async () => ROUND.conversation),
      memberIds: vi.fn(async () => new Map([["c1", ["u1", "a1"]]])),
    },
    messages: {
      find: vi.fn(),
      findById: vi.fn(),
      history,
      insert: vi.fn(),
      contextCount: vi.fn(),
      removeFailureNotice: vi.fn(),
    },
    directory: { read: vi.fn(async () => ACCOUNTS) },
    runner: { answer: vi.fn() },
    rounds,
    contexts: { promptContext: vi.fn() },
    replySettings: { find: vi.fn() },
    decisions: { decide: vi.fn(), recordMention: vi.fn() },
    events: { subscribe: vi.fn(), publish: vi.fn() },
    publisher: { publish: vi.fn() },
    agentFiles: { select: vi.fn(), open: vi.fn() },
    attachments: {
      stage: vi.fn(),
      bind: vi.fn(),
      release: vi.fn(),
      open: vi.fn(),
    },
    content: { describe: vi.fn() },
    ...(options.withClock === false ? {} : { now: () => new Date() }),
  };
  const start = vi.fn(async () => undefined);
  return {
    followUps: new ConversationRoundFollowUps(dependencies, start),
    start,
    rounds,
    dependencies,
    history,
    pending,
    consume,
  };
}

function answerMessage(senderId: string): ConversationMessage {
  return {
    id: "q1",
    conversationId: "c1",
    clientMessageId: "client",
    sender: { id: senderId, kind: "agent", name: senderId, color: null },
    text: "",
    createdAt: PAST,
    mentions: [],
    attachments: [],
    links: [],
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

it("opens a batch for the mentioned agents and starts nothing while it waits", async () => {
  const { followUps, rounds, start, pending } = setup();
  pending.mockResolvedValue([
    question({ answers: [{ agentId: "a2", replyMessageId: null }] }),
  ]);

  const bundled = await followUps.observe(ROUND, answerMessage("a1"), [
    "a2",
    "a1",
  ]);

  expect(bundled).toEqual(new Set(["a2"]));
  expect(rounds.followUps.open).toHaveBeenCalledWith({
    questionMessageId: "q1",
    originMessageId: "o1",
    conversationId: "c1",
    agentId: "a1",
    askedAgentIds: ["a2"],
    deadlineAt: "2026-02-03T04:08:06.000Z",
  });
  expect(rounds.followUps.record).toHaveBeenCalledWith("o1", {
    id: "q1",
    senderId: "a1",
    mentions: ["a2"],
  });
  expect(start).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(1);
  followUps.stop();
});

it("opens no batch for an answer that mentions nobody else", async () => {
  const { followUps, rounds, pending } = setup({ withClock: false });
  pending.mockResolvedValue([
    question({ answers: [{ agentId: "a2", replyMessageId: null }] }),
  ]);

  await followUps.observe(ROUND, answerMessage("a1"), ["a1"]);

  expect(rounds.followUps.open).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(1);
  followUps.stop();
});

it("starts the follow-up once every asked agent replied", async () => {
  const { followUps, start } = setup();

  await followUps.observe(ROUND, answerMessage("a1"), []);

  expect(start).toHaveBeenCalledWith(ROUND, {
    agentId: "a1",
    questionMessageId: "q1",
    reason:
      "Alle gefragten Agents haben auf deine Rückfrage geantwortet. Antworte einmal auf die Beiträge zusammen und führe die Abstimmung zu einem Ergebnis.",
  });
});

it("names the missing answers after the deadline and clears the timer", async () => {
  const { followUps, start, pending } = setup();
  pending.mockResolvedValueOnce([
    question({ answers: [{ agentId: "a2", replyMessageId: null }] }),
  ]);
  await followUps.observe(ROUND, answerMessage("a1"), []);
  expect(vi.getTimerCount()).toBe(1);

  pending.mockResolvedValueOnce([
    question({
      deadlineAt: PAST,
      answers: [
        { agentId: "a2", replyMessageId: null },
        { agentId: "u1", replyMessageId: "r1" },
      ],
    }),
  ]);
  await followUps.observe(ROUND, answerMessage("a1"), []);

  expect(vi.getTimerCount()).toBe(0);
  expect(start).toHaveBeenCalledWith(ROUND, {
    agentId: "a1",
    questionMessageId: "q1",
    reason:
      "Die Frist für deine Rückfrage ist abgelaufen. Fehlende Antworten: Name a2. Nenne diese fehlenden Antworten ausdrücklich und fasse die vorhandenen Beiträge zusammen.",
  });
});

it("consumes a batch whose deadline passed without any reply", async () => {
  const { followUps, start, pending, consume } = setup();
  pending.mockResolvedValue([
    question({
      deadlineAt: PAST,
      answers: [{ agentId: "a2", replyMessageId: null }],
    }),
  ]);

  await followUps.observe(ROUND, answerMessage("a1"), []);

  expect(consume).toHaveBeenCalledWith("q1", NOW.toISOString());
  expect(start).not.toHaveBeenCalled();
});

it("keeps a ready batch at the chain pause and logs it", async () => {
  const { followUps, start, history } = setup();
  history.mockResolvedValue(
    Array.from({ length: 20 }, () => storedMessage("a1")),
  );

  await followUps.observe(ROUND, answerMessage("a1"), []);

  expect(start).not.toHaveBeenCalled();
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      event: "conversation.agent_reply.paused",
      metadata: {
        conversationId: "c1",
        agentId: "a1",
        triggerMessageId: "q1",
        reason: "agent_streak",
      },
    }),
  );
});

it("schedules a waiting batch once and flushes it when the timer fires", async () => {
  const { followUps, pending, start } = setup();
  const waiting = question({
    answers: [{ agentId: "a2", replyMessageId: null }],
  });
  pending.mockResolvedValue([waiting]);
  await followUps.observe(ROUND, answerMessage("a1"), []);
  await followUps.observe(ROUND, answerMessage("a1"), []);
  expect(vi.getTimerCount()).toBe(1);

  pending.mockResolvedValue([{ ...waiting, deadlineAt: PAST }]);
  await vi.advanceTimersByTimeAsync(10 * 60_000);

  expect(vi.getTimerCount()).toBe(0);
  expect(start).not.toHaveBeenCalled();
});

it("logs a flush that fails inside the timer", async () => {
  const { followUps, pending } = setup();
  pending.mockResolvedValue([
    question({ answers: [{ agentId: "a2", replyMessageId: null }] }),
  ]);
  await followUps.observe(ROUND, answerMessage("a1"), []);
  const error = new Error("down");
  pending.mockRejectedValue(error);

  await vi.advanceTimersByTimeAsync(10 * 60_000);

  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationRoundFollowUps",
    error,
  );
});

it("stops its timers and flushes nothing afterwards", async () => {
  const { followUps, pending, start } = setup();
  pending.mockResolvedValue([
    question({ answers: [{ agentId: "a2", replyMessageId: null }] }),
  ]);
  await followUps.observe(ROUND, answerMessage("a1"), []);

  followUps.stop();
  pending.mockClear();
  await followUps.observe(ROUND, answerMessage("a1"), []);

  expect(vi.getTimerCount()).toBe(0);
  expect(pending).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it("does not schedule when it is stopped while reading", async () => {
  const { followUps, pending } = setup();
  pending.mockImplementation(() => {
    followUps.stop();
    return Promise.resolve([
      question({ answers: [{ agentId: "a2", replyMessageId: null }] }),
    ]);
  });

  await followUps.observe(ROUND, answerMessage("a1"), []);

  expect(vi.getTimerCount()).toBe(0);
});

it("restores the rounds of the stored batches once each on recovery", async () => {
  const { followUps, pending, start, dependencies } = setup();
  pending
    .mockResolvedValueOnce([
      question(),
      question({ questionMessageId: "q2" }),
      question({ originMessageId: "o2", questionMessageId: "q3" }),
    ])
    .mockResolvedValue([question()]);

  await followUps.recover();

  expect(dependencies.directory.read).toHaveBeenCalled();
  expect(start).toHaveBeenCalledTimes(2);
});

it("skips a stored batch whose person is gone", async () => {
  const { followUps, pending, start } = setup();
  pending.mockResolvedValueOnce([question({ personId: "gone" })]);

  await followUps.recover();

  expect(start).not.toHaveBeenCalled();
});

it("resumes the batches of one conversation", async () => {
  const { followUps, pending, start } = setup();

  await followUps.resume("c1");

  expect(pending).toHaveBeenNthCalledWith(1, { conversationId: "c1" });
  expect(start).toHaveBeenCalledTimes(1);
});

it("restores a round with its members", async () => {
  const { followUps, dependencies } = setup();

  expect(
    await followUps.restore({
      originMessageId: "o1",
      conversationId: "c1",
      personId: "u1",
    }),
  ).toEqual({
    originMessageId: "o1",
    conversation: ROUND.conversation,
    person: user("u1", false),
    memberIds: ["u1", "a1"],
  });
  vi.mocked(dependencies.conversations.memberIds).mockResolvedValue(new Map());
  expect(
    (
      await followUps.restore({
        originMessageId: "o1",
        conversationId: "c1",
        personId: "u1",
      })
    )?.memberIds,
  ).toEqual([]);
});

it("restores nothing when the person or the conversation is gone", async () => {
  const { followUps, dependencies } = setup();

  expect(
    await followUps.restore({
      originMessageId: "o1",
      conversationId: "c1",
      personId: "gone",
    }),
  ).toBeNull();
  vi.mocked(dependencies.conversations.findForMember).mockResolvedValue(null);
  expect(
    await followUps.restore({
      originMessageId: "o1",
      conversationId: "c1",
      personId: "u1",
    }),
  ).toBeNull();
});
