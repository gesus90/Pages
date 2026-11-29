import { expect, it } from "vitest";

import {
  LOGBOOK_READ_SCHEMA,
  LOGBOOK_REMEMBER_SCHEMA,
  LOGBOOK_SEARCH_SCHEMA,
  logbookKindName,
  normalizedLogbookText,
  readLogbookKind,
  searchWords,
  topicOfLogbookText,
} from "./AgentLogbookInput";

it("reads German kind names in any case", () => {
  expect(readLogbookKind(" Entscheidung ")).toBe("decision");
  expect(readLogbookKind("AUFGABE")).toBe("open");
  expect(readLogbookKind("nope")).toBeNull();
});

it("names the kinds", () => {
  expect(logbookKindName("note")).toBe("Notiz");
});

it("validates the tool inputs", () => {
  expect(
    LOGBOOK_REMEMBER_SCHEMA.safeParse({ art: " fakt ", text: " x " }).data,
  ).toEqual({ art: "fakt", text: "x" });
  expect(
    LOGBOOK_REMEMBER_SCHEMA.safeParse({ art: "other", text: "x" }).success,
  ).toBe(false);
  expect(LOGBOOK_SEARCH_SCHEMA.safeParse({ text: "" }).success).toBe(false);
  expect(LOGBOOK_READ_SCHEMA.safeParse({}).success).toBe(true);
});

it("splits search words", () => {
  expect(searchWords(" a  b ")).toEqual(["a", "b"]);
  expect(searchWords(undefined)).toEqual([]);
});

it("normalizes text", () => {
  expect(normalizedLogbookText("  A \n B ")).toBe("a b");
});

it("shortens the topic of an entry", () => {
  expect(topicOfLogbookText("Short one. More")).toBe("Short one");
  expect(topicOfLogbookText("Plain text")).toBe("Plain text");
  expect(topicOfLogbookText("")).toBe("");
  const spaced = `${"word ".repeat(12)}tail more words here`;
  expect(topicOfLogbookText(spaced)).toBe(`${"word ".repeat(7).trim()}…`);
  expect(topicOfLogbookText("x".repeat(60))).toBe(`${"x".repeat(39)}…`);
  expect(topicOfLogbookText(`ab ${"y".repeat(60)}`)).toBe(
    `${`ab ${"y".repeat(60)}`.slice(0, 39)}…`,
  );
});
