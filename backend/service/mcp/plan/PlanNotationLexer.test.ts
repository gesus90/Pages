import { describe, expect, it } from "vitest";

import { readPlanNotationTokens } from "./PlanNotationLexer";

function texts(source: string): string[] {
  return readPlanNotationTokens(source).map(
    (token) => `${token.kind}:${token.text}`,
  );
}

function failure(source: string): unknown {
  try {
    readPlanNotationTokens(source);
  } catch (error: unknown) {
    return error;
  }
  throw new Error("expected a failure");
}

describe("readPlanNotationTokens", () => {
  it("reads identifiers, numbers, strings and punctuation with places", () => {
    const tokens = readPlanNotationTokens('a.b -> 3 -1.5 .5 "x"\n{');
    expect(tokens.map((token) => token.text)).toEqual([
      "a.b",
      "->",
      "3",
      "-1.5",
      ".5",
      "x",
      "{",
      "",
    ]);
    expect(tokens[6]).toMatchObject({ line: 2, column: 1 });
    expect(tokens.at(-1)?.kind).toBe("end");
  });

  it("reads -.5 as one number", () => {
    expect(texts("-.5")).toEqual(["number:-.5", "end:"]);
  });

  it("reads every punctuation mark", () => {
    expect(texts("-- = ; , : + [ ] }")).toHaveLength(10);
  });

  it("skips the three kinds of comments", () => {
    expect(texts("# one\n// two\n/* three\n */ a")).toEqual([
      "identifier:a",
      "end:",
    ]);
  });

  it("unescapes strings", () => {
    expect(texts('"a\\nb\\"c\\\\d\\x"')).toEqual([
      'string:a\nb"c\\d\\x',
      "end:",
    ]);
  });

  it.each([
    ["/* open", 1, 1],
    ['"open', 1, 1],
    ['"open\\', 1, 1],
    ["@", 1, 1],
    ["a / b", 1, 3],
    ["-", 1, 1],
    [".", 1, 1],
    ["-x", 1, 1],
    ["3a", 1, 2],
  ])("refuses %j as syntax", (source, line, column) => {
    expect(failure(source)).toMatchObject({
      issues: [{ code: "syntax", line, column }],
    });
  });

  it("refuses an HTML label as an unsupported element", () => {
    expect(failure("a <b>")).toMatchObject({
      issues: [{ code: "unsupported_element", column: 3 }],
    });
  });
});
