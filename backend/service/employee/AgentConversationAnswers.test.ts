import { expect, it, vi } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";

import { AgentConversationAnswers } from "./AgentConversationAnswers";

import type { AgentConversationAnswerDependencies } from "./AgentConversationAnswers";
import type { ConversationAgentRequest } from "@/backend/service/conversation/ConversationAgentReplies";
import type { SimulatedConversationAgent } from "@/backend/agents/simulation/SimulatedConversationAgent";
import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => ({
  awaitAnswer: vi.fn(),
  logged: vi.fn(),
}));

vi.mock("./AgentJobAnswer", () => ({
  awaitAgentJobAnswer: mocks.awaitAnswer,
}));
vi.mock("./AgentConversationContent", () => ({
  conversationTurnPreparation: () => "prepared",
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));

function user(overrides: Partial<User> = {}): User {
  return {
    id: "agent-1",
    displayName: "Pica",
    isAgent: true,
    isActive: true,
    ...overrides,
  } as unknown as User;
}

function request(
  overrides: Record<string, unknown> = {},
): ConversationAgentRequest {
  return {
    agent: { id: "agent-1" },
    person: { id: "p", displayName: "Anna", isAgent: false },
    conversation: { id: "c1", kind: "group", name: "Team" },
    prompt: "prompt",
    lastMessage: "last",
    onQueued: vi.fn(),
    onAdmitted: vi.fn(),
    ...overrides,
  } as unknown as ConversationAgentRequest;
}

type Mock = ReturnType<typeof vi.fn>;

interface Setup {
  readonly answers: AgentConversationAnswers;
  readonly sessions: Record<
    "run" | "job" | "admit" | "stopSession" | "steerChat" | "cancelChatTool",
    Mock
  >;
  readonly users: { readonly findById: Mock };
  readonly employees: { readonly find: Mock };
  readonly conversations: { readonly find: Mock };
  readonly chatSessions: Record<"saveDelivered" | "delivered", Mock>;
  readonly record: Mock;
}

function setup(
  overrides: Partial<AgentConversationAnswerDependencies> = {},
): Setup {
  const sessions = {
    run: vi
      .fn()
      .mockResolvedValue({ sessionId: "s1", start: { job: { id: "j1" } } }),
    job: vi.fn(),
    admit: vi.fn().mockResolvedValue({ release: vi.fn() }),
    stopSession: vi.fn().mockResolvedValue(undefined),
    steerChat: vi.fn().mockResolvedValue(true),
    cancelChatTool: vi.fn().mockResolvedValue(true),
  };
  const users = { findById: vi.fn().mockResolvedValue(user()) };
  const employees = { find: vi.fn().mockResolvedValue({ id: "agent-1" }) };
  const conversations = {
    find: vi.fn().mockResolvedValue({ sessionId: "s1" }),
  };
  const chatSessions = {
    saveDelivered: vi.fn().mockResolvedValue(undefined),
    delivered: vi.fn().mockResolvedValue(7),
  };
  const record = vi.fn();
  const store = {
    employees: () => employees,
    conversations: () => conversations,
    chatSessions: () => chatSessions,
  };
  const answers = new AgentConversationAnswers({
    store,
    users,
    sessions,
    messages: { messages: vi.fn() },
    simulation: null,
    recorder: { record },
    ...overrides,
  } as unknown as AgentConversationAnswerDependencies);
  return {
    answers,
    sessions,
    users,
    employees,
    conversations,
    chatSessions,
    record,
  };
}

it("refuses missing, non-agent, inactive and employee-less agents", async () => {
  const { answers, users, employees } = setup();
  users.findById.mockResolvedValueOnce(null);
  await expect(answers.answer(request())).rejects.toMatchObject({
    code: "notFound",
  });
  users.findById.mockResolvedValueOnce(user({ isAgent: false }));
  await expect(answers.answer(request())).rejects.toMatchObject({
    code: "notFound",
  });
  users.findById.mockResolvedValueOnce(user({ isActive: false }));
  await expect(answers.answer(request())).rejects.toMatchObject({
    code: "inactive",
  });
  employees.find.mockResolvedValueOnce(null);
  await expect(answers.answer(request())).rejects.toBeInstanceOf(
    AgentEmployeeError,
  );
});

it("answers through the simulation and releases its slot", async () => {
  const answer = vi.fn().mockResolvedValue("sim");
  const release = vi.fn();
  const { answers, sessions, record } = setup({
    simulation: { answer } as unknown as SimulatedConversationAgent,
  });
  sessions.admit.mockResolvedValue({ release });
  const input = request();

  expect(await answers.answer(input)).toBe("sim");
  expect(input.onAdmitted).toHaveBeenCalled();
  expect(release).toHaveBeenCalled();
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({ answer: "sim", sessionId: null }),
  );
});

it("releases the slot when the simulation fails and tolerates missing hooks", async () => {
  const release = vi.fn();
  const { answers, sessions } = setup({
    simulation: {
      answer: vi.fn().mockRejectedValue(new Error("x")),
    } as unknown as SimulatedConversationAgent,
    recorder: undefined,
  });
  sessions.admit.mockResolvedValue({ release });

  await expect(
    answers.answer(request({ onAdmitted: undefined })),
  ).rejects.toThrow("x");
  expect(release).toHaveBeenCalled();
});

