import { beforeEach, expect, it, vi } from "vitest";

import {
  buildEmployeeBrief,
  buildEmployeeRun,
  chatInteractionsFor,
  chatScopeOf,
  markLogbookSeen,
  recordEmployeeAnswer,
} from "./AgentEmployeeJobRun";

import type { StoredAgentEmployee } from "@/backend/database/repositories/employee/AgentEmployeeRepository";
import type { User } from "@/definition/User";
import type { AgentChatContext } from "./AgentChatContext";
import type {
  AgentEmployeeSessionDependencies,
  AgentJobRequest,
} from "./AgentEmployeeSessionTypes";
import type { EmployeeRunSpec } from "./AgentEmployeeJobRun";

const mocks = vi.hoisted(() => ({
  logged: vi.fn(),
  instructions: vi.fn(),
  accessRun: vi.fn(),
  chatTools: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: (origin: string, work: () => Promise<unknown>) =>
    work(),
}));
vi.mock("./AgentEmployeeAccessRun", () => ({
  employeeAccessRun: mocks.accessRun,
}));
vi.mock("./AgentEmployeeAssignments", () => ({
  agentIdentity: async () => ({ model: "m" }),
}));
vi.mock("./AgentEmployeeChatTools", () => ({ chatToolsOf: mocks.chatTools }));
vi.mock("./AgentEmployeeInstructions", () => ({
  createAgentEmployeeInstructions: mocks.instructions,
}));

const agent = {
  id: "a1",
  displayName: "Pia",
  isActive: true,
  isAgent: true,
} as unknown as User;
const person = { id: "p1", displayName: "Olaf" } as unknown as User;
const employee = {
  soul: "soul",
  instructions: "ins",
  access: "standard",
  hasAdministratorRights: false,
  disabledToolGroups: [],
} as unknown as StoredAgentEmployee;

function request(overrides: Partial<AgentJobRequest> = {}): AgentJobRequest {
  return {
    agent,
    employee,
    person,
    purpose: "chat",
    text: "hi",
    clientMessageId: null,
    ...overrides,
  } as unknown as AgentJobRequest;
}

function dependencies(
  extra: Record<string, unknown> = {},
): AgentEmployeeSessionDependencies {
  return {
    languages: { findByUserId: async () => ({ language: "en" }) },
    users: { findById: async () => agent },
    store: { employees: () => ({ find: async () => employee }) },
    messages: { messages: async () => [] },
    memory: { search: vi.fn().mockResolvedValue(["found"]) },
    ...extra,
  } as unknown as AgentEmployeeSessionDependencies;
}

function contextOf(isChat: boolean): AgentChatContext {
  return {
    forJob: async () => ({
      isChat,
      audience: "aud",
      memory: "mem",
      dream: "dream",
      related: [],
      history: "hist",
      summary: "sum",
    }),
  } as unknown as AgentChatContext;
}

beforeEach(() => {
  mocks.logged.mockReset();
  mocks.instructions.mockReset().mockReturnValue("INSTRUCTIONS");
  mocks.accessRun.mockReset().mockResolvedValue({ access: true });
  mocks.chatTools.mockReset().mockReturnValue({ tools: true });
});

it("builds the brief of a chat with recipes and logbook", async () => {
  const hint = vi.fn().mockResolvedValue({ line: "hint", newest: 4 });
  const brief = vi.fn().mockResolvedValue({ recipes: [1] });
  const deps = dependencies({
    logbook: () => ({ hint }),
    recipes: { brief },
    today: () => "2026-01-01",
  });

  const result = await buildEmployeeBrief(
    { dependencies: deps, context: contextOf(true) },
    request(),
    "s1",
  );

  expect(result.logbookNewest).toBe(4);
  expect(result.audience).toBe("aud");
  expect(result.brief.prompt).toMatchObject({
    personName: "Olaf",
    interfaceLanguage: "en",
    today: "2026-01-01",
  });
  expect(mocks.instructions).toHaveBeenCalledWith(
    expect.objectContaining({
      personName: "Olaf",
      hasLogbook: true,
      logbookHint: "hint",
      recipes: { recipes: [1] },
    }),
  );
});

it("builds the brief of a run of the agent's own", async () => {
  const deps = dependencies({ languages: { findByUserId: async () => null } });

  const result = await buildEmployeeBrief(
    { dependencies: deps, context: contextOf(false) },
    request({ purpose: "learning" as never, person: null }),
    "s1",
  );

  expect(result.logbookNewest).toBe(0);
  expect(result.brief.prompt).toMatchObject({
    personName: "Pia",
    interfaceLanguage: "de",
  });
  expect(result.brief.prompt.today).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  const input = mocks.instructions.mock.calls[0]?.[0] as Record<
    string,
    unknown
  >;
  expect(input.personName).toBeNull();
  expect(input.hasLogbook).toBe(false);
  expect("recipes" in input).toBe(false);
});

