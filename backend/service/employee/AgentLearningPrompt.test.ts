import { beforeEach, expect, it, vi } from "vitest";

import { createDreamMessage, readDreamAnswer } from "./AgentLearningPrompt";

import type { AgentDreamInput } from "./AgentLearningPrompt";

const mocks = vi.hoisted(() => ({ readJsonObject: vi.fn() }));

vi.mock("./AgentEmployeeText", () => ({
  stripCredentials: (text: string) => text.replaceAll("secret", "[x]"),
}));
vi.mock("./AgentMemoryPrompt", () => ({
  readJsonObject: mocks.readJsonObject,
}));

function input(overrides: Partial<AgentDreamInput> = {}): AgentDreamInput {
  return {
    dream: "d",
    topics: [{ title: "T", text: "x" }],
    sources: [],
    logbook: [],
    toolUse: { tools: [], repeated: [], failures: [], trace: [] },
    recipes: [],
    today: "2026-05-05",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

it("builds the message with its data sections", () => {
  const message = createDreamMessage(
    input({
      sources: [
        { kind: "chat", at: "t1", origin: "o", text: "hello secret" },
      ] as never,
      logbook: [
        {
          kind: "fact",
          text: "a secret",
          chat: "c",
          at: "2026-01-01T10:20:30Z",
        },
      ],
      toolUse: {
        tools: [{ tool: "x", calls: 2, failures: 1 }],
        repeated: [
          { tool: "x", input: "i", output: "o", error: null, calls: 3 },
        ],
        failures: [{ tool: "x", input: "i", output: "", error: "bad" }],
        trace: ["x(i)"],
      },
    }),
  );

  expect(message).toContain("heute 2026-05-05");
  expect(message).toContain('"nr":1');
  expect(message).toContain('"zeit":"2026-01-01T10:20"');
  expect(message).toContain("a [x]");
  expect(message).toContain("hello [x]");
  expect(message).toContain("Wiederholt (3×)");
  expect(message).toContain("Fehlschlag:");
  expect(message).toContain("Ablauf: x(i)");
});

it("keeps the newest sources within the budget", () => {
  const sources = Array.from({ length: 30 }, (_, index) => ({
    kind: "chat",
    at: String(index),
    origin: "o",
    text: "x".repeat(2_000),
  }));

  const message = createDreamMessage(input({ sources: sources as never }));

  expect(message).toContain('"at":"29"');
  expect(message).not.toContain('"at":"0"');
});

it("keeps the logbook and tool lines within their budgets", () => {
  const logbook = Array.from({ length: 200 }, () => ({
    kind: "fact",
    text: "y".repeat(500),
    chat: "c",
    at: "2026-01-01T00:00:00Z",
  }));
  const trace = Array.from({ length: 500 }, () => "z".repeat(100));

  const message = createDreamMessage(
    input({
      logbook,
      toolUse: { tools: [], repeated: [], failures: [], trace },
    }),
  );

  expect(message.length).toBeLessThan(90_000);
  expect(message).not.toContain('"nr":200');
});

it("returns null for an unreadable answer", () => {
  mocks.readJsonObject.mockReturnValue("nope");

  expect(readDreamAnswer("x", "2026-01-01")).toBeNull();
});

it("reads an empty object as an empty answer", () => {
  mocks.readJsonObject.mockReturnValue({});

  expect(readDreamAnswer("x", "2026-01-01")).toEqual({
    topics: [],
    discarded: [],
    lessons: [],
    recipes: [],
    dropRecipes: [],
  });
});

it("reads topics, lessons, recipes, numbers and names", () => {
  mocks.readJsonObject.mockReturnValue({
    memory: [
      {
        title: "Topic",
        about: "a secret",
        status: "s secret",
        nextStep: "n secret",
        tickets: [" ab-12 ", "bad", "X1-3"],
        wikiPages: ["page-1", "bad id!"],
        entries: [1],
      },
      "invalid",
    ],
    discard: [1, 2.5, 0, "3", 4],
    lessons: [
      { text: "L secret", evidence: "E secret", date: "2026-02-02" },
      { text: "L2", evidence: "E2" },
      { text: "" },
    ],
    recipes: [{ name: "r", kind: "flow", summary: "s" }, { name: "" }],
    dropRecipes: ["a", 5, "b"],
  });

  const result = readDreamAnswer("x", "2026-01-01");

  expect(result?.topics).toEqual([
    {
      title: "Topic",
      about: "a [x]",
      status: "s [x]",
      nextStep: "n [x]",
      tickets: ["AB-12", "X1-3"],
      wikiPages: ["page-1"],
      isDone: false,
      entries: [1],
    },
  ]);
  expect(result?.discarded).toEqual([1, 4]);
  expect(result?.lessons).toEqual([
    { text: "L [x]", evidence: "E [x]", date: "2026-02-02" },
    { text: "L2", evidence: "E2", date: "2026-01-01" },
  ]);
  expect(result?.recipes).toHaveLength(1);
  expect(result?.recipes[0]).toMatchObject({
    name: "r",
    keywords: [],
    steps: [],
  });
  expect(result?.dropRecipes).toEqual(["a", "b"]);
});

it("limits topics, lessons, recipes and names per run", () => {
  mocks.readJsonObject.mockReturnValue({
    memory: Array.from({ length: 20 }, (_, index) => ({ title: `t${index}` })),
    lessons: Array.from({ length: 30 }, () => ({ text: "l", evidence: "e" })),
    recipes: Array.from({ length: 10 }, (_, index) => ({
      name: `r${index}`,
      kind: "knowledge",
      summary: "s",
    })),
    dropRecipes: Array.from({ length: 10 }, (_, index) => `n${index}`),
  });

  const result = readDreamAnswer("x", "2026-01-01");

  expect(result?.topics).toHaveLength(12);
  expect(result?.lessons).toHaveLength(20);
  expect(result?.recipes).toHaveLength(6);
  expect(result?.dropRecipes).toHaveLength(6);
});
