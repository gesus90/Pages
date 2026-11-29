import { expect, it, vi } from "vitest";

import {
  assignmentOf,
  buildEmployeeBrief,
  buildEmployeeRun,
  chatModelOf,
  recordEmployeeAnswer,
} from "./AgentEmployeeSessionLaunch";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const mocks = vi.hoisted(() => ({
  logged: vi.fn(),
  instructions: vi.fn((input: unknown) => ({ instructions: input })),
  employeeAssignment: vi.fn(),
  accessRun: vi.fn(async () => ({ runner: "runner" })),
  interactions: vi.fn(() => ({ history: "h" })),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: async (...input: [string, () => Promise<void>]) =>
    input[1](),
}));
vi.mock("./AgentEmployeeJobRun", () => ({
  chatInteractionsFor: mocks.interactions,
}));
vi.mock("./AgentEmployeeAccessRun", () => ({
  employeeAccessRun: mocks.accessRun,
}));
vi.mock("./AgentEmployeeInstructions", () => ({
  createAgentEmployeeInstructions: mocks.instructions,
}));
vi.mock("./AgentEmployeeAssignments", () => ({
  agentIdentity: async () => ({ position: "P", roleName: "R" }),
  employeeAssignment: mocks.employeeAssignment,
}));
vi.mock("./AgentEmployeeChatTools", () => ({
  chatToolsOf: () => ({ chatTool: 1 }),
  imageToolOf: () => ({ imageTool: 1 }),
  mediaToolOf: () => ({ mediaTool: 1 }),
  answerFileToolOf: () => ({ answerFileTool: 1 }),
  attachmentToolOf: (attachments: unknown) => ({ attachmentTool: attachments }),
}));

const agent = { id: "a", displayName: "Bot" };
const person = { id: "p", displayName: "Ada" };
const employee = {
  soul: "s",
  instructions: "i",
  access: "read_only",
  hasAdministratorRights: false,
  disabledToolGroups: [],
};

function chatRequest(extra: Record<string, unknown> = {}): never {
  return doubleOf<never>({
    agent,
    employee,
    person,
    purpose: "chat",
    text: "hi",
    ...extra,
  });
}

function chatContext(isChat: boolean): never {
  return doubleOf<never>({
    forJob: vi.fn(async () => ({
      audience: { people: [] },
      memory: "m",
      dream: "d",
      related: [],
      history: [],
      summary: null,
      isChat,
    })),
  });
}

function inputOf(call: number): Record<string, unknown> {
  const calls = mocks.instructions.mock.calls as unknown as [unknown][];
  return calls[call]?.[0] as Record<string, unknown>;
}

it("builds the brief of a chat with recipes, logbook and language", async () => {
  mocks.instructions.mockClear();
  const dependencies = doubleOf<never>({
    languages: { findByUserId: async () => ({ language: "en" }) },
    recipes: { brief: async () => "recipes" },
    logbook: () => ({ hint: async () => ({ line: "line", newest: 4 }) }),
    today: () => "2026-01-02",
  });

  const result = await buildEmployeeBrief(
    dependencies,
    chatContext(true),
    chatRequest({ isVoiceCall: true }),
    "s",
  );

  expect(result.logbookNewest).toBe(4);
  expect(result.brief.keepsContext).toBe(false);
  expect(result.brief.prompt).toMatchObject({
    personName: "Ada",
    interfaceLanguage: "en",
    today: "2026-01-02",
  });
  expect(inputOf(0)).toMatchObject({
    personName: "Ada",
    hasLogbook: true,
    logbookHint: "line",
    recipes: "recipes",
    isVoiceCall: true,
  });
});

it("builds the brief of an own run without optional services", async () => {
  mocks.instructions.mockClear();

  const result = await buildEmployeeBrief(
    doubleOf<never>({ languages: { findByUserId: async () => null } }),
    chatContext(false),
    chatRequest({ person: null, purpose: "dream" }),
    "s",
  );

  expect(result.logbookNewest).toBe(0);
  expect(result.brief.prompt).toMatchObject({
    personName: "Bot",
    interfaceLanguage: "de",
  });
  expect(result.brief.prompt.today).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  expect(inputOf(0)).toMatchObject({ personName: null, hasLogbook: false });
  expect(inputOf(0)).not.toHaveProperty("recipes");
  expect(inputOf(0)).not.toHaveProperty("isVoiceCall");
});