it("runs a session for a person and advances the delivery", async () => {
  mocks.awaitAnswer.mockImplementation(
    async (
      job: unknown,
      options: {
        readonly now: () => Date;
        readonly isWaitingForPerson: () => boolean;
      },
    ) => {
      expect(options.now()).toBeInstanceOf(Date);
      expect(options.isWaitingForPerson()).toBe(true);
      return "answer";
    },
  );
  const isWaitingForPerson = vi.fn().mockReturnValue(true);
  const { answers, sessions, chatSessions, record } = setup({
    isWaitingForPerson,
  });
  const liveAnswer = vi.fn();

  const result = await answers.answer(
    request({ throughSequence: 5, liveAnswer }),
  );

  expect(result).toBe("answer");
  expect(sessions.run).toHaveBeenCalledWith(
    expect.objectContaining({
      confirmationText: "last",
      liveAnswer,
      conversationLabel: "Gruppe „Team“",
    }),
  );
  expect(chatSessions.saveDelivered).toHaveBeenCalledWith("s1", 5);
  expect(isWaitingForPerson).toHaveBeenCalledWith("agent-1", "c1");
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: "s1", chatLabel: "Gruppe „Team“" }),
  );
});

it("uses the direct label and skips confirmation for an agent person", async () => {
  mocks.awaitAnswer.mockImplementation(
    async (
      job: unknown,
      options: {
        readonly now: () => Date;
        readonly isWaitingForPerson: () => boolean;
      },
    ) => {
      expect(options.isWaitingForPerson()).toBe(false);
      return "a";
    },
  );
  const now = vi.fn(() => new Date(0));
  const { answers, sessions, chatSessions } = setup({ now });
  const input = request({
    conversation: { id: "c1", kind: "direct" },
    person: { id: "p", displayName: "Anna", isAgent: true },
  });

  await answers.answer(input);

  const call = sessions.run.mock.calls[0]?.[0] as Record<string, unknown>;
  expect(call).not.toHaveProperty("confirmationText");
  expect(call).not.toHaveProperty("liveAnswer");
  expect(call.conversationLabel).toBe("Chat mit Anna");
  expect(chatSessions.saveDelivered).not.toHaveBeenCalled();
});

it("refuses as busy when no session starts", async () => {
  const { answers, sessions } = setup();
  sessions.run.mockResolvedValueOnce(null);

  await expect(answers.answer(request())).rejects.toMatchObject({
    code: "busy",
  });
});

it("stops the session on abort and logs a failing stop", async () => {
  const controller = new AbortController();
  mocks.awaitAnswer.mockImplementation(async () => {
    controller.abort();
    await Promise.resolve();
    return "a";
  });
  const { answers, sessions } = setup();
  sessions.stopSession.mockRejectedValueOnce(new Error("stop"));

  await answers.answer(request({ signal: controller.signal }));
  await Promise.resolve();
  await Promise.resolve();

  expect(sessions.stopSession).toHaveBeenCalledTimes(1);
  expect(mocks.logged).toHaveBeenCalledWith(
    "AgentConversationAnswers",
    expect.any(Error),
  );
});

it("stops at once when the signal is already aborted", async () => {
  mocks.awaitAnswer.mockResolvedValue("a");
  const controller = new AbortController();
  controller.abort();
  const { answers, sessions } = setup();

  await answers.answer(request({ signal: controller.signal }));

  expect(sessions.stopSession).toHaveBeenCalledTimes(1);
});

it("removes the abort listener when waiting fails", async () => {
  mocks.awaitAnswer.mockRejectedValue(new Error("timeout"));
  const { answers } = setup();

  await expect(
    answers.answer(request({ signal: new AbortController().signal })),
  ).rejects.toThrow("timeout");
});

it("steers a running answer", async () => {
  const { answers, sessions, chatSessions } = setup();

  expect(await answers.steer(request({ throughSequence: 3 }))).toBe(true);
  expect(sessions.steerChat).toHaveBeenCalledWith(
    { id: "agent-1" },
    { purpose: "conversation", conversationId: "c1" },
    "prompt",
    "last",
  );
  expect(chatSessions.saveDelivered).toHaveBeenCalledWith("s1", 3);
});

it("steers for an agent person without a confirmation text", async () => {
  const { answers, sessions, conversations, chatSessions } = setup();
  conversations.find.mockResolvedValueOnce(null);

  await answers.steer(
    request({ person: { id: "p", displayName: "A", isAgent: true } }),
  );

  expect(sessions.steerChat.mock.calls[0]?.[3]).toBeUndefined();
  expect(chatSessions.saveDelivered).not.toHaveBeenCalled();
});

it("does not steer in the simulation or without a taker", async () => {
  const simulated = setup({
    simulation: {} as unknown as SimulatedConversationAgent,
  });
  expect(await simulated.answers.steer(request())).toBe(false);

  const idle = setup();
  idle.sessions.steerChat.mockResolvedValueOnce(false);
  expect(await idle.answers.steer(request())).toBe(false);
  expect(idle.conversations.find).not.toHaveBeenCalled();
});

it("cancels a tool of an agent only", async () => {
  const { answers, users, sessions } = setup();

  expect(await answers.cancelTool("agent-1", "c1")).toBe(true);
  expect(sessions.cancelChatTool).toHaveBeenCalled();
  users.findById.mockResolvedValueOnce(user({ isAgent: false }));
  expect(await answers.cancelTool("x", "c1")).toBe(false);
  users.findById.mockResolvedValueOnce(null);
  expect(await answers.cancelTool("x", "c1")).toBe(false);
});

it("reports what the session received", async () => {
  const { answers, conversations } = setup();

  expect(await answers.deliveredThrough("agent-1", "c1")).toBe(7);
  conversations.find.mockResolvedValueOnce(null);
  expect(await answers.deliveredThrough("agent-1", "c1")).toBe(0);
});
