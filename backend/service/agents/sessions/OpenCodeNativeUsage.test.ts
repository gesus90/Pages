import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  parseOpenCodeNativeMessage,
  readOpenCodeNativeUsage,
} from "./OpenCodeNativeUsage";

const database = vi.hoisted(() => ({
  opened: [] as unknown[][],
  all: vi.fn(),
  prepare: vi.fn(),
  close: vi.fn(),
}));

vi.mock("node:sqlite", () => ({
  DatabaseSync: class {
    public prepare = database.prepare;
    public close = database.close;

    public constructor(...args: unknown[]) {
      database.opened.push(args);
    }
  },
}));

function message(overrides: Record<string, unknown> = {}): unknown {
  return {
    role: "assistant",
    providerID: "openrouter",
    modelID: "a/b",
    time: { completed: 5 },
    tokens: {
      input: 1,
      output: 2,
      reasoning: 3,
      cache: { read: 4, write: 5 },
    },
    cost: 0.5,
    ...overrides,
  };
}

describe("parseOpenCodeNativeMessage", () => {
  it("parses a completed billable OpenRouter message", () => {
    expect(parseOpenCodeNativeMessage("s", "m", message())).toEqual({
      sessionId: "s",
      messageId: "m",
      model: "openrouter/a/b",
      tokens: {
        input: 1,
        output: 2,
        reasoning: 3,
        cacheRead: 4,
        cacheWrite: 5,
      },
      nativeCost: 0.5,
    });
  });

  it("has no native cost when none or a non-finite one is reported", () => {
    expect(
      parseOpenCodeNativeMessage("s", "m", message({ cost: undefined }))
        ?.nativeCost,
    ).toBeNull();
    expect(
      parseOpenCodeNativeMessage("s", "m", message({ cost: Infinity }))
        ?.nativeCost,
    ).toBeNull();
  });

  it.each([
    ["not an object", "text"],
    ["an array", []],
    ["null", null],
    ["a user message", message({ role: "user" })],
    ["another provider", message({ providerID: "other" })],
    ["a missing model", message({ modelID: 1 })],
    ["an error", message({ error: {} })],
    ["an unfinished message", message({ time: {} })],
    ["a missing time", message({ time: undefined })],
    ["missing tokens", message({ tokens: undefined })],
    ["missing cache tokens", message({ tokens: { input: 1 } })],
    [
      "a negative count",
      message({
        tokens: {
          input: -1,
          output: 2,
          reasoning: 3,
          cache: { read: 4, write: 5 },
        },
      }),
    ],
    [
      "a missing output",
      message({
        tokens: { input: 1, reasoning: 3, cache: { read: 4, write: 5 } },
      }),
    ],
    [
      "a missing reasoning",
      message({
        tokens: { input: 1, output: 2, cache: { read: 4, write: 5 } },
      }),
    ],
    [
      "a missing cache read",
      message({
        tokens: { input: 1, output: 2, reasoning: 3, cache: { write: 5 } },
      }),
    ],
    [
      "a missing cache write",
      message({
        tokens: { input: 1, output: 2, reasoning: 3, cache: { read: 4 } },
      }),
    ],
  ])("rejects %s", (label, raw) => {
    expect(parseOpenCodeNativeMessage("s", "m", raw)).toBeNull();
  });
});

describe("readOpenCodeNativeUsage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    database.opened.length = 0;
    database.prepare.mockReturnValue({ all: database.all });
  });

  it("reads the related messages read-only and closes the database", () => {
    database.all.mockReturnValue([
      { session_id: "s", id: "m1", data: JSON.stringify(message()) },
      { session_id: "s", id: "m2", data: JSON.stringify({ role: "user" }) },
      { session_id: 1, id: "m3", data: "{}" },
      { session_id: "s", id: 3, data: "{}" },
      { session_id: "s", id: "m4", data: null },
    ]);
    const messages = readOpenCodeNativeUsage("/home/opencode-data", "root");
    expect(messages.map((entry) => entry.messageId)).toEqual(["m1"]);
    expect(database.opened).toEqual([
      ["/home/opencode-data/opencode/opencode.db", { readOnly: true }],
    ]);
    expect(database.all).toHaveBeenCalledWith("root");
    expect(database.close).toHaveBeenCalledTimes(1);
  });

  it("closes the database when a row is not valid JSON", () => {
    database.all.mockReturnValue([{ session_id: "s", id: "m1", data: "{" }]);
    expect(() => readOpenCodeNativeUsage("/home/x", "root")).toThrow();
    expect(database.close).toHaveBeenCalledTimes(1);
  });
});
