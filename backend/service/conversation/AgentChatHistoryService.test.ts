import { expect, it, vi } from "vitest";

import {
  AgentChatHistoryService,
  historyMessageLink,
  historySnippet,
  historyWords,
} from "./AgentChatHistoryService";

import type { StoredHistoryMessage } from "@/backend/database/repositories/conversation/AgentChatHistoryRepository";
import type { AgentChatHistoryDependencies } from "./AgentChatHistoryService";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function stored(
  overrides: Partial<StoredHistoryMessage> = {},
): StoredHistoryMessage {
  return {
    source: "conversation",
    chatKind: "group",
    chatId: "g1",
    chatName: "Team",
    conversationId: "g1",
    messageId: "m1",
    position: 1,
    senderName: "Ann",
    createdAt: "2026-01-01T00:00:00.000Z",
    text: "hello world",
    ...overrides,
  };
}

function serviceOf(
  search: unknown[] = [],
  around: unknown = null,
): {
  service: AgentChatHistoryService;
  searchMock: ReturnType<typeof vi.fn>;
  aroundMock: ReturnType<typeof vi.fn>;
} {
  const searchMock = vi.fn(async () => search);
  const aroundMock = vi.fn(async () => around);
  return {
    service: new AgentChatHistoryService(
      doubleOf<AgentChatHistoryDependencies>({
        history: { search: searchMock, around: aroundMock },
      }),
    ),
    searchMock,
    aroundMock,
  };
}

it("splits a query into distinct lower-case words, at most eight", () => {
  expect(historyWords("  Foo  foo BAR ")).toEqual(["foo", "bar"]);
  expect(historyWords("a b c d e f g h i j")).toHaveLength(8);
  expect(historyWords("   ")).toEqual([]);
});

it("keeps a short text as a snippet and cuts a long one around the hit", () => {
  expect(historySnippet("short \n text", ["x"])).toBe("short text");
  const long = `${"a ".repeat(200)}needle${" b".repeat(200)}`;
  const middle = historySnippet(long, ["missing", "needle"]);
  expect(middle.startsWith("… ")).toBe(true);
  expect(middle.endsWith(" …")).toBe(true);
  expect(middle).toContain("needle");
  const head = historySnippet(`${"word ".repeat(100)}`, ["nothing"]);
  expect(head.startsWith("…")).toBe(false);
  expect(head.endsWith(" …")).toBe(true);
  const tail = historySnippet(`${"a ".repeat(200)}needle`, ["needle"]);
  expect(tail.startsWith("… ")).toBe(true);
  expect(tail.endsWith("…")).toBe(false);
});

it("links a message by chat kind", () => {
  expect(
    historyMessageLink("a1", {
      chatKind: "direct",
      chatId: "p",
      messageId: "m",
    }),
  ).toBe("/chat?kind=participant&id=a1&message=m");
  expect(
    historyMessageLink("a1", {
      chatKind: "group",
      chatId: "g",
      messageId: "m",
    }),
  ).toBe("/chat?kind=group&id=g&message=m");
});

it("answers an empty query without a search", async () => {
  const { service, searchMock } = serviceOf();

  expect(await service.bind("a1", null).search({ query: " " })).toEqual([]);
  expect(searchMock).not.toHaveBeenCalled();
});

