import { expect, it } from "vitest";

import {
  observerLine,
  readJsonObject,
  readRoutingAnswer,
  readSummaryAnswer,
  routingPrompt,
  summaryPrompt,
} from "./ConversationObserverPrompts";

import type {
  ObserverCandidate,
  ObserverContextBlock,
  ObserverLine,
} from "./ConversationObserverPrompts";
import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type { ConversationParticipant } from "@/definition/Conversation";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const candidates: ObserverCandidate[] = [
  { id: "a1", name: "Ada", username: "ada", role: " Analyst " },
  { id: "a2", name: "Bob", username: "bob", role: "  " },
];

const human: ConversationParticipant = {
  id: "p",
  kind: "human",
  name: "Pia",
  color: null,
};

function messageOf(
  text: string,
  overrides: Record<string, unknown> = {},
): StoredConversationMessage {
  return doubleOf<StoredConversationMessage>({
    sequence: 7,
    createdAt: "2026-03-04T05:06:07.000Z",
    text,
    voice: null,
    ...overrides,
  });
}

const lines: ObserverLine[] = [
  {
    sequence: 1,
    author: "Pia",
    isAgent: false,
    createdAt: "2026-03-04T05:06:07.000Z",
    text: "Hallo sk-abcdefghijklmnop",
    isExcerpt: false,
  },
  {
    sequence: 2,
    author: "Ada",
    isAgent: true,
    createdAt: "2026-03-04T05:07:07.000Z",
    text: "Kurz",
    isExcerpt: true,
  },
];

const context: ObserverContextBlock = {
  summary: "Stand password=abcdefgh1234",
  decisions: ["D1"],
  openItems: [],
  responsibilities: ["Ada: Tests"],
  throughSequence: 5,
  updatedAt: "2026-03-04T05:06:07.000Z",
};

it("parses plain and fenced JSON", () => {
  expect(readJsonObject(' {"a":1} ')).toEqual({ a: 1 });
  expect(readJsonObject('```json\n{"a":2}\n```')).toEqual({ a: 2 });
  expect(readJsonObject('```\n{"a":3}\n```')).toEqual({ a: 3 });
});

it("rejects text that is no JSON", () => {
  expect(() => readJsonObject("nope")).toThrow("observer_output_invalid");
});

it("keeps a short text whole", () => {
  expect(observerLine(messageOf("  hi  "), human, 10)).toEqual({
    sequence: 7,
    author: "Pia",
    isAgent: false,
    createdAt: "2026-03-04T05:06:07.000Z",
    text: "hi",
    isExcerpt: false,
  });
});

it("marks a long text as an excerpt, counting characters not code units", () => {
  const agent: ConversationParticipant = { ...human, kind: "agent" };

  const line = observerLine(messageOf("😀😀😀😀"), agent, 3);

  expect(line).toMatchObject({
    text: "😀😀😀",
    isExcerpt: true,
    isAgent: true,
  });
});

it("describes a voice message without text", () => {
  const voice = observerLine(
    messageOf("", { voice: { transcriptionState: "done" } }),
    human,
    100,
  );
  const empty = observerLine(messageOf(" "), human, 100);

  expect(voice.text).toBe("(Sprachnachricht ohne erkannten Text)");
  expect(empty.text).toBe("");
});

it("asks a routing question for a person's message", () => {
  const { instructions, prompt } = routingPrompt({
    groupName: "Team",
    candidates,
    context,
    lines,
    maximum: 2,
    handoff: null,
  });

  expect(instructions).toContain("„Team“");
  expect(instructions).toContain("ein Mensch geschrieben");
  expect(instructions).toContain("Höchstens 2 Agents");
  expect(prompt).toContain('"responsibility":"Analyst"');
  expect(prompt).toContain('"responsibility":"keine Angabe"');
  expect(prompt).toContain("Stand: bis Nachricht #5, 2026-03-04 05:06");
  expect(prompt).toContain("Entscheidungen:\n- D1");
  expect(prompt).toContain("Offene Punkte: keine");
  expect(prompt).toContain("Stand [redacted]");
  expect(prompt).toContain("#1 [2026-03-04 05:06] Pia: Hallo [redacted]");
  expect(prompt).toContain(
    "#2 [2026-03-04 05:07] Ada (Agent) [Auszug, gekürzt]: Kurz",
  );
});

