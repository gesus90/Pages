import { expect, it } from "vitest";

import {
  addHours,
  databaseTimeToIso,
  limitWords,
  monthStart,
  stripCredentials,
  toDatabaseTime,
} from "./AgentEmployeeText";

it("redacts the credentials of other providers too", () => {
  const token = `ghp_${"a".repeat(24)}`;
  const key = `-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----`;

  const result = stripCredentials(
    `token ${token} and ${key} and AKIA${"B".repeat(16)}`,
  );

  expect(result).toBe("token [redacted] and [redacted] and [redacted]");
});

it("keeps a text that fits the word limit", () => {
  expect(limitWords("one two\nthree", 3)).toBe("one two\nthree");
});

it("cuts a longer text after the word limit and keeps line breaks", () => {
  expect(limitWords("one\ntwo three four", 2)).toBe("one\ntwo");
});

it("returns the text when the limit is never reached while scanning", () => {
  expect(limitWords("one two", 0)).toBe("one two");
});

it("turns a database time into an ISO time", () => {
  expect(databaseTimeToIso(null)).toBeNull();
  expect(databaseTimeToIso("2026-01-02 03:04:05")).toBe("2026-01-02T03:04:05Z");
  expect(databaseTimeToIso("2026-01-02T03:04:05Z")).toBe(
    "2026-01-02T03:04:05Z",
  );
});

it("formats dates for the database", () => {
  const date = new Date("2026-03-15T10:20:30.456Z");

  expect(toDatabaseTime(date)).toBe("2026-03-15 10:20:30");
  expect(monthStart(date)).toBe("2026-03-01 00:00:00");
});

it("adds hours to a database time", () => {
  expect(addHours("2026-01-01 23:00:00", 2).toISOString()).toBe(
    "2026-01-02T01:00:00.000Z",
  );
});
