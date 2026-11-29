import { expect, it } from "vitest";

import {
  agentAttachmentKind,
  attachmentExtension,
  readableSize,
} from "./ConversationAttachmentKinds";

it("returns the lower-case extension with its dot", () => {
  expect(attachmentExtension("Report.PDF")).toBe(".pdf");
  expect(attachmentExtension("README")).toBe("");
});

it.each([
  ["a.bin", "image/PNG; charset=x", "image"],
  ["a.bin", "application/pdf", "pdf"],
  ["a.PDF", "application/octet-stream", "pdf"],
  ["a.bin", "application/vnd.oasis.opendocument.text", "word"],
  ["a.docx", "application/octet-stream", "word"],
  ["a.bin", "application/vnd.oasis.opendocument.presentation", "slides"],
  ["a.pptx", "", "slides"],
  ["a.bin", "text/csv", "sheet"],
  ["a.xlsx", "", "sheet"],
  ["a.bin", "audio/mpeg", "audio"],
  ["a.bin", "video/mp4", "video"],
  ["a.bin", "text/plain", "text"],
  ["a.bin", "application/json", "text"],
  ["a.bin", "image/svg+xml", "text"],
  ["a.md", "application/octet-stream", "text"],
  ["a.zip", "application/zip", "binary"],
])("classifies %s with %s as %s", (name, mimeType, kind) => {
  expect(agentAttachmentKind(name, mimeType)).toBe(kind);
});

it("formats sizes for people", () => {
  expect(readableSize(512)).toBe("512 B");
  expect(readableSize(1536)).toBe("1,5 KB");
  expect(readableSize(4 * 1024 * 1024)).toBe("4,0 MB");
  expect(readableSize(3 * 1024 ** 3)).toBe("3,0 GB");
  expect(readableSize(2048 * 1024 ** 3)).toBe("2048,0 GB");
});
