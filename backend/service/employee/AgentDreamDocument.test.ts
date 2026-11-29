import { afterEach, expect, it, vi } from "vitest";

import {
  activeDreamDocument,
  lessonId,
  mergeDreamLessons,
  parseDreamDocument,
  renderDreamDocument,
} from "./AgentDreamDocument";

import type { AgentDreamLesson } from "./AgentDreamDocument";

afterEach(() => {
  vi.restoreAllMocks();
});

function lesson(change: Partial<AgentDreamLesson>): AgentDreamLesson {
  return {
    text: "Immer zuerst die Tickets lesen",
    evidence: "Chat A",
    date: "2026-01-01",
    strength: 1,
    isActive: true,
    ...change,
  };
}

it("parses lessons with and without strength and the off marker", () => {
  const text = [
    "# Titel",
    "- Eins — Beleg: A · Datum: 2026-01-02 · Stärke: 3",
    "- Zwei — Beleg: B · Datum: 2026-01-03 · aus",
    "- Von Hand geschrieben",
    "-   ",
    "",
  ].join("\r\n");

  expect(parseDreamDocument(text, "2026-02-02")).toEqual([
    lesson({
      text: "Eins",
      evidence: "A",
      date: "2026-01-02",
      strength: 3,
    }),
    lesson({
      text: "Zwei",
      evidence: "B",
      date: "2026-01-03",
      isActive: false,
    }),
    lesson({
      text: "Von Hand geschrieben",
      evidence: "von Hand",
      date: "2026-02-02",
    }),
  ]);
});

it("gives the same identifier to the same text", () => {
  expect(lessonId("abc")).toBe(lessonId("abc"));
  expect(lessonId("abc")).toMatch(/^[0-9a-f]{12}$/u);
  expect(lessonId("abc")).not.toBe(lessonId("abd"));
});

it("drops the lessons that are off", () => {
  const text = [
    "- Eins — Beleg: A · Datum: 2026-01-02",
    "- Zwei — Beleg: B · Datum: 2026-01-03 · aus",
    "frei",
  ].join("\r\n");

  expect(activeDreamDocument(text)).toBe(
    "- Eins — Beleg: A · Datum: 2026-01-02\nfrei",
  );
});

it("renders lessons and shortens text and evidence", () => {
  const rendered = renderDreamDocument([
    lesson({ text: "a — b", evidence: "" }),
    lesson({
      text: "x".repeat(400),
      evidence: "e".repeat(300),
      isActive: false,
    }),
  ]);
  const [first, second] = rendered.split("\n");

  expect(first).toBe("- a – b — Beleg: – · Datum: 2026-01-01 · Stärke: 1");
  expect(second).toContain(`${"x".repeat(299)}…`);
  expect(second).toContain(`${"e".repeat(199)}…`);
  expect(second?.endsWith(" · aus")).toBe(true);
});

it("adds new lessons and merges similar ones", () => {
  const result = mergeDreamLessons(
    [lesson({}), lesson({ text: "Völlig anderes Thema hier", evidence: "X" })],
    [
      lesson({
        text: "Immer zuerst die Tickets lesen bitte",
        evidence: "Chat A; Chat B",
        date: "2026-02-01",
      }),
      lesson({ text: "Brandneue Erkenntnis über Wikis" }),
    ],
    10_000,
  );

  expect(result.merged).toBe(1);
  expect(result.removed).toBe(0);
  expect(result.mergedTexts).toEqual(["Immer zuerst die Tickets lesen bitte"]);
  expect(result.addedTexts).toEqual(["Brandneue Erkenntnis über Wikis"]);
  expect(result.lessons[0]).toMatchObject({
    text: "Immer zuerst die Tickets lesen bitte",
    date: "2026-02-01",
    strength: 2,
    evidence: "Chat A; Chat B",
  });
});

it("keeps the older text when the added lesson is older", () => {
  const result = mergeDreamLessons(
    [lesson({ date: "2026-03-01", isActive: false, evidence: "" })],
    [lesson({ date: "2026-01-01", evidence: "B" })],
    10_000,
  );

  expect(result.lessons[0]).toMatchObject({
    date: "2026-03-01",
    evidence: "B",
    isActive: false,
  });
});

it("treats lessons without words as similar only when equal", () => {
  const result = mergeDreamLessons(
    [lesson({ text: "!!" })],
    [lesson({ text: "??" }), lesson({ text: "!!" }), lesson({ text: "ab" })],
    10_000,
  );

  expect(result.lessons.map((entry) => entry.text)).toEqual(["!!", "??", "ab"]);
  expect(result.merged).toBe(1);
});

it("drops the weakest and then the oldest lessons above the limit", () => {
  const strong = lesson({ text: "Alpha Beta Gamma", strength: 5 });
  const old = lesson({ text: "Delta Epsilon Zeta", date: "2025-01-01" });
  const young = lesson({ text: "Eta Theta Iota", date: "2026-01-01" });
  const limit = renderDreamDocument([strong]).length + 5;

  const result = mergeDreamLessons([strong, young], [old], limit);

  expect(result.removed).toBe(2);
  expect(result.removedTexts).toEqual(["Delta Epsilon Zeta", "Eta Theta Iota"]);
  expect(result.lessons).toEqual([strong]);
});

/** Replaces only the match of the lesson line, so other regular expressions run for real. */
function stubLessonMatch(groups: Record<number, string>): void {
  const original = RegExp.prototype.exec;
  const partial: RegExpExecArray = Object.assign(new Array<string>(6), {
    0: "",
    index: 0,
    input: "",
  });
  for (const [position, group] of Object.entries(groups))
    partial[Number(position)] = group;
  vi.spyOn(RegExp.prototype, "exec").mockImplementation(function (
    this: RegExp,
    text: string,
  ) {
    return this.source.startsWith("^- ") ? partial : original.call(this, text);
  });
}

it("falls back to defaults for a match without groups", () => {
  stubLessonMatch({});

  expect(parseDreamDocument("- x", "2026-02-02")).toEqual([]);
});

it("falls back to the day for a match without a date", () => {
  stubLessonMatch({ 1: "Text" });

  expect(parseDreamDocument("- x", "2026-02-02")).toEqual([
    lesson({ text: "Text", evidence: "", date: "2026-02-02" }),
  ]);
});

it("merges similar stored lessons without reporting them as new", () => {
  const result = mergeDreamLessons([lesson({}), lesson({})], [], 10_000);

  expect(result.lessons).toHaveLength(1);
  expect(result.mergedTexts).toEqual([]);
});
