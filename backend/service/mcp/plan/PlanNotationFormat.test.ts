import { describe, expect, it } from "vitest";

import {
  isPlanNotationEntryType,
  planNotationEntryWord,
  readPlanNotationEntryWord,
} from "./PlanNotationEntryWords";
import { isSamePlanValue } from "./PlanNotationEquality";
import {
  jsonEntry,
  planNotationAttributeList,
  planNotationJson,
  planNotationNumber,
  planNotationWord,
  quotedPlanNotation,
  textEntry,
  wordEntry,
} from "./PlanNotationFormat";

describe("PlanNotationFormat", () => {
  it("quotes and escapes", () => {
    expect(quotedPlanNotation('a"b\\c\nd')).toBe('"a\\"b\\\\c\\nd"');
  });

  it("writes words bare only as identifiers", () => {
    expect(planNotationWord("abc_1")).toBe("abc_1");
    expect(planNotationWord("a b")).toBe('"a b"');
    expect(planNotationWord("node")).toBe('"node"');
  });

  it("writes numbers bare only when DOT reads them", () => {
    expect(planNotationNumber(12)).toBe("12");
    expect(planNotationNumber(-1.5)).toBe("-1.5");
    expect(planNotationNumber(1e21)).toBe('"1e+21"');
  });

  it("writes entries and lists", () => {
    expect(planNotationJson({ a: 1 })).toBe('"{\\"a\\":1}"');
    expect(jsonEntry("k", [1])).toEqual({ key: "k", value: '"[1]"' });
    expect(planNotationAttributeList([])).toBe("");
    expect(
      planNotationAttributeList([wordEntry("a", "b c"), textEntry("d", "e")]),
    ).toBe(' [a="b c", d="e"]');
  });
});

describe("PlanNotationEntryWords", () => {
  it("knows the entry types", () => {
    expect(isPlanNotationEntryType("ticket")).toBe(true);
    expect(isPlanNotationEntryType("nope")).toBe(false);
  });

  it("writes words", () => {
    expect(planNotationEntryWord({ name: "a", type: "text" })).toBe("a");
    expect(
      planNotationEntryWord({ name: "a", type: "number", isRequired: true }),
    ).toBe("a:number!");
    expect(
      planNotationEntryWord({ name: "a", type: "text", isRequired: false }),
    ).toBe("a");
  });

  it("reads words", () => {
    expect(readPlanNotationEntryWord("a")).toEqual({
      name: "a",
      type: "text",
      isRequired: false,
    });
    expect(readPlanNotationEntryWord("a:wiki!")).toEqual({
      name: "a",
      type: "wiki",
      isRequired: true,
    });
    expect(readPlanNotationEntryWord("a:b:c")).toBeNull();
  });
});

describe("isSamePlanValue", () => {
  it("ignores key order and undefined fields", () => {
    expect(
      isSamePlanValue(
        { a: 1, b: [{ y: 1, x: undefined }] },
        { b: [{ y: 1 }], a: 1 },
      ),
    ).toBe(true);
    expect(isSamePlanValue([1], [2])).toBe(false);
    expect(isSamePlanValue(null, "x")).toBe(false);
  });
});
