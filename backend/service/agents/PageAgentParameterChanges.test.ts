import { describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import {
  changePageAgentParameters,
  readPageAgentParameterChanges,
  readPageAgentParameters,
} from "./PageAgentParameterChanges";

import type { AgentParameter } from "@/definition/AgentParameters";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const TEXT: AgentParameter = {
  name: "topic",
  type: "text",
  description: "d",
  isRequired: false,
  defaultValue: null,
};

function rejection(action: () => unknown): AgentOperationError {
  try {
    action();
  } catch (error: unknown) {
    if (error instanceof AgentOperationError) return error;
    throw error;
  }
  throw new Error("no rejection");
}

describe("readPageAgentParameters", () => {
  it("reads valid declarations", () => {
    expect(readPageAgentParameters([TEXT])).toEqual([TEXT]);
  });

  it("refuses non-arrays and overlong lists", () => {
    expect(rejection(() => readPageAgentParameters("x")).code).toBe(
      "INVALID_REQUEST",
    );
    expect(
      rejection(() => readPageAgentParameters(new Array(51).fill(TEXT))).code,
    ).toBe("INVALID_REQUEST");
  });

  it("reports invalid declarations as a configuration problem", () => {
    expect(
      rejection(() => readPageAgentParameters([{ name: "1" }])).details,
    ).toEqual({ reason: "configuration_invalid" });
  });

  it("rethrows unexpected failures", () => {
    const broken = {
      get name(): string {
        throw new TypeError("boom");
      },
    };
    expect(() => readPageAgentParameters([broken])).toThrow(TypeError);
  });
});

describe("readPageAgentParameterChanges", () => {
  it("reads add, update and remove", () => {
    const changes = readPageAgentParameterChanges([
      { action: "add", parameter: TEXT },
      { action: "update", name: "b", fields: { description: "x" } },
      { action: "remove", name: "c" },
    ]);
    expect(changes.map((change) => change.action)).toEqual([
      "add",
      "update",
      "remove",
    ]);
  });

  it.each([
    ["not an array", "x"],
    ["empty", []],
    ["too many", new Array(51).fill({ action: "remove", name: "a" })],
    ["unknown action", [{ action: "x" }]],
    ["bad name type", [{ action: "remove", name: 1 }]],
    ["bad name", [{ action: "remove", name: "1 x" }]],
    ["no fields", [{ action: "update", name: "a", fields: {} }]],
    ["unknown field", [{ action: "update", name: "a", fields: { z: 1 } }]],
    [
      "duplicate names",
      [
        { action: "add", parameter: TEXT },
        { action: "remove", name: "topic" },
      ],
    ],
  ])("refuses %s", (label, input) => {
    expect(rejection(() => readPageAgentParameterChanges(input)).code).toBe(
      "INVALID_REQUEST",
    );
  });
});

describe("changePageAgentParameters", () => {
  const other: AgentParameter = { ...TEXT, name: "other" };

  it("returns the parameters without changes", () => {
    expect(changePageAgentParameters([TEXT], undefined)).toEqual([TEXT]);
  });

  it("adds, updates and removes", () => {
    const result = changePageAgentParameters(
      [TEXT, other],
      [
        { action: "add", parameter: { ...TEXT, name: "third" } },
        { action: "update", name: "topic", fields: { description: "new" } },
        { action: "remove", name: "other" },
      ],
    );
    expect(result.map((entry) => entry.name)).toEqual(["topic", "third"]);
    expect(result[0].description).toBe("new");
  });

  it("conflicts on duplicates and missing names", () => {
    expect(
      rejection(() =>
        changePageAgentParameters([TEXT], [{ action: "add", parameter: TEXT }]),
      ).code,
    ).toBe("CONFLICT");
    expect(
      rejection(() =>
        changePageAgentParameters([], [{ action: "remove", name: "a" }]),
      ).code,
    ).toBe("CONFLICT");
  });
});
