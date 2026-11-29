import { beforeEach, expect, it, vi } from "vitest";

import { readChatAttachmentPreview } from "./ChatAttachmentPreviews";

import type { ChatAttachmentReader } from "./ChatAttachmentContent";
import type { StoredChatAttachment } from "@/backend/database/repositories/chat/ChatAttachmentRepository";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const documentReader = vi.hoisted(() => ({ readChatDocument: vi.fn() }));

vi.mock("./ChatDocumentReader", () => ({
  CHAT_DOCUMENT_BYTES: 1000,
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

it("previews plain text and cuts long text", async () => {
  expect(
    await readChatAttachmentPreview(
      attachmentOf("text/plain"),
      readerOf("hello"),
    ),
  ).toEqual({ kind: "text", text: "hello", isTruncated: false });
  expect(
    await readChatAttachmentPreview(
      attachmentOf("text/plain"),
      readerOf("a".repeat(20_001)),
    ),
  ).toMatchObject({ isTruncated: true });
});

it("formats JSON and keeps invalid or cut JSON as it is", async () => {
  const json = attachmentOf("application/json");
  expect(await readChatAttachmentPreview(json, readerOf('{"a":1}'))).toEqual({
    kind: "text",
    text: '{\n  "a": 1\n}',
    isTruncated: false,
  });
  expect(await readChatAttachmentPreview(json, readerOf("{bad"))).toMatchObject(
    { text: "{bad" },
  );
  const cut = await readChatAttachmentPreview(
    json,
    readerOf(`"${"a".repeat(20_001)}"`),
  );
  expect(cut).toMatchObject({ isTruncated: true });
});

it("previews CSV as a table", async () => {
  const csv = attachmentOf("text/csv");
  expect(
    await readChatAttachmentPreview(
      csv,
      readerOf('a;b;c\r\n1;"x;""y""\nz";3\n4;5'),
    ),
  ).toEqual({
    kind: "table",
    sheet: null,
    rows: [
      ["a", "b", "c"],
      ["1", 'x;"y"\nz', "3"],
      ["4", "5"],
    ],
    isTruncated: false,
  });
  expect(
    await readChatAttachmentPreview(csv, readerOf("a,b\n1,2\n")),
  ).toMatchObject({
    rows: [
      ["a", "b"],
      ["1", "2"],
    ],
  });
  expect(
    await readChatAttachmentPreview(csv, readerOf("a\tb\n1\t2")),
  ).toMatchObject({
    rows: [
      ["a", "b"],
      ["1", "2"],
    ],
  });
  expect(await readChatAttachmentPreview(csv, readerOf(""))).toMatchObject({
    rows: [],
  });
});

it("bounds wide and long tables", async () => {
  const csv = attachmentOf("text/csv");
  const wide = Array.from({ length: 31 }, (_, i) => i).join(",");
  const rows = Array.from({ length: 205 }, () => "x").join("\n");
  const wideResult = await readChatAttachmentPreview(csv, readerOf(wide));
  expect(wideResult).toMatchObject({ isTruncated: true });
  const longResult = await readChatAttachmentPreview(csv, readerOf(rows));
  expect(longResult).toMatchObject({ isTruncated: true });
  expect(longResult.kind === "table" && longResult.rows.length).toBe(200);
  const cutResult = await readChatAttachmentPreview(
    csv,
    readerOf("a".repeat(20_001)),
  );
  expect(cutResult).toMatchObject({ isTruncated: true });
});

it("previews documents", async () => {
  const pdf = attachmentOf("application/pdf");
  documentReader.readChatDocument.mockResolvedValueOnce({
    status: "read",
    document: {
      sections: [
        { kind: "page", number: 1, text: "abc" },
        { kind: "page", number: 2, text: "def" },
      ],
      sheets: [],
      isTruncated: false,
    },
  });
  expect(await readChatAttachmentPreview(pdf, readerOf(""))).toMatchObject({
    kind: "sections",
    isTruncated: false,
  });
  documentReader.readChatDocument.mockResolvedValueOnce({
    status: "read",
    document: {
      sections: [
        { kind: "page", number: 1, text: "a".repeat(20_000) },
        { kind: "page", number: 2, text: "def" },
      ],
      sheets: [],
      isTruncated: false,
    },
  });
  const sections = await readChatAttachmentPreview(pdf, readerOf(""));
  expect(sections).toMatchObject({ isTruncated: true });
  expect(sections.kind === "sections" && sections.sections).toHaveLength(1);
  documentReader.readChatDocument.mockResolvedValueOnce({
    status: "read",
    document: {
      sections: [],
      sheets: [
        { name: "S1", rows: [["a"]] },
        { name: "S2", rows: [["b"]] },
      ],
      isTruncated: false,
    },
  });
  expect(await readChatAttachmentPreview(pdf, readerOf(""))).toEqual({
    kind: "table",
    sheet: "S1",
    rows: [["a"]],
    isTruncated: true,
  });
  documentReader.readChatDocument.mockResolvedValueOnce({ status: "noText" });
  expect(await readChatAttachmentPreview(pdf, readerOf(""))).toEqual({
    kind: "unavailable",
    reason: "noText",
  });
  expect(await readChatAttachmentPreview(pdf, readerOf("", null))).toEqual({
    kind: "unavailable",
    reason: "tooLarge",
  });
});

it("reports unsupported and unreadable attachments", async () => {
  expect(
    await readChatAttachmentPreview(attachmentOf("video/mp4"), readerOf("")),
  ).toEqual({ kind: "unavailable", reason: "unsupported" });
  const reader: ChatAttachmentReader = {
    readText: vi.fn(async () => {
      throw new Error("gone");
    }),
    readBytes: vi.fn(),
  };
  expect(
    await readChatAttachmentPreview(attachmentOf("text/plain"), reader),
  ).toEqual({ kind: "unavailable", reason: "unreadable" });
});
