import { expect, it, vi } from "vitest";

import {
  AGENT_SUMMARY_CHARACTERS,
  createSummaryMessage,
  createTopicMessage,
  readJsonObject,
  readSummaryAnswer,
  readTopicAnswer,
} from "./AgentMemoryPrompt";

it("reads a fenced JSON object", () => {
  expect(readJsonObject('text ```json\n{"a": 1}\n``` more')).toEqual({ a: 1 });
  expect(readJsonObject('```\n{"a": 2}\n```')).toEqual({ a: 2 });
});

it("reads a bare JSON object", () => {
  expect(readJsonObject('Here: {"a": 3} done')).toEqual({ a: 3 });
});

it("returns null for an unreadable answer", () => {
  expect(readJsonObject("no object")).toBeNull();
});

it("rethrows an unexpected parse failure", () => {
  const failure = new TypeError("odd");
  const parse = vi.spyOn(JSON, "parse").mockImplementation(() => {
    throw failure;
  });

  try {
    expect(() => readJsonObject("{}")).toThrow(failure);
  } finally {
    parse.mockRestore();
  }
});

it("builds the topic message from data only", () => {
  const message = createTopicMessage([{ title: "t", text: "old" }], {
    personName: "Anna",
    message: "m".repeat(6_100),
    answer: "short",
  });

  expect(message).toContain('Bestehende Themen dieses Chats: ["old"]');
  expect(message).toContain("Nachricht von Anna:");
  expect(message).toContain("[gekürzt]");
  expect(message).toContain('Deine Antwort: "short"');
});

it("reads the topics of an answer", () => {
  const answer = JSON.stringify({
    topics: [
      {
        title: " Plan ",
        tickets: [" abc-1 ", "bad", "X-2"],
        wikiPages: ["page-1", "bad id!"],
        isDone: true,
      },
      { title: "" },
      "junk",
    ],
  });

  expect(readTopicAnswer(answer)).toEqual([
    {
      title: "Plan",
      about: "",
      status: "",
      nextStep: "",
      tickets: ["ABC-1", "X-2"],
      wikiPages: ["page-1"],
      isDone: true,
    },
  ]);
});

it("limits the topics of one update", () => {
  const topics = Array.from({ length: 8 }, (_, index) => ({
    title: `t${index}`,
  }));

  expect(readTopicAnswer(JSON.stringify({ topics }))).toHaveLength(5);
});

it("refuses an answer without topics", () => {
  expect(readTopicAnswer("nothing")).toBeNull();
  expect(readTopicAnswer('{"other": 1}')).toBeNull();
});

it("builds the summary message", () => {
  const message = createSummaryMessage(null, [{ from: "A", text: "hi" }]);

  expect(message).toContain("Bisherige Zusammenfassung: null");
  expect(message).toContain('[{"from":"A","text":"hi"}]');
});

it("keeps the end of a long message list", () => {
  const messages = [
    { from: "A", text: "x".repeat(40_000) },
    { from: "B", text: "end" },
  ];

  const message = createSummaryMessage("so far", messages);

  expect(message).toContain('Bisherige Zusammenfassung: "so far"');
  expect(message).toContain('"text":"end"}]');
  expect(message.length).toBeLessThan(31_000 + 1_000);
});

it("reads a summary within its limit", () => {
  expect(readSummaryAnswer("   ")).toBeNull();
  expect(readSummaryAnswer(" fine ")).toBe("fine");
  expect(readSummaryAnswer("x".repeat(AGENT_SUMMARY_CHARACTERS + 5))).toBe(
    `${"x".repeat(AGENT_SUMMARY_CHARACTERS)} [gekürzt]`,
  );
});
