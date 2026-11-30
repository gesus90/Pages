import { describe, expect, it } from "vitest";

import {
  agentTextVersion,
  applyTextPatch,
  indexText,
  measureText,
  offsetOf,
  positionOf,
  readTextRange,
} from "./AgentTextRange";

describe("indexText", () => {
  it("splits at line feeds, CRLF pairs and carriage returns", () => {
    const indexed = indexText("a\nb\r\nc\rd");
    expect(indexed.lines).toEqual([
      { start: 0, contentEnd: 1, end: 2 },
      { start: 2, contentEnd: 3, end: 5 },
      { start: 5, contentEnd: 6, end: 7 },
      { start: 7, contentEnd: 8, end: 8 },
    ]);
  });

  it("ends with an empty line after a final line break", () => {
    expect(indexText("a\n").lines).toHaveLength(2);
  });
});

describe("agentTextVersion", () => {
  it("is a stable 32 digit hex digest", () => {
    expect(agentTextVersion("a")).toMatch(/^[0-9a-f]{32}$/);
    expect(agentTextVersion("a")).toBe(agentTextVersion("a"));
    expect(agentTextVersion("a")).not.toBe(agentTextVersion("b"));
  });
});

describe("measureText", () => {
  it("counts a line break and a surrogate pair once", () => {
    expect(measureText(indexText("a\r\n😀"))).toEqual({
      lineCount: 2,
      characterCount: 3,
      byteCount: 7,
    });
  });
});

describe("lone surrogates", () => {
  it.each([
    ["\ud83d\ud83d\ude00\ude00", 3],
    ["\ud83d\uffff", 2],
    ["\ud83d", 1],
  ])("counts %j as %i characters", (text, count) => {
    expect(measureText(indexText(text)).characterCount).toBe(count);
  });
});

describe("offsetOf", () => {
  const indexed = indexText("ab\n😀c");

  it("resolves positions", () => {
    expect(offsetOf(indexed, { line: 1, column: 2 })).toBe(1);
    expect(offsetOf(indexed, { line: 2, column: 2 })).toBe(5);
    expect(offsetOf(indexed, { line: 1, column: 3 })).toBe(2);
  });

  it.each([
    [{ line: 0, column: 1 }, "line_out_of_range"],
    [{ line: 3, column: 1 }, "line_out_of_range"],
    [{ line: 1, column: 4 }, "column_out_of_range"],
  ])("rejects %j", (position, reason) => {
    expect(() => offsetOf(indexed, position)).toThrow(
      expect.objectContaining({ code: "INVALID_REQUEST", details: { reason } }),
    );
  });
});

describe("positionOf", () => {
  const indexed = indexText("ab\r\n😀c\nd");

  it.each([
    [0, { line: 1, column: 1 }],
    [2, { line: 1, column: 3 }],
    [3, { line: 2, column: 1 }],
    [4, { line: 2, column: 1 }],
    [6, { line: 2, column: 2 }],
    [8, { line: 3, column: 1 }],
    [9, { line: 3, column: 2 }],
    [12, { line: 4, column: 1 }],
  ])("maps offset %i", (offset, position) => {
    expect(positionOf(indexed, offset)).toEqual(position);
  });
});

describe("readTextRange", () => {
  const indexed = indexText("abc\ndef");

  it("reads an open range to the end", () => {
    expect(
      readTextRange(indexed, {
        start: { line: 1, column: 2 },
        end: null,
        maxCharacters: 100,
      }),
    ).toMatchObject({
      text: "bc\ndef",
      truncated: false,
      next: null,
      lineCount: 2,
      characterCount: 7,
    });
  });

  it("truncates an open range and names where to continue", () => {
    expect(
      readTextRange(indexed, {
        start: { line: 1, column: 1 },
        end: null,
        maxCharacters: 2,
      }),
    ).toMatchObject({
      text: "ab",
      truncated: true,
      next: { line: 1, column: 3 },
    });
  });

  it("reads an explicit range", () => {
    expect(
      readTextRange(indexed, {
        start: { line: 1, column: 1 },
        end: { line: 2, column: 2 },
        maxCharacters: 100,
      }).text,
    ).toBe("abc\nd");
  });

  it("refuses a reversed range", () => {
    expect(() =>
      readTextRange(indexed, {
        start: { line: 2, column: 1 },
        end: { line: 1, column: 1 },
        maxCharacters: 100,
      }),
    ).toThrow(expect.objectContaining({ code: "INVALID_REQUEST" }));
  });

  it("refuses an explicit range over the budget", () => {
    expect(() =>
      readTextRange(indexed, {
        start: { line: 1, column: 1 },
        end: { line: 2, column: 4 },
        maxCharacters: 3,
      }),
    ).toThrow(expect.objectContaining({ code: "PAYLOAD_TOO_LARGE" }));
  });
});

describe("applyTextPatch", () => {
  const indexed = indexText("abc\ndef");
  const patch = {
    start: { line: 1, column: 2 },
    end: { line: 2, column: 2 },
    expectedText: "bc\nd",
    replacementText: "X\nY",
    includeAfter: false,
  };

  it("replaces one range and keeps the rest", () => {
    const applied = applyTextPatch(indexed, patch);
    expect(applied.text).toBe("aX\nYef");
    expect(applied.start).toEqual({ line: 1, column: 2 });
    expect(applied.end).toEqual({ line: 2, column: 2 });
    expect(applied).not.toHaveProperty("after");
  });

  it("returns the changed passage on request", () => {
    const applied = applyTextPatch(indexed, { ...patch, includeAfter: true });
    expect(applied.after?.text).toBe("X\nY");
  });

  it("conflicts when the range holds other text", () => {
    expect(() =>
      applyTextPatch(indexed, { ...patch, expectedText: "zz" }),
    ).toThrow(expect.objectContaining({ code: "CONFLICT" }));
  });

  it("refuses a reversed range", () => {
    expect(() =>
      applyTextPatch(indexed, { ...patch, start: patch.end, end: patch.start }),
    ).toThrow(expect.objectContaining({ code: "INVALID_REQUEST" }));
  });
});
