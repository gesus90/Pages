import { beforeEach, expect, it, vi } from "vitest";

import { ConversationObserverError } from "@/backend/error/ConversationObserverError";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";
import {
  CONVERSATION_DECISION_LIMITS,
  CONVERSATION_DEFAULT_DECISION_RULES,
  CONVERSATION_NO_RULE_OVERRIDES,
} from "@/definition/ConversationDecision";
import { ROLE } from "@/definition/Role";

import { ConversationChatDecisions } from "./ConversationChatDecisions";
import { ConversationAccounts } from "./ConversationDirectory";

import type { StoredAgentEmployee } from "@/backend/database/repositories/employee/AgentEmployeeRepository";
import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type { PagesEvent } from "@/backend/service/events/PagesEventPublisher";
import type { User } from "@/definition/User";
import type { ConversationMessage } from "@/definition/Conversation";
import type { Mock } from "vitest";
import type { ConversationAccount } from "./ConversationDirectory";
import type {
  ConversationChatDecisionsDependencies,
  ConversationDecisionRequest,
} from "./ConversationChatDecisions";
import type { ConversationDecisionAnswer } from "./ConversationDecisionModel";
import type { DecisionMaterial } from "./ConversationDecisionPrompt";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
  logEvent: vi.fn(),
}));

const NOW = new Date("2026-01-01T00:00:00.000Z");

function accountOf(
  id: string,
  options: { isAgent?: boolean; isAvailable?: boolean; role?: string } = {},
): readonly [string, ConversationAccount] {
  const isAgent = options.isAgent ?? false;
  return [
    id,
    {
      user: {
        id,
        username: `user-${id}`,
        displayName: `Name ${id}`,
        role: ROLE.EMPLOYEE,
        isActive: true,
        mustChangePassword: false,
        isAgent,
      },
      participant: {
        id,
        kind: isAgent ? ("agent" as const) : ("human" as const),
        name: `Name ${id}`,
        color: null,
      },
      role: options.role ?? "",
      isAvailable: options.isAvailable ?? true,
    },
  ];
}

const accounts = new ConversationAccounts(
  new Map([
    accountOf("alice"),
    accountOf("a1", { isAgent: true, role: "Dev" }),
    accountOf("a2", { isAgent: true }),
    accountOf("a3", { isAgent: true, isAvailable: false }),
    accountOf("bob"),
  ]),
);

function accountUser(id: string): User {
  const account = accounts.find(id);
  if (account === undefined) throw new Error("fixture account missing");
  return account.user;
}

const person = accountUser("alice");

const message: ConversationMessage = {
  id: "m9",
  conversationId: "c1",
  clientMessageId: "x",
  sender: { id: "alice", kind: "human", name: "Name alice", color: null },
  text: "Who can help?",
  createdAt: NOW.toISOString(),
  mentions: [],
  attachments: [],
  links: [],
};

function requestWith(
  overrides: Partial<ConversationDecisionRequest> = {},
): ConversationDecisionRequest {
  return {
    conversation: { id: "c1", name: "Team" },
    originMessageId: "o1",
    person,
    message,
    memberIds: ["alice", "a1", "a2", "a3", "bob"],
    settings: {
      conversationId: "c1",
      mode: "decision",
      overrides: CONVERSATION_NO_RULE_OVERRIDES,
    },
    accounts,
    ...overrides,
  };
}

function storedMessage(
  sequence: number,
  text: string,
  overrides: Partial<StoredConversationMessage> = {},
): StoredConversationMessage {
  return {
    id: `m${String(sequence)}`,
    sequence,
    conversationId: "c1",
    senderId: "alice",
    clientMessageId: "x",
    text,
    mentions: [],
    createdAt: NOW.toISOString(),
    voice: null,
    notice: null,
    ...overrides,
  };
}

function employeeWith(instructions: string): StoredAgentEmployee {
  return {
    userId: "a1",
    connectionId: "conn",
    model: "model",
    reasoningEffort: null,
    access: "read_only",
    hasAdministratorRights: false,
    disabledToolGroups: [],
    soul: "",
    instructions,
    memory: "",
    isLearningEnabled: false,
    learningIntervalHours: 24,
    learnedThrough: null,
    lastLearningAt: null,
    lastLearningResult: null,
    revision: 1,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    voiceId: null,
    voiceSpeedTenths: 10,
    dream: "",
    memoryCharacters: 1000,
    dreamCharacters: 1000,
    dreamSchedule: {
      isEnabled: false,
      interval: 1,
      unit: "days",
      time: null,
      weekday: null,
      isOnFullLogbook: false,
    },
    dreamRequest: null,
  };
}

const respondingAnswer: ConversationDecisionAnswer = {
  model: "build-1",
  costUsd: 0.02,
  probabilities: {
    answerProbability: 0.9,
    options: [
      { agentId: "a1", probability: 0.8 },
      { agentId: "a2", probability: 0.1 },
      { agentId: null, probability: 0.1 },
    ],
  },
};

