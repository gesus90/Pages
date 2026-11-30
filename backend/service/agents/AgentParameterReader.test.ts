import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import {
  readIdentifier,
  readParameterRecord,
  requireParameterKeys,
} from "./AgentParameterReader";

/** Runs the action and names the code of the operation error it throws. */
function failureOf(action: () => unknown): unknown {
  try {
    action();
  } catch (error: unknown) {
    return error instanceof AgentOperationError ? error.code : error;
  }
  return null;
}

const INVALID = "INVALID_REQUEST";

describe("readParameterRecord", () => {
  it("returns an object and refuses everything else", () => {
    const input = { a: 1 };
    expect(readParameterRecord(input)).toBe(input);
    expect(failureOf(() => readParameterRecord(null))).toBe(INVALID);
    expect(failureOf(() => readParameterRecord([]))).toBe(INVALID);
    expect(failureOf(() => readParameterRecord("text"))).toBe(INVALID);
  });
});

describe("readIdentifier", () => {
  it("returns a usable text unchanged", () => {
    expect(readIdentifier(" a ")).toBe(" a ");
  });

  it("refuses non-text, blank and overlong values", () => {
    expect(failureOf(() => readIdentifier(3))).toBe(INVALID);
    expect(failureOf(() => readIdentifier("  "))).toBe(INVALID);
    expect(failureOf(() => readIdentifier("a".repeat(201)))).toBe(INVALID);
  });
});

describe("requireParameterKeys", () => {
  it("accepts required and optional keys", () => {
    expect(() =>
      requireParameterKeys({ a: 1, b: 2 }, ["a"], ["b"]),
    ).not.toThrow();
    expect(() => requireParameterKeys({ a: 1 }, ["a"])).not.toThrow();
  });

  it("refuses missing and unknown keys", () => {
    expect(failureOf(() => requireParameterKeys({}, ["a"]))).toBe(INVALID);
    expect(
      failureOf(() => requireParameterKeys({ a: 1, c: 1 }, ["a"], ["b"])),
    ).toBe(INVALID);
  });
});