it("leaves recipes and the logbook hint out when reading fails", async () => {
  const hint = vi.fn().mockRejectedValue(new Error("hint"));
  const brief = vi.fn().mockRejectedValue(new Error("recipes"));
  const deps = dependencies({ logbook: () => ({ hint }), recipes: { brief } });

  const result = await buildEmployeeBrief(
    { dependencies: deps, context: contextOf(true) },
    request(),
    "s1",
  );

  expect(result.logbookNewest).toBe(0);
  expect(mocks.logged).toHaveBeenCalledTimes(2);
  expect(mocks.instructions).toHaveBeenCalledWith(
    expect.objectContaining({ logbookHint: null }),
  );
});

it("treats a missing logbook as none for chats", async () => {
  const deps = dependencies({ logbook: () => null });

  const result = await buildEmployeeBrief(
    { dependencies: deps, context: contextOf(true) },
    request(),
    "s1",
  );

  expect(result.logbookNewest).toBe(0);
});

it("names no person for a chat without one", async () => {
  await buildEmployeeBrief(
    { dependencies: dependencies(), context: contextOf(true) },
    request({ person: null }),
    "s1",
  );

  expect(mocks.instructions).toHaveBeenCalledWith(
    expect.objectContaining({ personName: null }),
  );
});

it("marks the logbook as seen", async () => {
  const markSeen = vi.fn().mockResolvedValue(undefined);

  await markLogbookSeen(
    dependencies({ logbook: () => ({ markSeen }) }),
    "s1",
    3,
  );
  await markLogbookSeen(
    dependencies({ logbook: () => ({ markSeen }) }),
    "s1",
    0,
  );
  await markLogbookSeen(dependencies(), "s1", 3);

  expect(markSeen).toHaveBeenCalledTimes(1);
  expect(markSeen).toHaveBeenCalledWith("s1", 3);
});

it("logs a failed note of the logbook", async () => {
  const markSeen = vi.fn().mockRejectedValue(new Error("x"));

  await markLogbookSeen(
    dependencies({ logbook: () => ({ markSeen }) }),
    "s1",
    3,
  );

  expect(mocks.logged).toHaveBeenCalledTimes(1);
});

it("binds the chat interactions to the chat", () => {
  const bind = vi.fn((id: string, bound: unknown) => bound);
  const deps = dependencies({
    chatQuestions: () => ({ bind }),
    chatTasks: () => ({ bind }),
    chatHistory: { bind },
  });
  const direct = {
    scope: { agentId: "a1", conversationId: null },
    own: { sessionId: "s", kind: "direct", chatId: "p1" },
  } as const;
  const group = {
    scope: direct.scope,
    own: { sessionId: "s", kind: "group", chatId: "g1", askerId: "p1" },
  } as const;
  const bare = {
    scope: direct.scope,
    own: { sessionId: "s", kind: "group", chatId: "g1" },
  } as const;

  expect(chatInteractionsFor(deps, agent, direct)).toEqual({
    interactions: { kind: "direct", personId: "p1" },
    chatTasks: { kind: "direct", personId: "p1" },
    history: { kind: "direct", personId: "p1" },
  });
  expect(chatInteractionsFor(deps, agent, group)).toEqual({
    interactions: { kind: "conversation", conversationId: "g1", askerId: "p1" },
    chatTasks: { kind: "conversation", conversationId: "g1", askerId: "p1" },
    history: { kind: "conversation", conversationId: "g1" },
  });
  expect(chatInteractionsFor(deps, agent, bare).interactions).toMatchObject({
    askerId: null,
  });
});

it("offers no interactions without a chat or services", () => {
  const none = { scope: { agentId: "a1", conversationId: null }, own: null };
  const own = {
    scope: none.scope,
    own: { sessionId: "s", kind: "direct" as const, chatId: "p1" },
  };

  expect(chatInteractionsFor(dependencies(), agent, none)).toEqual({});
  expect(
    chatInteractionsFor(
      dependencies({ chatQuestions: () => null, chatTasks: () => null }),
      agent,
      own,
    ),
  ).toEqual({});
});

