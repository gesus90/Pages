import { expect, it } from "vitest";

import {
  PICA_CHAT_READ_SCHEMA,
  PICA_CHAT_SEND_SCHEMA,
  PICA_CHATS_LIST_SCHEMA,
  PICA_TARGET_SEARCH_RESULT,
} from "./PicaChatToolSchemas";

it("accepts the inputs of the chat tools", () => {
  expect(PICA_CHATS_LIST_SCHEMA.safeParse({ cursor: "c" }).success).toBe(true);
  expect(
    PICA_CHAT_READ_SCHEMA.safeParse({ chatId: "c-1", beforeMessageId: "m_1" })
      .success,
  ).toBe(true);
  expect(
    PICA_CHAT_SEND_SCHEMA.safeParse({
      target: { type: "agent", id: "a1" },
      text: " hello ",
      waitForReply: true,
      timeoutSeconds: 5,
    }).success,
  ).toBe(true);
});

it("rejects malformed identifiers and empty texts", () => {
  expect(PICA_CHAT_READ_SCHEMA.safeParse({ chatId: "a b" }).success).toBe(
    false,
  );
  expect(
    PICA_CHAT_SEND_SCHEMA.safeParse({ chatId: "c", text: "  " }).success,
  ).toBe(false);
  expect(
    PICA_CHAT_SEND_SCHEMA.safeParse({
      chatId: "c",
      text: "x",
      timeoutSeconds: 0,
    }).success,
  ).toBe(false);
});

it("reads the targets of a search answer", () => {
  expect(
    PICA_TARGET_SEARCH_RESULT.safeParse({
      targets: [{ targetType: "person", id: "p", name: "N" }],
      nextCursor: null,
    }).success,
  ).toBe(true);
  expect(PICA_TARGET_SEARCH_RESULT.safeParse({ targets: [] }).success).toBe(
    false,
  );
});
