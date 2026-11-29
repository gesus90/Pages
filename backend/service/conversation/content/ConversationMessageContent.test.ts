import { expect, it, vi } from "vitest";

import {
  ConversationMessageContent,
  EMPTY_MESSAGE_CONTENT,
} from "./ConversationMessageContent";

import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type {
  ConversationAttachment,
  ConversationAttachmentReference,
  ConversationLink,
} from "@/definition/ConversationContent";

function message(
  id: string,
  notice: StoredConversationMessage["notice"] = null,
): StoredConversationMessage {
  return {
    id,
    sequence: 1,
    conversationId: "c",
    senderId: "u",
    clientMessageId: id,
    text: "",
    mentions: [],
    createdAt: "2026-01-01T00:00:00Z",
    voice: null,
    notice,
  };
}

const attachment: ConversationAttachment = {
  id: "a",
  name: "n",
  mimeType: "text/plain",
  sizeBytes: 1,
  kind: "file",
  url: "/u",
};
const link: ConversationLink = {
  url: "https://x.example/",
  domain: "x.example",
  title: "",
  description: "",
  imageUrl: null,
  embeddable: false,
};
const reference: ConversationAttachmentReference = {
  attachmentId: "a",
  state: "deleted",
  name: "n",
  sourceMessageId: "m",
  senderName: "S",
};

it("has an empty content constant", () => {
  expect(EMPTY_MESSAGE_CONTENT).toEqual({ attachments: [], links: [] });
});

it("describes messages without references", async () => {
  const forLinks = vi.fn(async () => new Map([["m1", [link]]]));
  const reader = new ConversationMessageContent(
    { forMessages: async () => new Map([["m1", [attachment]]]) },
    { forMessages: forLinks },
  );
  const notice = message("m2", "agent_failed");
  const result = await reader.describe([message("m1"), notice]);
  expect(forLinks).toHaveBeenCalledWith([message("m1")]);
  expect(result.get("m1")).toEqual({
    attachments: [attachment],
    links: [link],
  });
  expect(result.get("m2")).toEqual({ attachments: [], links: [] });
});

it("adds shown references", async () => {
  const reader = new ConversationMessageContent(
    { forMessages: async () => new Map() },
    { forMessages: async () => new Map() },
    { forMessages: async () => new Map([["m1", [reference]]]) },
  );
  const result = await reader.describe([message("m1"), message("m2")]);
  expect(result.get("m1")?.references).toEqual([reference]);
  expect(result.get("m2")).toEqual({ attachments: [], links: [] });
});
