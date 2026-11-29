import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  chatSelectionItem: vi.fn(),
  createChatPrompt: vi.fn(),
  readChatAgentAttachment: vi.fn(),
}));

vi.mock("../ChatAttachmentContent", () => ({
  chatSelectionItem: mocks.chatSelectionItem,
  readChatAgentAttachment: mocks.readChatAgentAttachment,
}));
vi.mock("../ChatPrompt", () => ({ createChatPrompt: mocks.createChatPrompt }));

import {
  continuedPicaBrief,
  picaSteerText,
  picaTurnPrompt,
  readPicaAttachments,
} from "./PicaAcpContent";

import type { StoredChatAttachment } from "@/backend/database/repositories/chat/ChatAttachmentRepository";
import type { PicaAttachmentReader, PicaTurnBrief } from "./PicaAcpContent";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const attachment = doubleOf<StoredChatAttachment>({
  id: "a/1",
  fileName: "f.txt",
  contentType: "text/plain",
  size: 3,
});
const reader = doubleOf<PicaAttachmentReader>({});

function textContent(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { kind: "text", transfer: "full", text: "body", ...overrides };
}

async function readWith(
  content: unknown,
  capabilities?: { image?: boolean; embeddedContext?: boolean },
): ReturnType<typeof readPicaAttachments> {
  mocks.readChatAgentAttachment.mockResolvedValue(content);
  return readPicaAttachments([attachment], reader, capabilities);
}

function labelOf(result: Awaited<ReturnType<typeof readWith>>): unknown {
  const first = result.blocks[0];
  return JSON.parse((first as { text: string }).text.split(": ")[1] ?? "");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.chatSelectionItem.mockReturnValue({ item: true });
});

it("sends text as a plain block without embedded context", async () => {
  const result = await readWith(textContent());

  expect(result.blocks[1]).toEqual({ type: "text", text: "body" });
  expect(result.items).toEqual([{ item: true }]);
  expect(labelOf(result)).toEqual({
    fileName: "f.txt",
    contentType: "text/plain",
    size: 3,
    transfer: "full",
  });
  expect(mocks.readChatAgentAttachment).toHaveBeenCalledWith(
    attachment,
    reader,
    false,
  );
});

it("embeds text as a resource and names extracted text and its scope", async () => {
  const result = await readWith(
    textContent({ isExtracted: true, scope: "pages 1-2" }),
    { embeddedContext: true, image: true },
  );

  expect(result.blocks[1]).toEqual({
    type: "resource",
    resource: {
      uri: "pages-chat://attachment/a%2F1",
      mimeType: "text/plain",
      text: "body",
    },
  });
  expect(labelOf(result)).toMatchObject({
    note: "Text aus dem Dokument, ohne Layout und Bilder",
    scope: "pages 1-2",
  });
  expect(mocks.readChatAgentAttachment).toHaveBeenCalledWith(
    attachment,
    reader,
    true,
  );
});

it("keeps the content type of an embedded text that was not extracted", async () => {
  const result = await readWith(textContent({ isExtracted: false }), {
    embeddedContext: true,
  });

  expect(result.blocks[1]).toMatchObject({
    resource: { mimeType: "text/plain" },
  });
  expect(labelOf(result)).not.toHaveProperty("note");
});

it("sends an image as a base64 block", async () => {
  const result = await readWith({
    kind: "image",
    transfer: "full",
    data: Buffer.from("hi"),
  });

  expect(result.blocks[1]).toEqual({
    type: "image",
    mimeType: "text/plain",
    data: "aGk=",
  });
  expect(labelOf(result)).not.toHaveProperty("note");
});

it("only names an attachment that did not arrive", async () => {
  const result = await readWith({ kind: "none", transfer: "skipped" });

  expect(result.blocks).toHaveLength(1);
});

it("handles several attachments and none", async () => {
  mocks.readChatAgentAttachment.mockResolvedValue(textContent());

  const two = await readPicaAttachments([attachment, attachment], reader, null);

  expect(two.blocks).toHaveLength(4);
  expect(two.items).toHaveLength(2);
  await expect(readPicaAttachments([], reader, undefined)).resolves.toEqual({
    blocks: [],
    items: [],
  });
});

const brief = doubleOf<PicaTurnBrief>({
  instructions: "rules",
  prompt: { history: ["h"], summary: "s", other: 1 },
});

it("drops history and summary of a continued session", () => {
  expect(continuedPicaBrief(brief)).toEqual({
    instructions: "rules",
    prompt: { history: [], summary: null, other: 1 },
  });
});

it("keeps the context of a brief that asks for it", () => {
  const keeping = doubleOf<PicaTurnBrief>({ ...brief, keepsContext: true });

  expect(continuedPicaBrief(keeping)).toBe(keeping);
});

it("opens the prompt with the instructions and the conversation", () => {
  mocks.createChatPrompt.mockReturnValue("conversation");

  const prompt = picaTurnPrompt(brief, "hello", [attachment]);

  expect(prompt).toBe("rules\n\n---\n\nconversation");
  expect(mocks.createChatPrompt).toHaveBeenCalledWith({
    history: ["h"],
    summary: "s",
    other: 1,
    message: "hello",
    attachments: [
      { fileName: "f.txt", contentType: "text/plain", size: 3, text: null },
    ],
    steps: [],
    isLastStep: false,
    nativeTools: true,
  });
});

it("quotes a steering message with credentials masked", () => {
  const text = picaSteerText(
    'say "hi" sk-abcdefghijklmnopqrstuvwxyz0123456789',
  );

  expect(text).toContain('"say \\"hi\\"');
  expect(text).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
});
