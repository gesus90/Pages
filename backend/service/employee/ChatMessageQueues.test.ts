import { expect, it } from "vitest";

import {
  markQueuedMessages,
  markSteeredMessages,
  queuedChatMessages,
  waitingInChat,
} from "./ChatMessageQueues";

import type { VirtualChatMessage } from "@/definition/VirtualChat";

function message(id: string, authorId: string | null): VirtualChatMessage {
  return { id, authorId, content: id, toolUses: [] };
}

it("marks only the queued messages", () => {
  const result = markQueuedMessages(
    [message("a", null), message("b", null)],
    new Map([["b", "limit"]]),
  );

  expect(result[0]).toEqual(message("a", null));
  expect(result[1]?.queue).toBe("limit");
});

it("lists the waiting messages after the last answer", () => {
  const messages = [
    message("a", null),
    message("b", "agent"),
    message("c", null),
    message("d", null),
  ];

  expect(waitingInChat(messages, new Set(["a", "c"]))).toEqual(
    new Map([["c", "chat"]]),
  );
});

it("lists waiting messages when no answer exists", () => {
  expect(waitingInChat([message("a", null)], new Set(["a"]))).toEqual(
    new Map([["a", "chat"]]),
  );
});

it("shows queued messages as limit messages", () => {
  expect(queuedChatMessages([{ id: "1", text: "hi" }])).toEqual([
    {
      id: "queued-1",
      authorId: null,
      content: "hi",
      toolUses: [],
      queue: "limit",
    },
  ]);
});

it("marks steered messages only with agents", () => {
  const result = markSteeredMessages(
    [message("a", null), message("b", null), message("c", null)],
    new Map([
      ["a", ["x"]],
      ["b", []],
    ]),
  );

  expect(result[0]?.steeredInto).toEqual(["x"]);
  expect(result[1]).toEqual(message("b", null));
  expect(result[2]).toEqual(message("c", null));
});