it("searches with normalized filters and shapes the hits", async () => {
  const { service, searchMock } = serviceOf([
    stored(),
    stored({ messageId: "m2", text: "api_key=abcdefgh12345 hello world" }),
    stored({ messageId: "m3", text: "password=abcdefgh12345 only" }),
    stored({
      messageId: "m4",
      chatKind: "direct",
      chatId: "p1",
      conversationId: null,
      text: "hello world",
    }),
    stored({ messageId: "m5", conversationId: "other", text: "hello world" }),
  ]);

  const hits = await service
    .bind("a1", { kind: "conversation", conversationId: "g1" })
    .search({
      query: "Hello world",
      chat: " Team ",
      from: " ",
      since: "2026-01-02",
      until: "2026-01-03",
      limit: 4,
    });

  expect(searchMock).toHaveBeenCalledWith(
    "a1",
    { kind: "conversation", conversationId: "g1" },
    {
      words: ["hello", "world"],
      chat: "Team",
      sender: null,
      since: "2026-01-02T00:00:00.000Z",
      before: "2026-01-04T00:00:00.000Z",
      limit: 12,
    },
  );
  expect(hits.map((hit) => hit.messageId)).toEqual(["m1", "m2", "m4", "m5"]);
  expect(hits[0]).toEqual({
    messageId: "m1",
    chat: { kind: "group", id: "g1", name: "Team" },
    from: "Ann",
    at: "2026-01-01T00:00:00.000Z",
    snippet: "hello world",
    isThisChat: true,
    link: "/chat?kind=group&id=g1&message=m1",
  });
  expect(hits[1]?.snippet).toContain("[redacted]");
  expect(hits[2]?.isThisChat).toBe(false);
  expect(hits[3]?.link).toBeNull();
});

it("uses defaults for absent or malformed bounds and a sender filter", async () => {
  const { service, searchMock } = serviceOf();

  await service.bind("a1", null).search({
    query: "x",
    from: " Bob ",
    since: "2026-13-45",
    until: "tomorrow",
    limit: 1.5,
  });
  await service.bind("a1", null).search({ query: "x", limit: 99 });
  await service.bind("a1", null).search({ query: "x", limit: -4 });

  expect(searchMock.mock.calls[0]?.[2]).toMatchObject({
    sender: "Bob",
    since: null,
    before: null,
    limit: 30,
  });
  expect(searchMock.mock.calls[1]?.[2]).toMatchObject({ limit: 60 });
  expect(searchMock.mock.calls[2]?.[2]).toMatchObject({ limit: 3 });
});

it("marks the direct chat of the job as its own", async () => {
  const { service } = serviceOf([
    stored({
      chatKind: "direct",
      chatId: "p1",
      conversationId: null,
      text: "x",
    }),
    stored({
      messageId: "m2",
      chatKind: "direct",
      chatId: "p2",
      conversationId: null,
      text: "x",
    }),
  ]);

  const hits = await service
    .bind("a1", { kind: "direct", personId: "p1" })
    .search({ query: "x" });

  expect(hits.map((hit) => hit.isThisChat)).toEqual([true, false]);
  expect(hits[0]?.link).toBe("/chat?kind=participant&id=a1&message=m1");
});

it("reads nothing for a message that is not visible", async () => {
  const { service } = serviceOf([], null);

  expect(await service.bind("a1", null).read({ messageId: "m1" })).toBeNull();
});

it("reads an excerpt with masked, bounded texts", async () => {
  const hit = stored();
  const { service, aroundMock } = serviceOf([], {
    hit,
    messages: [
      stored({ text: "x".repeat(2100) }),
      stored({ messageId: "m0", text: "api_key=abcdefgh12345" }),
    ],
  });

  const excerpt = await service
    .bind("a1", { kind: "conversation", conversationId: "g1" })
    .read({ messageId: "m1", before: 99, after: 2 });

  expect(aroundMock).toHaveBeenCalledWith(
    "a1",
    { kind: "conversation", conversationId: "g1" },
    { messageId: "m1", before: 10, after: 2 },
  );
  expect(excerpt?.isThisChat).toBe(true);
  expect(excerpt?.messages[0]?.text).toBe(`${"x".repeat(2000)} …`);
  expect(excerpt?.messages[0]?.isHit).toBe(true);
  expect(excerpt?.messages[0]?.link).toContain("message=m1");
  expect(excerpt?.messages[1]?.isHit).toBe(false);
  expect(excerpt?.messages[1]?.text).toContain("[redacted]");
});

it("gives no links outside the chat of the job", async () => {
  const { service } = serviceOf([], { hit: stored(), messages: [stored()] });

  const excerpt = await service.bind("a1", null).read({ messageId: "m1" });

  expect(excerpt?.isThisChat).toBe(false);
  expect(excerpt?.messages[0]?.link).toBeNull();
});
