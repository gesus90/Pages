import { describe, expect, it } from "vitest";

import { AGENT_TEXT_RANGE_LIMITS } from "@/definition/AgentTextRange";

import {
  readAgentTextPatch,
  readAgentTextRangeRequest,
  TEXT_PATCH_KEYS,
  TEXT_RANGE_READ_KEYS,
} from "./AgentTextRangeValidation";

const invalid: unknown = expect.objectContaining({ code: "INVALID_REQUEST" });

describe("key lists", () => {
  it("names the parameters of patches and reads", () => {
    expect(TEXT_PATCH_KEYS).toContain("expectedText");
    expect(TEXT_RANGE_READ_KEYS).toContain("maxCharacters");
  });
});

describe("readAgentTextRangeRequest", () => {
  it("defaults the column, the end and the budget", () => {
    expect(readAgentTextRangeRequest({ start: { line: 2 } })).toEqual({
      start: { line: 2, column: 1 },
      end: null,
      maxCharacters: AGENT_TEXT_RANGE_LIMITS.defaultCharacters,
    });
  });

  it("reads explicit values", () => {
    expect(
      readAgentTextRangeRequest({
        start: { line: 1, column: 3 },
        end: { line: 4 },
        maxCharacters: 10,
      }),
    ).toEqual({
      start: { line: 1, column: 3 },
      end: { line: 4, column: 1 },
      maxCharacters: 10,
    });
  });

  it.each([0, 1.5, "1", -3])("rejects the counter %j", (line) => {
    expect(() => readAgentTextRangeRequest({ start: { line } })).toThrow(
      invalid,
    );
  });

  it("rejects a malformed start and unknown position keys", () => {
    expect(() => readAgentTextRangeRequest({})).toThrow(invalid);
    expect(() =>
      readAgentTextRangeRequest({ start: { line: 1, extra: 1 } }),
    ).toThrow(invalid);
  });

  it("rejects a budget over the limit", () => {
    expect(() =>
      readAgentTextRangeRequest({
        start: { line: 1 },
        maxCharacters: AGENT_TEXT_RANGE_LIMITS.maximumCharacters + 1,
      }),
    ).toThrow(expect.objectContaining({ code: "PAYLOAD_TOO_LARGE" }));
  });
});

describe("readAgentTextPatch", () => {
  const base = {
    start: { line: 1, column: 1 },
    end: { line: 1, column: 2 },
    expectedText: "a",
    replacementText: "b",
  };

  it("reads a patch with includeAfter defaulting to false", () => {
    expect(readAgentTextPatch(base)).toEqual({ ...base, includeAfter: false });
  });

  it("reads includeAfter", () => {
    expect(readAgentTextPatch({ ...base, includeAfter: true })).toMatchObject({
      includeAfter: true,
    });
  });

  it.each([
    { includeAfter: "yes" },
    { start: { line: 1 } },
    { end: { column: 1 } },
    { expectedText: 1 },
    { replacementText: null },
  ])("rejects %j", (change) => {
    expect(() => readAgentTextPatch({ ...base, ...change })).toThrow(invalid);
  });
});
