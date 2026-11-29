import { afterEach, expect, it, vi } from "vitest";

import {
  chatLink,
  fitMemoryDocument,
  isSameChat,
  parseMemoryDocument,
  readEntrySource,
  renderMemoryDocument,
  renderTopic,
  topicKey,
} from "./AgentMemoryDocument";

import type { AgentMemoryEntry, AgentMemoryTopic } from "./AgentMemoryDocument";

const emptySource = { chat: null, tickets: [], wikiPages: [] };

afterEach(() => {
  vi.restoreAllMocks();
});

function entry(title: string, date: string | null): AgentMemoryEntry {
  return { title, text: `## ${title}`, source: emptySource, date };
}

it("reads chat, tickets and wiki pages of a source line", () => {
  const block =
    "- Quelle: [a](chat:person/p1) · [T](/tasks/AB-1) · [T](/tasks/AB-1) · [W](/wiki/w-1) · [W](/wiki/w-1)";

  expect(readEntrySource(block)).toEqual({
    chat: { kind: "person", personId: "p1" },
    tickets: ["AB-1"],
    wikiPages: ["w-1"],
  });
  expect(readEntrySource("- Quelle: (chat:conversation/c1)").chat).toEqual({
    kind: "conversation",
    conversationId: "c1",
  });
  expect(readEntrySource("nothing")).toEqual(emptySource);
});

it("links and compares chats", () => {
  const person = { kind: "person", personId: "p" } as const;
  const conversation = { kind: "conversation", conversationId: "c" } as const;

  expect(chatLink(person)).toBe("chat:person/p");
  expect(chatLink(conversation)).toBe("chat:conversation/c");
  expect(isSameChat(null, person)).toBe(false);
  expect(isSameChat(person, null)).toBe(false);
  expect(isSameChat(person, { ...person })).toBe(true);
  expect(isSameChat(person, { kind: "person", personId: "x" })).toBe(false);
  expect(isSameChat(conversation, { ...conversation })).toBe(true);
  expect(isSameChat(conversation, person)).toBe(false);
});

it("parses a document with and without preamble", () => {
  const parsed = parseMemoryDocument(
    "Intro\r\n\r\n## One\n- Datum: 2026-01-02\n\n## Two\n\n",
  );

  expect(parsed.preamble).toBe("Intro");
  expect(parsed.entries.map((item) => item.title)).toEqual(["One", "Two"]);
  expect(parsed.entries.map((item) => item.date)).toEqual(["2026-01-02", null]);

  const plain = parseMemoryDocument("## Only");
  expect(plain.preamble).toBe("");
  expect(plain.entries).toHaveLength(1);
  expect(parseMemoryDocument("")).toEqual({ preamble: "", entries: [] });
});

it("renders the document without empty parts", () => {
  expect(
    renderMemoryDocument({
      preamble: " ",
      entries: [entry("A", null), entry("B", null)],
    }),
  ).toBe("## A\n\n## B");
});

const topic: AgentMemoryTopic = {
  title: "Title",
  about: "About",
  status: "Status",
  nextStep: "Next",
  source: {
    chat: { kind: "person", personId: "p" },
    tickets: ["AB-1"],
    wikiPages: ["w"],
  },
  chatLabel: "Chat mit Igor",
  date: "2026-01-01",
};

it("renders a topic with links", () => {
  const rendered = renderTopic(topic);

  expect(rendered.text).toBe(
    [
      "## Title",
      "- Worum es geht: About",
      "- Stand: Status",
      "- Nächster Schritt: Next",
      "- Quelle: [Chat mit Igor](chat:person/p) · [AB-1](/tasks/AB-1) · [Wiki-Seite](/wiki/w)",
      "- Datum: 2026-01-01",
    ].join("\n"),
  );
  expect(rendered.title).toBe("Title");
  expect(rendered.date).toBe("2026-01-01");
});

it("renders dashes for empty fields and cuts long text", () => {
  const rendered = renderTopic({
    ...topic,
    title: "x".repeat(200),
    nextStep: " ",
    source: emptySource,
  });

  expect(rendered.title).toHaveLength(120);
  expect(rendered.title.endsWith("…")).toBe(true);
  expect(rendered.text).toContain("- Nächster Schritt: –");
  expect(rendered.text).toContain("- Quelle: –");
});

it("normalizes the topic key", () => {
  expect(topicKey("  Hello   WORLD ")).toBe("hello world");
});

it("keeps a document that fits", () => {
  const document = { preamble: "p", entries: [entry("A", "2026-01-01")] };

  expect(fitMemoryDocument(document, 100)).toEqual({ document, moved: [] });
});

it("moves the oldest topics, undated first, and cuts a long preamble", () => {
  const old = entry("Old", "2026-01-01");
  const fresh = entry("Fresh", "2026-02-01");
  const undated = entry("Undated", null);
  const tie = entry("Tie", "2026-01-01");

  const result = fitMemoryDocument(
    { preamble: "pre", entries: [old, fresh, undated, tie] },
    20,
  );

  expect(result.moved).toEqual([undated, old, tie]);
  expect(result.document.entries).toEqual([fresh]);

  const cut = fitMemoryDocument(
    { preamble: "a".repeat(50), entries: [fresh] },
    10,
  );
  expect(cut.document.preamble).toBe(`${"a".repeat(9)}…`);
  expect(cut.moved).toEqual([fresh]);
});

it("ignores a chat link whose match carries no id", () => {
  const exec = RegExp.prototype.exec;
  vi.spyOn(RegExp.prototype, "exec").mockImplementation(function (
    this: RegExp,
    text: string,
  ) {
    if (this.source.startsWith("\\(chat:"))
      return exec.call(/(person)(z)?/u, "person");
    return exec.call(this, text);
  });

  expect(readEntrySource("- Quelle: (chat:person/p)").chat).toBeNull();
});

it("tolerates a split without parts", () => {
  const split = String.prototype.split;
  vi.spyOn(String.prototype, "split").mockImplementation(function (
    this: string,
    ...args: Parameters<typeof split>
  ) {
    if (args[0] instanceof RegExp) return [];
    return split.apply(this, args);
  });

  expect(parseMemoryDocument("text")).toEqual({ preamble: "", entries: [] });
});

it("tolerates a block without a first line", () => {
  const split = String.prototype.split;
  vi.spyOn(String.prototype, "split").mockImplementation(function (
    this: string,
    ...args: Parameters<typeof split>
  ) {
    if (typeof args[0] === "string") return [];
    return split.apply(this, args);
  });

  expect(parseMemoryDocument("## A").entries[0]?.title).toBe("");
});

it("orders undated topics on either side of a comparison", () => {
  const result = fitMemoryDocument(
    {
      preamble: "",
      entries: [entry("U1", null), entry("D", "2026-01-01"), entry("U2", null)],
    },
    1,
  );

  expect(result.moved.map((moved) => moved.title)).toEqual(["U1", "U2", "D"]);
});