it("builds a chat brief when the person has no language and no logbook", async () => {
  mocks.instructions.mockClear();
  const dependencies = doubleOf<never>({
    languages: { findByUserId: async () => ({ language: undefined }) },
    logbook: () => null,
    recipes: { brief: async () => "r" },
  });

  await buildEmployeeBrief(
    dependencies,
    chatContext(true),
    chatRequest({ person: { id: "p", displayName: "Ada" } }),
    "s",
  );
  const result = await buildEmployeeBrief(
    dependencies,
    chatContext(true),
    chatRequest({ person: null }),
    "s",
  );

  expect(inputOf(0)).toMatchObject({ hasLogbook: false });
  expect(result.brief.prompt).toMatchObject({ personName: "Bot" });
});

it("survives failing recipes and logbook", async () => {
  mocks.logged.mockClear();
  const dependencies = doubleOf<never>({
    languages: { findByUserId: async () => null },
    recipes: {
      brief: async () => {
        throw new Error("recipes");
      },
    },
    logbook: () => ({
      hint: async () => {
        throw new Error("logbook");
      },
    }),
  });

  const result = await buildEmployeeBrief(
    dependencies,
    chatContext(true),
    chatRequest(),
    "s",
  );

  expect(result.logbookNewest).toBe(0);
  expect(mocks.logged).toHaveBeenCalledTimes(2);
});

it("skips the logbook for an own run", async () => {
  const hint = vi.fn();

  await buildEmployeeBrief(
    doubleOf<never>({
      languages: { findByUserId: async () => null },
      logbook: () => ({ hint }),
    }),
    chatContext(false),
    chatRequest({ purpose: "dream" }),
    "s",
  );

  expect(hint).not.toHaveBeenCalled();
});

function modelDependencies(find: () => Promise<unknown>): never {
  return doubleOf<never>({ store: { chatModels: () => ({ find }) } });
}

it("reads the model chosen for a chat", async () => {
  const stored = { connectionId: "c", model: "m", reasoningEffort: "low" };

  expect(
    await chatModelOf(
      modelDependencies(async () => stored),
      chatRequest(),
    ),
  ).toEqual(stored);
  expect(
    await chatModelOf(
      modelDependencies(async () => null),
      chatRequest(),
    ),
  ).toBeUndefined();
  expect(
    await chatModelOf(
      modelDependencies(async () => stored),
      chatRequest({ purpose: "dream" }),
    ),
  ).toBeUndefined();
});

it("answers with the own model when the read fails", async () => {
  const failing = modelDependencies(async () => {
    throw new Error("db");
  });

  expect(await chatModelOf(failing, chatRequest())).toBeUndefined();
  expect(mocks.logged).toHaveBeenCalled();
});

function assignmentModels(effort: string | null): never {
  return doubleOf<never>({ fastestReasoningEffort: vi.fn(async () => effort) });
}

const baseAssignment = {
  reasoningEffort: "high",
  model: "m",
  connection: { id: "c" },
};

it("keeps the assignment of a normal round", async () => {
  mocks.employeeAssignment.mockResolvedValue(baseAssignment);

  expect(
    await assignmentOf(
      doubleOf<never>({ models: assignmentModels("low") }),
      employee as never,
      undefined,
      false,
    ),
  ).toBe(baseAssignment);
});

it("keeps the assignment of a call without a faster level", async () => {
  mocks.employeeAssignment.mockResolvedValue(baseAssignment);
  const call = (
    effort: string | null,
    current = baseAssignment,
  ): Promise<unknown> => {
    mocks.employeeAssignment.mockResolvedValue(current);
    return assignmentOf(
      doubleOf<never>({ models: assignmentModels(effort) }),
      employee as never,
      undefined,
      true,
    );
  };

  expect(await call(null)).toBe(baseAssignment);
  expect(await call("high")).toBe(baseAssignment);
  const none = { ...baseAssignment, reasoningEffort: "none" };
  expect(await call("low", none)).toBe(none);
});

