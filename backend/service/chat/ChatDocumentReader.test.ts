import { beforeEach, expect, it, vi } from "vitest";

import {
  chatDocumentText,
  isChatDocumentType,
  readChatDocument,
} from "./ChatDocumentReader";
import { readOfficeDocument } from "./ChatOfficeText";
import { readPdfDocument } from "./ChatPdfText";
import { ChatZipError } from "./ChatZipArchive";

import type { ChatDocument } from "./ChatDocumentReader";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./ChatOfficeText", () => ({ readOfficeDocument: vi.fn() }));
vi.mock("./ChatPdfText", () => ({ readPdfDocument: vi.fn() }));

const WORD =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

beforeEach(() => {
  vi.mocked(readOfficeDocument).mockReset();
  vi.mocked(readPdfDocument).mockReset();
});

it("tells which types are read as documents", () => {
  expect(isChatDocumentType("application/pdf")).toBe(true);
  expect(isChatDocumentType(WORD)).toBe(true);
  expect(isChatDocumentType("text/plain")).toBe(false);
});

it("refuses a file above the document limit", async () => {
  const bytes = Buffer.alloc(100 * 1024 * 1024);
  expect(await readChatDocument("application/pdf", bytes)).toEqual({
    status: "tooLarge",
  });
});

it("hands a PDF to the PDF reader", async () => {
  vi.mocked(readPdfDocument).mockResolvedValue({ status: "noText" });
  expect(await readChatDocument("application/pdf", Buffer.from("x"))).toEqual({
    status: "noText",
  });
});

it("reports an unsupported Office type", async () => {
  vi.mocked(readOfficeDocument).mockReturnValue(null);
  expect(await readChatDocument("text/plain", Buffer.from("x"))).toEqual({
    status: "unsupported",
  });
});

it("reports a document without text", async () => {
  vi.mocked(readOfficeDocument).mockReturnValue({
    sections: [],
    sheets: [{ name: "A", rows: [] }],
    isTruncated: false,
  });
  expect(await readChatDocument(WORD, Buffer.from("x"))).toEqual({
    status: "noText",
  });
});

it("reads a document with sections or sheet rows", async () => {
  const withSection: ChatDocument = {
    sections: [{ kind: "document", number: 1, text: "a" }],
    sheets: [],
    isTruncated: false,
  };
  vi.mocked(readOfficeDocument).mockReturnValueOnce(withSection);
  expect(await readChatDocument(WORD, Buffer.from("x"))).toEqual({
    status: "read",
    document: withSection,
  });
  const withRows: ChatDocument = {
    sections: [],
    sheets: [{ name: "A", rows: [["1"]] }],
    isTruncated: false,
  };
  vi.mocked(readOfficeDocument).mockReturnValueOnce(withRows);
  expect((await readChatDocument(WORD, Buffer.from("x"))).status).toBe("read");
});

it("maps zip failures and other errors to a reason", async () => {
  vi.mocked(readOfficeDocument).mockImplementationOnce(() => {
    throw new ChatZipError("encrypted");
  });
  expect(await readChatDocument(WORD, Buffer.from("x"))).toEqual({
    status: "encrypted",
  });
  vi.mocked(readOfficeDocument).mockImplementationOnce(() => {
    throw new Error("boom");
  });
  expect(await readChatDocument(WORD, Buffer.from("x"))).toEqual({
    status: "unreadable",
  });
});

it("writes sections and sheets as text and cuts it", () => {
  const document: ChatDocument = {
    sections: [
      { kind: "page", number: 1, text: "eins" },
      { kind: "slide", number: 2, text: "zwei" },
      { kind: "document", number: 1, text: "drei" },
    ],
    sheets: [{ name: "T", rows: [["a", "b"]] }],
    isTruncated: false,
  };
  const full = chatDocumentText(document, 1000);
  expect(full.text).toBe(
    'Seite 1:\neins\n\nFolie 2:\nzwei\n\ndrei\n\nTabelle "T":\na\tb',
  );
  expect(full.isTruncated).toBe(false);

  const cut = chatDocumentText(document, 5);
  expect(cut.text).toBe("Seite");
  expect(cut.characters).toBe(full.characters);
  expect(cut.isTruncated).toBe(true);

  expect(
    chatDocumentText({ ...document, isTruncated: true }, 1000).isTruncated,
  ).toBe(true);
});