it("scopes the chat of a job", () => {
  expect(
    chatScopeOf(
      request({ purpose: "conversation", conversationId: "g1" }),
      "s1",
    ),
  ).toEqual({
    scope: { agentId: "a1", conversationId: "g1" },
    own: { sessionId: "s1", kind: "group", chatId: "g1", askerId: "p1" },
  });
  expect(
    chatScopeOf(
      request({
        purpose: "conversation",
        conversationId: "g1",
        person: { ...agent },
      }),
      "s1",
    ).own,
  ).not.toHaveProperty("askerId");
  expect(
    chatScopeOf(
      request({ purpose: "conversation", conversationId: "g1", person: null }),
      "s1",
    ).own,
  ).not.toHaveProperty("askerId");
  expect(chatScopeOf(request({ purpose: "conversation" }), "s1")).toEqual({
    scope: { agentId: "a1", conversationId: null },
    own: null,
  });
  expect(chatScopeOf(request(), "s1")).toEqual({
    scope: { agentId: "a1", conversationId: null },
    own: { sessionId: "s1", kind: "direct", chatId: "p1" },
  });
  expect(chatScopeOf(request({ person: null }), "s1").own).toBeNull();
});

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function transcript(...roles: string[]): { role: string; content: string }[] {
  return roles.map((role, index) => ({ role, content: `${role}${index}` }));
}

it("records the finished answer of a direct chat", async () => {
  const record = vi.fn().mockResolvedValue(undefined);
  const messages = vi
    .fn()
    .mockResolvedValueOnce(
      transcript("user", "assistant", "user", "user", "assistant"),
    )
    .mockResolvedValueOnce(transcript("user", "assistant"));
  const deps = dependencies({ recorder: { record }, messages: { messages } });

  recordEmployeeAnswer(deps, request(), "s1");
  recordEmployeeAnswer(deps, request(), "s1");
  await flush();

  expect(record.mock.calls[0]?.[0]).toMatchObject({
    message: "user2\n\nuser3",
    answer: "assistant4",
    chatLabel: "Chat mit Olaf",
  });
  expect(record.mock.calls[1]?.[0]).toMatchObject({
    message: "user0",
    answer: "assistant1",
  });
});

it("records nothing when there is no answer to record", async () => {
  const record = vi.fn();
  const messages = vi.fn().mockResolvedValue(transcript("user"));

  recordEmployeeAnswer(
    dependencies({ recorder: { record }, messages: { messages } }),
    request(),
    "s1",
  );
  recordEmployeeAnswer(
    dependencies({ recorder: { record } }),
    request({ purpose: "conversation" }),
    "s1",
  );
  recordEmployeeAnswer(
    dependencies({ recorder: { record } }),
    request({ person: null }),
    "s1",
  );
  recordEmployeeAnswer(dependencies(), request(), "s1");
  await flush();

  expect(record).not.toHaveBeenCalled();
});

it("logs a failed recording", async () => {
  const messages = vi.fn().mockRejectedValue(new Error("db"));

  recordEmployeeAnswer(
    dependencies({ recorder: { record: vi.fn() }, messages: { messages } }),
    request(),
    "s1",
  );
  await flush();

  expect(mocks.logged).toHaveBeenCalledTimes(1);
});

const spec: EmployeeRunSpec = {
  assignment: {} as unknown as EmployeeRunSpec["assignment"],
  audience: "aud" as unknown as EmployeeRunSpec["audience"],
  keptSession: undefined,
  chat: { scope: { agentId: "a1", conversationId: null }, own: null },
  connectionId: "c1",
};

it("builds the run of a fresh session", async () => {
  const deps = dependencies();

  const run = await buildEmployeeRun(deps, agent, employee, spec);

  expect(run).toMatchObject({
    tools: true,
    access: true,
    isFreshSession: true,
  });
  expect(run).not.toHaveProperty("keptSession");
  await expect(run.requireCurrent()).resolves.toBeUndefined();
  await expect(run.requireConnection?.("c1")).resolves.toBeUndefined();
  await expect(run.requireConnection?.("c2")).rejects.toThrow();
  await expect(run.searchMemory?.("q")).resolves.toEqual({
    entries: ["found"],
  });
});

it("builds the run of a kept session and rejects an outdated agent", async () => {
  const keptSession = { id: "k" } as unknown as EmployeeRunSpec["keptSession"];
  const run = await buildEmployeeRun(dependencies(), agent, employee, {
    ...spec,
    keptSession,
  });

  expect(run).toMatchObject({ keptSession });
  expect(run).not.toHaveProperty("isFreshSession");

  const inactive = await buildEmployeeRun(
    dependencies({
      users: { findById: async () => ({ ...agent, isActive: false }) },
    }),
    agent,
    employee,
    spec,
  );
  const notAgent = await buildEmployeeRun(
    dependencies({
      users: { findById: async () => ({ ...agent, isAgent: false }) },
    }),
    agent,
    employee,
    spec,
  );
  const gone = await buildEmployeeRun(
    dependencies({ users: { findById: async () => null } }),
    agent,
    employee,
    spec,
  );
  const noEmployee = await buildEmployeeRun(
    dependencies({ store: { employees: () => ({ find: async () => null }) } }),
    agent,
    employee,
    spec,
  );
  for (const broken of [inactive, notAgent, gone, noEmployee])
    await expect(broken.requireCurrent()).rejects.toThrow();
});