it("asks a routing question for the answer of an agent", () => {
  const { instructions, prompt } = routingPrompt({
    groupName: "Team",
    candidates,
    context: null,
    lines: [],
    maximum: 1,
    handoff: { personName: "Pia", agentName: "Ada" },
  });

  expect(instructions).toContain("Antwort von Ada auf eine Nachricht von Pia");
  expect(prompt).toContain("Noch keine gespeicherte Zusammenfassung.");
});

it("treats a context without messages as none and omits an unknown time", () => {
  const empty = routingPrompt({
    groupName: "T",
    candidates: [],
    context: { ...context, throughSequence: 0 },
    lines: [],
    maximum: 1,
    handoff: null,
  });
  const untimed = routingPrompt({
    groupName: "T",
    candidates: [],
    context: { ...context, updatedAt: null },
    lines: [],
    maximum: 1,
    handoff: null,
  });

  expect(empty.prompt).toContain("Noch keine gespeicherte Zusammenfassung.");
  expect(untimed.prompt).toContain("Stand: bis Nachricht #5\n");
});

it("reads a routing answer once per agent", () => {
  const output = JSON.stringify({
    agents: [
      { id: "a1", reason: " weil " },
      { id: "a1", reason: "doppelt" },
      { id: "a2", reason: "auch" },
    ],
  });

  expect(readRoutingAnswer(output, candidates, 2)).toEqual([
    { agentId: "a1", reason: "weil" },
    { agentId: "a2", reason: "auch" },
  ]);
  expect(readRoutingAnswer('{"agents":[]}', candidates, 1)).toEqual([]);
});

it("rejects an invalid routing answer", () => {
  const two = JSON.stringify({
    agents: [
      { id: "a1", reason: "x" },
      { id: "a2", reason: "y" },
    ],
  });

  expect(() => readRoutingAnswer("[]", candidates, 2)).toThrow(
    "observer_output_invalid",
  );
  expect(() =>
    readRoutingAnswer('{"agents":[{"id":"zz","reason":"x"}]}', candidates, 2),
  ).toThrow("observer_output_invalid");
  expect(() => readRoutingAnswer(two, candidates, 1)).toThrow(
    "observer_output_invalid",
  );
});

it("asks a summary question over a window", () => {
  const { instructions, prompt } = summaryPrompt({
    groupName: "Team",
    previous: context,
    lines,
  });

  expect(instructions).toContain("„Team“");
  expect(instructions).toContain("höchstens 6000 Zeichen");
  expect(prompt).toContain("## Neue Nachrichten #1 bis #2");
  expect(prompt).toContain("Zuständigkeiten:\n- Ada: Tests");
});

it("asks a summary question over an empty window", () => {
  const { prompt } = summaryPrompt({
    groupName: "Team",
    previous: null,
    lines: [],
  });

  expect(prompt).toContain("#0 bis #0");
});

it("reads a summary answer and masks credentials", () => {
  const output = JSON.stringify({
    summary: " Zusammenfassung sk-abcdefghijklmnop ",
    decisions: ["d"],
    openItems: ["o password=abcdefgh1234"],
    responsibilities: [],
  });

  expect(readSummaryAnswer(output)).toEqual({
    summary: "Zusammenfassung [redacted]",
    decisions: ["d"],
    openItems: ["o [redacted]"],
    responsibilities: [],
  });
});

it("rejects an invalid or oversized summary answer", () => {
  const long = "x".repeat(400);
  const oversized = JSON.stringify({
    summary: "y".repeat(2000),
    decisions: [long, long, long, long, long, long, long, long, long, long],
    openItems: [long, long, long, long, long, long, long, long, long, long],
    responsibilities: [long],
  });

  expect(() => readSummaryAnswer('{"summary":1}')).toThrow(
    "observer_output_invalid",
  );
  expect(() => readSummaryAnswer(oversized)).toThrow("observer_output_invalid");
});