interface Setup {
  readonly isClaimed?: boolean;
  readonly answer?: () => Promise<ConversationDecisionAnswer>;
  readonly judged?: StoredConversationMessage | null;
  readonly history?: readonly StoredConversationMessage[];
  readonly hasClock?: boolean;
  readonly employee?: StoredAgentEmployee | null;
}

interface DecisionsSetup {
  readonly decider: ConversationChatDecisions;
  readonly messages: ConversationChatDecisionsDependencies["messages"];
  readonly rounds: ConversationChatDecisionsDependencies["rounds"];
  readonly decisions: ConversationChatDecisionsDependencies["decisions"];
  readonly ask: Mock<
    (material: DecisionMaterial) => Promise<ConversationDecisionAnswer>
  >;
  readonly publish: Mock<(event: PagesEvent) => void>;
}

function setup(options: Setup = {}): DecisionsSetup {
  const messages = {
    find: vi.fn(() =>
      Promise.resolve(
        options.judged === undefined
          ? storedMessage(9, "Who?")
          : options.judged,
      ),
    ),
    history: vi.fn(() => Promise.resolve([...(options.history ?? [])])),
  };
  const rounds = {
    claimRouting: vi.fn(() => Promise.resolve(options.isClaimed ?? true)),
    finishRouting: vi.fn(() => Promise.resolve()),
  };
  const decisions = { record: vi.fn(() => Promise.resolve()) };
  const ask = vi.fn<
    (material: DecisionMaterial) => Promise<ConversationDecisionAnswer>
  >(options.answer ?? (() => Promise.resolve(respondingAnswer)));
  const publish = vi.fn<(event: PagesEvent) => void>();
  const decider = new ConversationChatDecisions({
    messages,
    rounds,
    decisions,
    model: { ask },
    defaults: {
      rules: vi.fn(() => Promise.resolve(CONVERSATION_DEFAULT_DECISION_RULES)),
    },
    agents: {
      find: vi.fn(() =>
        Promise.resolve(
          options.employee === undefined ? null : options.employee,
        ),
      ),
    },
    publisher: { publish },
    ...(options.hasClock === false ? {} : { now: () => NOW }),
  });
  return { decider, messages, rounds, decisions, ask, publish };
}

beforeEach(() => {
  vi.mocked(logEvent).mockClear();
  vi.mocked(logCaughtError).mockClear();
});

it("starts nobody and claims nothing without an available agent", async () => {
  const { decider, rounds } = setup();

  await expect(
    decider.decide(requestWith({ memberIds: ["alice", "bob", "a3", "ghost"] })),
  ).resolves.toEqual([]);
  expect(rounds.claimRouting).not.toHaveBeenCalled();
});

it("does not decide a message twice", async () => {
  const { decider, ask } = setup({ isClaimed: false });

  await expect(decider.decide(requestWith())).resolves.toEqual([]);
  expect(ask).not.toHaveBeenCalled();
});

it("starts the chosen agent and stores the decision once", async () => {
  const { decider, rounds, decisions, publish } = setup({
    employee: employeeWith("Helps with TypeScript."),
  });

  const starts = await decider.decide(requestWith());

  const reason =
    "Das Decision-Modell hat dich gewählt: Antwort erwartet 90 % · Name a1 80 %, Name a2 10 %, niemand 10 %.";
  expect(starts).toEqual([{ agentId: "a1", trigger: "context", reason }]);
  expect(rounds.claimRouting).toHaveBeenCalledWith({
    triggerMessageId: "m9",
    origin: {
      originMessageId: "o1",
      conversationId: "c1",
      personId: "alice",
      createdAt: NOW.toISOString(),
    },
  });
  expect(decisions.record).toHaveBeenCalledWith(
    expect.objectContaining({
      messageId: "m9",
      outcome: "responders",
      fallback: "none",
      responderIds: ["a1"],
      model: "build-1",
      costUsd: 0.02,
    }),
  );
  expect(rounds.finishRouting).toHaveBeenCalledWith("m9", {
    state: "routed",
    selection: [{ agentId: "a1", reason }],
    errorCode: null,
    finishedAt: NOW.toISOString(),
  });
  expect(publish).toHaveBeenCalledWith({
    type: "conversation.changed",
    id: "c1",
  });
});

it("hands the candidates and the group to the model", async () => {
  const { decider, ask } = setup({ employee: employeeWith("Helps.") });

  await decider.decide(requestWith());

  const [material] = ask.mock.calls[0] ?? [];
  expect(material?.groupName).toBe("Team");
  expect(material?.candidates).toEqual([
    expect.objectContaining({ id: "a1", role: "Dev", username: "user-a1" }),
    expect.objectContaining({ id: "a2", role: "" }),
  ]);
});

it("applies the rules the group set itself", async () => {
  const { decider } = setup();

  const starts = await decider.decide(
    requestWith({
      settings: {
        conversationId: "c1",
        mode: "decision",
        overrides: { ...CONVERSATION_NO_RULE_OVERRIDES, answerThreshold: 95 },
      },
    }),
  );

  expect(starts).toEqual([]);
});

