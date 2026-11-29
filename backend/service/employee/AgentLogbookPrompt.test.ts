import { expect, it } from "vitest";

import {
  createLogbookMessage,
  LOGBOOK_ENTRIES_PER_SUMMARY,
  readLogbookAnswer,
} from "./AgentLogbookPrompt";

it("lists the chat, the existing entries and the messages", () => {
  const message = createLogbookMessage(
    "Gruppe",
    ["alt"],
    [{ from: "Anna", at: "2026-01-02T10:15:30Z", text: "Hallo" }],
  );

  expect(message).toContain('Chat: "Gruppe"');
  expect(message).toContain('["alt"]');
  expect(message).toContain(
    '{"von":"Anna","zeit":"2026-01-02 10:15","text":"Hallo"}',
  );
});

it("shortens long messages and keeps the newest source part", () => {
  const long = "ä".repeat(1_600);
  const messages = Array.from({ length: 30 }, () => ({
    from: "Anna",
    at: "2026-01-02T10:15:30Z",
    text: long,
  }));

  const message = createLogbookMessage("Chat", [], messages);

  expect(message).toContain("[gekürzt]");
  expect(message.length).toBeLessThan(26_000 + 3_000);
});

it("reads checked entries from a fenced answer", () => {
  const answer =
    '```json\n{"eintraege":[{"art":"Fakt","text":" Eins ","thema":"T-1"},{"art":"fakt","text":"Zwei","thema":""},{"art":"unbekannt","text":"x"},{"text":"kaputt"},"nein"]}\n```';

  const drafts = readLogbookAnswer(answer);

  expect(drafts).toHaveLength(2);
  expect(drafts?.[0]).toMatchObject({ text: "Eins", topic: "T-1" });
  expect(drafts?.[1]).toEqual({ kind: drafts?.[1]?.kind, text: "Zwei" });
});

it("returns null for an answer without a readable list", () => {
  expect(readLogbookAnswer("kein json")).toBeNull();
  expect(readLogbookAnswer('{"andere": []}')).toBeNull();
});

it("returns at most the entries of one summary", () => {
  const entries = Array.from({ length: 12 }, (_, index) => ({
    art: "notiz",
    text: `Eintrag ${String(index)}`,
  }));

  const drafts = readLogbookAnswer(JSON.stringify({ eintraege: entries }));

  expect(drafts).toHaveLength(LOGBOOK_ENTRIES_PER_SUMMARY);
});
