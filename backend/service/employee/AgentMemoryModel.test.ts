import { beforeEach, expect, it, vi } from "vitest";

import { AgentSessionMemoryModel } from "./AgentMemoryModel";

import type { AgentDreamInput } from "./AgentLearningPrompt";
import type {
  AgentMemoryCaller,
  AgentSessionMemoryModelDependencies,
} from "./AgentMemoryModel";

const mocks = vi.hoisted(() => ({
  awaitAnswer:
    vi.fn<
      (
        job: unknown,
        waiting: { timeoutMilliseconds: number; now: () => Date },
      ) => Promise<string | null>
    >(),
  topicMessage: vi.fn(() => "topic-text"),
  topicAnswer: vi.fn(() => ["topic"]),
  summaryMessage: vi.fn(() => "summary-text"),
  summaryAnswer: vi.fn(() => "summary"),
  dreamMessage: vi.fn(() => "dream-text"),
  dreamAnswer: vi.fn(() => ({ dream: true })),
  logbookMessage: vi.fn(() => "logbook-text"),
  logbookAnswer: vi.fn(() => ["draft"]),
}));

vi.mock("./AgentJobAnswer", () => ({
  awaitAgentJobAnswer: mocks.awaitAnswer,
}));
vi.mock("./AgentLogbookPrompt", () => ({
  createLogbookMessage: mocks.logbookMessage,
  readLogbookAnswer: mocks.logbookAnswer,
}));
vi.mock("./AgentLearningPrompt", () => ({
  createDreamMessage: mocks.dreamMessage,
  readDreamAnswer: mocks.dreamAnswer,
}));
vi.mock("./AgentMemoryPrompt", () => ({
  createSummaryMessage: mocks.summaryMessage,
  createTopicMessage: mocks.topicMessage,
  readSummaryAnswer: mocks.summaryAnswer,
  readTopicAnswer: mocks.topicAnswer,
}));

/** Casts a partial test double to the type the code under test expects. */
function stub<T>(value: unknown): T {
  return value as T;
}

const caller = {
  agent: { id: "a" },
  employee: {},
} as unknown as AgentMemoryCaller;

function setup(
  extra: Partial<AgentSessionMemoryModelDependencies["sessions"]> = {},
  dependencies: Partial<AgentSessionMemoryModelDependencies> = {},
): { model: AgentSessionMemoryModel; run: ReturnType<typeof vi.fn> } {
  const run = vi.fn(async () => ({
    sessionId: "s",
    start: { job: { id: "j" } },
  }));
  const model = new AgentSessionMemoryModel({
    sessions: { run, job: vi.fn(), ...extra },
    messages: { messages: vi.fn() },
    ...dependencies,
  } as unknown as AgentSessionMemoryModelDependencies);
  return { model, run };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.awaitAnswer.mockResolvedValue("answer");
});

it("asks for topics", async () => {
  const { model, run } = setup();

  const result = await model.topics(caller, {
    topics: [],
    exchange: stub<never>({}),
  });

  expect(result).toEqual(["topic"]);
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({ purpose: "memory", text: "topic-text" }),
  );
  expect(run.mock.calls[0]?.[0]).not.toHaveProperty("modelOverride");
});

it("asks for a summary", async () => {
  const { model } = setup();

  expect(await model.summarize(caller, { previous: null, messages: [] })).toBe(
    "summary",
  );
});

it("asks for a dream run with the long timeout", async () => {
  const { model } = setup();

  const result = await model.dream(
    caller,
    stub<AgentDreamInput>({ today: "2026-01-01" }),
  );

  expect(result).toEqual({ dream: true });
  expect(mocks.awaitAnswer.mock.calls[0]?.[1].timeoutMilliseconds).toBe(
    30 * 60_000,
  );
});

it("asks for logbook entries", async () => {
  const { model } = setup();

  expect(
    await model.logbook(caller, { chat: "c", existing: [], messages: [] }),
  ).toEqual(["draft"]);
});

it("returns null for every call without an answer", async () => {
  mocks.awaitAnswer.mockResolvedValue(null);
  const { model } = setup();

  expect(
    await model.topics(caller, { topics: [], exchange: stub<never>({}) }),
  ).toBeNull();
  expect(
    await model.summarize(caller, { previous: null, messages: [] }),
  ).toBeNull();
  expect(
    await model.dream(caller, stub<AgentDreamInput>({ today: "d" })),
  ).toBeNull();
  expect(
    await model.logbook(caller, { chat: "c", existing: [], messages: [] }),
  ).toBeNull();
});

it("skips the call while the agent works in a chat", async () => {
  const { model, run } = setup({ whenOutOfChats: async () => false });

  expect(
    await model.summarize(caller, { previous: null, messages: [] }),
  ).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

it("runs at once when the caller says so and takes the model override", async () => {
  const whenOutOfChats = vi.fn(async () => false);
  const { model, run } = setup({ whenOutOfChats });
  const override = { connectionId: "c", model: "m" };

  await model.summarize(
    { ...caller, runsNow: true, model: override },
    { previous: null, messages: [] },
  );

  expect(whenOutOfChats).not.toHaveBeenCalled();
  expect(run.mock.calls[0]?.[0].modelOverride).toEqual(override);
});

it("runs when the agent is out of chats", async () => {
  const { model, run } = setup({ whenOutOfChats: async () => true });

  await model.summarize(caller, { previous: null, messages: [] });

  expect(run).toHaveBeenCalledOnce();
});

it("returns null when the session did not start", async () => {
  const { model, run } = setup();
  run.mockResolvedValue(null);

  expect(
    await model.summarize(caller, { previous: null, messages: [] }),
  ).toBeNull();
});

it("reads the clock from the dependencies or the system", async () => {
  const fixed = new Date("2026-01-01T00:00:00Z");
  const custom = setup({}, { now: () => fixed });
  const plain = setup();

  await custom.model.summarize(caller, { previous: null, messages: [] });
  await plain.model.summarize(caller, { previous: null, messages: [] });

  const [, customWaiting] = mocks.awaitAnswer.mock.calls[0] ?? [];
  const [, plainWaiting] = mocks.awaitAnswer.mock.calls[1] ?? [];
  expect(customWaiting.now()).toBe(fixed);
  expect(plainWaiting.now()).toBeInstanceOf(Date);
});