it("stays silent when the model finds nobody meant", async () => {
  const { decider, rounds } = setup({
    answer: () =>
      Promise.resolve({
        ...respondingAnswer,
        probabilities: { answerProbability: 0.1, options: [] },
      }),
  });

  await expect(decider.decide(requestWith())).resolves.toEqual([]);
  expect(rounds.finishRouting).toHaveBeenCalledWith(
    "m9",
    expect.objectContaining({ state: "silent", errorCode: null }),
  );
});

it("names an agent that is no longer known with a dash", async () => {
  const { decider } = setup({
    answer: () =>
      Promise.resolve({
        ...respondingAnswer,
        probabilities: {
          answerProbability: 0.9,
          options: [
            { agentId: "a1", probability: 0.8 },
            { agentId: "gone", probability: 0.1 },
          ],
        },
      }),
  });

  const [start] = await decider.decide(requestWith());

  expect(start?.reason).toContain("— 10 %");
});

it("falls back without a model and without logging a stack", async () => {
  const { decider, rounds, decisions } = setup({
    answer: () =>
      Promise.reject(new ConversationObserverError("decision_no_model")),
  });

  await expect(decider.decide(requestWith())).resolves.toEqual([]);

  expect(rounds.finishRouting).toHaveBeenCalledWith(
    "m9",
    expect.objectContaining({ state: "failed", errorCode: "no_model" }),
  );
  expect(decisions.record).toHaveBeenCalledWith(
    expect.objectContaining({ outcome: "unavailable", costUsd: null }),
  );
  expect(logCaughtError).not.toHaveBeenCalled();
  expect(vi.mocked(logEvent).mock.calls.at(-1)?.[0].metadata).toEqual({
    conversationId: "c1",
    code: "decision_no_model",
  });
});

it("falls back when the call or its answer failed", async () => {
  const observer = setup({
    answer: () =>
      Promise.reject(new ConversationObserverError("decision_timeout")),
  });
  const unknown = setup({ answer: () => Promise.reject(new Error("boom")) });

  await observer.decider.decide(requestWith());
  await unknown.decider.decide(requestWith());

  expect(observer.rounds.finishRouting).toHaveBeenCalledWith(
    "m9",
    expect.objectContaining({ errorCode: "model_failed" }),
  );
  expect(unknown.rounds.finishRouting).toHaveBeenCalledWith(
    "m9",
    expect.objectContaining({ errorCode: "model_failed" }),
  );
  expect(logCaughtError).toHaveBeenCalledTimes(1);
  expect(vi.mocked(logEvent).mock.calls.at(-1)?.[0].metadata).toEqual({
    conversationId: "c1",
    code: "failed",
  });
});

it("reads the newest messages up to the judged one, oldest first", async () => {
  const { decider, messages, ask } = setup({
    history: [
      storedMessage(9, "Who?"),
      storedMessage(8, "notice", { notice: "agent_failed" }),
      storedMessage(7, "Earlier", { senderId: "a1" }),
    ],
  });

  await decider.decide(requestWith());

  expect(messages.history).toHaveBeenCalledWith(
    "c1",
    10,
    CONVERSATION_DECISION_LIMITS.historyMessages,
  );
  const [material] = ask.mock.calls[0] ?? [];
  expect(material?.lines.map((line) => line.sequence)).toEqual([7, 9]);
  expect(material?.lines[0]?.isAgent).toBe(true);
});

it("reads no history when the judged message is gone", async () => {
  const { decider, messages, ask } = setup({ judged: null });

  await decider.decide(requestWith());

  expect(messages.history).not.toHaveBeenCalled();
  expect(ask.mock.calls[0]?.[0].lines).toEqual([]);
});

it("keeps the judged message and drops older ones past the character limit", async () => {
  const limit = CONVERSATION_DECISION_LIMITS.historyCharacters;
  const { decider, ask } = setup({
    history: [storedMessage(9, "y".repeat(limit)), storedMessage(8, "older")],
  });

  await decider.decide(requestWith());

  expect(ask.mock.calls[0]?.[0].lines.map((line) => line.sequence)).toEqual([
    9,
  ]);
});

it("uses the real clock without a test clock", async () => {
  const { decider, rounds } = setup({ hasClock: false });

  await decider.decide(requestWith());

  expect(rounds.finishRouting).toHaveBeenCalledTimes(1);
});

it("stores that a person named agents with @", async () => {
  const { decider, decisions, publish } = setup();

  await decider.recordMention({
    conversationId: "c1",
    messageId: "m9",
    agentIds: ["a1"],
  });

  expect(decisions.record).toHaveBeenCalledWith({
    messageId: "m9",
    conversationId: "c1",
    outcome: "mention",
    fallback: "none",
    responderIds: ["a1"],
    model: null,
    answerProbability: null,
    choices: [],
    createdAt: NOW.toISOString(),
  });
  expect(publish).toHaveBeenCalledWith({
    type: "conversation.changed",
    id: "c1",
  });
});
