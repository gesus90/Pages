import { expect, it, vi } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";
import { AutomationAgentBusyError } from "@/backend/service/automation/AutomationAgentWorker";
import { CONVERSATION_TEXT_MAXIMUM_LENGTH } from "@/definition/Conversation";

import { AgentAutomationTurns } from "./AgentAutomationTurns";

import type { AgentAutomationTurnDependencies } from "./AgentAutomationTurns";
import type { AutomationTarget } from "./AgentAutomationTarget";
import type { SimulatedConversationAgent } from "@/backend/agents/simulation/SimulatedConversationAgent";
import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  awaitAnswer: vi.fn(),
}));

vi.mock("./AgentAutomationTarget", () => ({
  AgentAutomationTarget: class {
    public resolve = mocks.resolve;
  },
}));
vi.mock("./AgentJobAnswer", () => ({
  awaitAgentJobAnswer: mocks.awaitAnswer,
}));

function user(overrides: Partial<User> = {}): User {
  return {
    id: "agent-1",
    displayName: "Pica",
    isAgent: true,
    isActive: true,
    ...overrides,
  } as unknown as User;
}

interface Setup {
  readonly turns: AgentAutomationTurns;
  readonly run: ReturnType<typeof vi.fn>;
  readonly findById: ReturnType<typeof vi.fn>;
  readonly find: ReturnType<typeof vi.fn>;
  readonly postResult: ReturnType<typeof vi.fn>;
}

function setup(
  overrides: Partial<AgentAutomationTurnDependencies> = {},
  employee: unknown = { id: "agent-1" },
): Setup {
  const run = vi.fn().mockResolvedValue({
    sessionId: "s1",
    start: { job: { id: "j1" } },
  });
  const findById = vi.fn().mockResolvedValue(user());
  const find = vi.fn().mockResolvedValue(employee);
  const postResult = vi.fn().mockResolvedValue(undefined);
  const dependencies = {
    store: { employees: () => ({ find }) },
    users: { findById },
    sessions: { run, job: vi.fn() },
    messages: { messages: vi.fn() },
    chatPoster: { postResult },
    simulation: null,
    ...overrides,
  } as unknown as AgentAutomationTurnDependencies;
  return {
    turns: new AgentAutomationTurns(dependencies),
    run,
    findById,
    find,
    postResult,
  };
}

const request = {
  agentId: "agent-1",
  creatorId: "owner",
  sessionKey: "key",
  prompt: "Do it",
};

it("refuses an unknown or non-agent user", async () => {
  const { turns, findById } = setup();
  findById.mockResolvedValueOnce(null);

  await expect(turns.start(request)).rejects.toMatchObject({
    code: "notFound",
  });
  findById.mockResolvedValueOnce(user({ isAgent: false }));
  await expect(turns.start(request)).rejects.toBeInstanceOf(AgentEmployeeError);
});

it("refuses an inactive agent", async () => {
  const { turns, findById } = setup();
  findById.mockResolvedValueOnce(user({ isActive: false }));

  await expect(turns.start(request)).rejects.toMatchObject({
    code: "inactive",
  });
});

it("refuses an agent without employee record", async () => {
  const { turns } = setup({}, null);

  await expect(turns.start(request)).rejects.toMatchObject({
    code: "notFound",
  });
});

it("answers through the simulation without a session", async () => {
  const answer = vi.fn().mockResolvedValue("simulated");
  const { turns, run } = setup({
    simulation: { answer } as unknown as SimulatedConversationAgent,
  });
  mocks.resolve.mockResolvedValue({ kind: "own" });

  const turn = await turns.start(request);

  expect(turn.sessionId).toBe("simulation:key");
  expect(answer).toHaveBeenCalledWith({
    agentName: "Pica",
    lastMessage: "Do it",
  });
  expect(run).not.toHaveBeenCalled();
});

