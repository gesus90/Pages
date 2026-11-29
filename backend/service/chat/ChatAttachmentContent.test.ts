import { beforeEach, expect, it, vi } from "vitest";

import {
  CHAT_ATTACHMENT_CHARACTERS,
  chatSelectionItem,
  isChatTextAttachment,
  readChatAgentAttachment,
} from "./ChatAttachmentContent";

import type { ChatAttachmentReader } from "./ChatAttachmentContent";
import type { StoredChatAttachment } from "@/backend/database/repositories/chat/ChatAttachmentRepository";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/security/AgentTextSafety", () => ({
  redactCredentials: (text: string) => text,
}));
vi.mock("@/backend/service/agents/AgentTicketAssetService", () => ({
  MAX_TICKET_ASSET_BYTES: 100,
}));

const documentReader = vi.hoisted(() => ({
  readChatDocument: vi.fn(),
}));

vi.mock("./ChatDocumentReader", () => ({
  CHAT_DOCUMENT_BYTES: 1000,
  chatDocumentText: (document: { text: string; truncated: boolean }) => ({
    text: document.text,
    characters: document.text.length,
    isTruncated: document.truncated,
  }),
  isChatDocumentType: (contentType: string) =>
    contentType === "application/pdf",
  readChatDocument: documentReader.readChatDocument,
}));

function attachmentOf(contentType: string): StoredChatAttachment {
  return {
    id: "a1",
    fileName: "f",
    contentType,
    size: 3,
    sessionId: "s1",
    messageId: null,
    storageName: "a1",
  };
}

function readerOf(
  text: string,
  bytes: Buffer | null = Buffer.from("x"),
): ChatAttachmentReader {
  return {
    readText: vi.fn(async () => text),
    readBytes: vi.fn(async () => bytes),
  };
}

beforeEach(() => {
  documentReader.readChatDocument.mockReset();
});

it("tells text attachments apart", () => {
  expect(isChatTextAttachment("text/plain")).toBe(true);
  expect(isChatTextAttachment("application/json")).toBe(true);
  expect(isChatTextAttachment("image/png")).toBe(false);
});

it("reads a whole text file", async () => {
  expect(
    await readChatAgentAttachment(
      attachmentOf("text/plain"),
      readerOf("abc"),
      false,
    ),
  ).toEqual({
    kind: "text",
    text: "abc",
    transfer: "full",
    isExtracted: false,
  });
});

it("truncates a long text file", async () => {
  const result = await readChatAgentAttachment(
    attachmentOf("text/plain"),
    readerOf("a".repeat(CHAT_ATTACHMENT_CHARACTERS + 1)),
    false,
  );
  expect(result).toMatchObject({
    transfer: "truncated",
    scope: { characters: CHAT_ATTACHMENT_CHARACTERS },
  });
});

it("reads documents", async () => {
  const pdf = attachmentOf("application/pdf");
  documentReader.readChatDocument.mockResolvedValueOnce({
    status: "read",
    document: { text: "t", truncated: false },
  });
  expect(await readChatAgentAttachment(pdf, readerOf(""), false)).toEqual({
    kind: "text",
    text: "t",
    transfer: "extracted",
    isExtracted: true,
  });
  documentReader.readChatDocument.mockResolvedValueOnce({
    status: "read",
    document: {
      text: "tt",
      truncated: true,
      pages: { read: 1, total: 2 },
    },
  });
  expect(await readChatAgentAttachment(pdf, readerOf(""), false)).toMatchObject(
    {
      transfer: "truncated",
      scope: { characters: 2, pages: { read: 1, total: 2 } },
    },
  );
  documentReader.readChatDocument.mockResolvedValueOnce({
    status: "read",
    document: { text: "tt", truncated: true },
  });
  expect(await readChatAgentAttachment(pdf, readerOf(""), false)).toMatchObject(
    { scope: { characters: 2 } },
  );
  documentReader.readChatDocument.mockResolvedValueOnce({ status: "noText" });
  expect(await readChatAgentAttachment(pdf, readerOf(""), false)).toEqual({
    kind: "none",
    transfer: "noText",
  });
  expect(await readChatAgentAttachment(pdf, readerOf("", null), false)).toEqual(
    { kind: "none", transfer: "tooLarge" },
  );
});

it("reads images only when they can be sent", async () => {
  const png = attachmentOf("image/png");
  const bytes = Buffer.from("png");
  expect(await readChatAgentAttachment(png, readerOf("", bytes), true)).toEqual(
    { kind: "image", data: bytes, transfer: "full" },
  );
  expect(await readChatAgentAttachment(png, readerOf("", null), true)).toEqual({
    kind: "none",
    transfer: "tooLarge",
  });
  expect(await readChatAgentAttachment(png, readerOf(""), false)).toEqual({
    kind: "none",
    transfer: "unsupported",
  });
  expect(
    await readChatAgentAttachment(
      attachmentOf("video/mp4"),
      readerOf(""),
      true,
    ),
  ).toEqual({ kind: "none", transfer: "unsupported" });
});

it("reports an unreadable file", async () => {
  const reader: ChatAttachmentReader = {
    readText: vi.fn(async () => {
      throw new Error("gone");
    }),
    readBytes: vi.fn(),
  };
  expect(
    await readChatAgentAttachment(attachmentOf("text/plain"), reader, false),
  ).toEqual({ kind: "none", transfer: "unreadable" });
});

it("builds the selection entry", () => {
  const attachment = attachmentOf("text/plain");
  expect(
    chatSelectionItem(attachment, {
      kind: "text",
      text: "",
      transfer: "truncated",
      scope: { characters: 5 },
      isExtracted: false,
    }),
  ).toMatchObject({ attachmentId: "a1", scope: { characters: 5 } });
  expect(
    chatSelectionItem(attachment, {
      kind: "text",
      text: "",
      transfer: "full",
      isExtracted: false,
    }),
  ).not.toHaveProperty("scope");
  expect(
    chatSelectionItem(attachment, { kind: "none", transfer: "unsupported" }),
  ).toMatchObject({ transfer: "unsupported" });
});