it("resolves the assignment again with the fastest level of a call", async () => {
  mocks.employeeAssignment
    .mockResolvedValueOnce(baseAssignment)
    .mockResolvedValueOnce("faster");

  const result = await assignmentOf(
    doubleOf<never>({ models: assignmentModels("low") }),
    employee as never,
    undefined,
    true,
  );

  expect(result).toBe("faster");
  expect(mocks.employeeAssignment).toHaveBeenLastCalledWith(
    expect.anything(),
    employee,
    { connectionId: "c", model: "m", reasoningEffort: "low" },
  );
});

function recorderDependencies(
  transcript: { role: string; content: string }[],
  record = vi.fn(async () => undefined),
): { dependencies: never; record: ReturnType<typeof vi.fn> } {
  return {
    dependencies: doubleOf<never>({
      recorder: { record },
      messages: { messages: vi.fn(async () => transcript) },
    }),
    record,
  };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

it("records the answer with the messages since the previous answer", async () => {
  const { dependencies, record } = recorderDependencies([
    { role: "user", content: "old" },
    { role: "assistant", content: "old answer" },
    { role: "user", content: "one" },
    { role: "user", content: "two" },
    { role: "assistant", content: "answer" },
  ]);

  recordEmployeeAnswer(dependencies, chatRequest(), "s");
  await settle();

  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      message: "one\n\ntwo",
      answer: "answer",
      chatLabel: "Chat mit Ada",
      sessionId: "s",
    }),
  );
});

it("records the first answer with all earlier messages", async () => {
  const { dependencies, record } = recorderDependencies([
    { role: "user", content: "one" },
    { role: "assistant", content: "answer" },
  ]);

  recordEmployeeAnswer(dependencies, chatRequest(), "s");
  await settle();

  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({ message: "one" }),
  );
});

it("records nothing without an answer, recorder, person or direct chat", async () => {
  const { dependencies, record } = recorderDependencies([
    { role: "user", content: "one" },
  ]);

  recordEmployeeAnswer(dependencies, chatRequest(), "s");
  recordEmployeeAnswer(doubleOf<never>({ messages: {} }), chatRequest(), "s");
  recordEmployeeAnswer(dependencies, chatRequest({ person: null }), "s");
  recordEmployeeAnswer(dependencies, chatRequest({ purpose: "dream" }), "s");
  await settle();

  expect(record).not.toHaveBeenCalled();
});

it("logs a failing record", async () => {
  mocks.logged.mockClear();
  const { dependencies } = recorderDependencies(
    [{ role: "assistant", content: "a" }],
    vi.fn(async () => {
      throw new Error("record");
    }),
  );

  recordEmployeeAnswer(dependencies, chatRequest(), "s");
  await settle();

  expect(mocks.logged).toHaveBeenCalledOnce();
});

function runJob(keptSession?: unknown): Parameters<typeof buildEmployeeRun>[3] {
  return {
    assignment: doubleOf<never>({ connection: { provider: "x" } }),
    audience: doubleOf<never>({ people: [] }),
    keptSession: keptSession as never,
    chat: doubleOf<never>({ scope: { conversationId: "c" }, own: null }),
    connectionId: "conn",
  };
}

it("builds the run of a fresh session", async () => {
  const search = vi.fn(async () => ["entry"]);
  const requireCurrent = vi.fn(async () => undefined);

  const run = await buildEmployeeRun(
    doubleOf<never>({ memory: { search }, attachments: () => "att" }),
    requireCurrent,
    { agent: agent as never, employee: employee as never },
    runJob(),
  );

  expect(run).toMatchObject({
    chatTool: 1,
    imageTool: 1,
    mediaTool: 1,
    answerFileTool: 1,
    attachmentTool: "att",
    isFreshSession: true,
    runner: "runner",
    requireCurrent,
  });
  expect(run).not.toHaveProperty("keptSession");
  await expect(run.requireConnection?.("conn")).resolves.toBeUndefined();
  await expect(run.requireConnection?.("other")).rejects.toMatchObject({
    code: "contextChanged",
  });
  expect(await run.searchMemory?.("q")).toEqual({ entries: ["entry"] });
});

it("builds the run of a kept session", async () => {
  const run = await buildEmployeeRun(
    doubleOf<never>({ memory: {} }),
    async () => undefined,
    { agent: agent as never, employee: employee as never },
    runJob("kept"),
  );

  expect(run).toMatchObject({ keptSession: "kept" });
  expect(run).not.toHaveProperty("isFreshSession");
});