it("runs a direct chat turn without posting", async () => {
  const person = user({ id: "p" });
  const { turns, run, postResult } = setup();
  mocks.resolve.mockResolvedValue({ kind: "direct", person });
  mocks.awaitAnswer.mockResolvedValue(" result ");

  const turn = await turns.start(request);
  const answer = await turn.answer;

  expect(turn.sessionId).toBe("s1");
  expect(answer).toBe(" result ");
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({ person, purpose: "chat", isScheduled: true }),
  );
  expect(postResult).not.toHaveBeenCalled();
});

it("posts a group result with the run key and the date source", async () => {
  const group: AutomationTarget = {
    kind: "group",
    conversationId: "c1",
    name: "Team",
    person: null,
  };
  const now = vi.fn(() => new Date("2026-01-01T00:00:00.000Z"));
  const { turns, run, postResult } = setup({ now });
  mocks.resolve.mockResolvedValue(group);
  mocks.awaitAnswer.mockImplementation(
    async (
      job: unknown,
      options: { readonly now: () => Date },
    ): Promise<string> => {
      options.now();
      return "x".repeat(CONVERSATION_TEXT_MAXIMUM_LENGTH + 5);
    },
  );

  const turn = await turns.start({ ...request, runKey: "run" });
  await turn.answer;

  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      purpose: "conversation",
      conversationId: "c1",
      conversationLabel: "Gruppe „Team“",
    }),
  );
  expect(now).toHaveBeenCalled();
  expect(postResult).toHaveBeenCalledWith("agent-1", {
    conversationId: "c1",
    key: "run",
    text: "x".repeat(CONVERSATION_TEXT_MAXIMUM_LENGTH),
  });
});

it("falls back to the session key and skips empty group results", async () => {
  const group: AutomationTarget = {
    kind: "group",
    conversationId: "c1",
    name: "Team",
    person: null,
  };
  const { turns, postResult } = setup();
  mocks.resolve.mockResolvedValue(group);
  mocks.awaitAnswer.mockImplementation(
    async (
      job: unknown,
      options: { readonly now: () => Date },
    ): Promise<string> => {
      expect(options.now()).toBeInstanceOf(Date);
      return "ok";
    },
  );
  const first = await turns.start(request);
  await first.answer;
  expect(postResult).toHaveBeenCalledWith(
    "agent-1",
    expect.objectContaining({ key: "key" }),
  );

  postResult.mockClear();
  mocks.awaitAnswer.mockResolvedValue("   ");
  const second = await turns.start(request);
  await second.answer;
  expect(postResult).not.toHaveBeenCalled();
});

it("works without a chat poster", async () => {
  const group: AutomationTarget = {
    kind: "group",
    conversationId: "c1",
    name: "Team",
    person: null,
  };
  const { turns } = setup({ chatPoster: undefined });
  mocks.resolve.mockResolvedValue(group);
  mocks.awaitAnswer.mockResolvedValue("text");

  const turn = await turns.start(request);

  expect(await turn.answer).toBe("text");
});

it("runs an own session for an owner without chat", async () => {
  const { turns, run } = setup();
  mocks.resolve.mockResolvedValue({ kind: "own" });
  mocks.awaitAnswer.mockResolvedValue("a");

  await turns.start({ ...request, chat: null, conversationId: "x" });

  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      person: null,
      purpose: "automation",
      conversationId: "key",
    }),
  );
});

it("reports a refused session as busy", async () => {
  const { turns, run } = setup();
  mocks.resolve.mockResolvedValue({ kind: "own" });
  run.mockResolvedValueOnce(null);

  await expect(turns.start(request)).rejects.toBeInstanceOf(
    AutomationAgentBusyError,
  );
});

it("maps a busy refusal and passes other errors on", async () => {
  const { turns, run } = setup();
  mocks.resolve.mockResolvedValue({ kind: "own" });
  run.mockRejectedValueOnce(new AgentEmployeeError("busy"));
  await expect(turns.start(request)).rejects.toBeInstanceOf(
    AutomationAgentBusyError,
  );

  const other = new AgentEmployeeError("unavailable");
  run.mockRejectedValueOnce(other);
  await expect(turns.start(request)).rejects.toBe(other);

  const plain = new Error("x");
  run.mockRejectedValueOnce(plain);
  await expect(turns.start(request)).rejects.toBe(plain);
});
