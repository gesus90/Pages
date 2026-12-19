import { beforeEach, expect, it, vi } from "vitest";

import { ConversationAttachments } from "./ConversationAttachments";
import { createImageThumbnail } from "./ConversationImageThumbnails";

import type { ConversationAttachmentsDependencies } from "./ConversationAttachments";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./ConversationImageThumbnails", () => ({
  createImageThumbnail: vi.fn(),
}));

const attachments = {
  insert: vi.fn(),
  setThumbnail: vi.fn(),
  find: vi.fn(),
};
const fileStore = { write: vi.fn(), open: vi.fn(), remove: vi.fn() };
const target = { conversationId: "c1", senderId: "agent" };

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function create(): ConversationAttachments {
  return new ConversationAttachments(
    doubleOf<ConversationAttachmentsDependencies>({
      attachments,
      conversations: {},
      files: fileStore,
      createId: () => "new-id",
    }),
  );
}

async function* chunks(...parts: string[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) yield Buffer.from(part);
}

beforeEach(() => {
  for (const mock of [
    ...Object.values(attachments),
    ...Object.values(fileStore),
    vi.mocked(createImageThumbnail),
  ])
    mock.mockReset();
  fileStore.write.mockImplementation(
    async (source: AsyncIterable<Uint8Array>) => {
      for await (const chunk of source) void chunk;
      return { storageName: "stored-file", size: 5 };
    },
  );
  attachments.setThumbnail.mockResolvedValue(true);
  attachments.find.mockResolvedValue({ id: "new-id", thumbnail: {} });
});

it("makes a preview for a staged PNG that brings none", async () => {
  vi.mocked(createImageThumbnail).mockResolvedValueOnce({
    mimeType: "image/webp",
    source: chunks("w"),
  });

  await create().stage(target, {
    name: "a.png",
    mimeType: "image/png",
    source: chunks("a"),
  });

  expect(createImageThumbnail).toHaveBeenCalledWith(
    fileStore,
    expect.objectContaining({
      storageName: "stored-file",
      mimeType: "image/png",
    }),
  );
  expect(attachments.setThumbnail).toHaveBeenCalledWith(
    "new-id",
    expect.objectContaining({ mimeType: "image/webp" }),
  );
});

it("keeps the preview a file brings along instead of making one", async () => {
  await create().stage(target, {
    name: "a.png",
    mimeType: "image/png",
    source: chunks("a"),
    thumbnail: { mimeType: "image/png", source: chunks("p") },
  });

  expect(createImageThumbnail).not.toHaveBeenCalled();
  expect(attachments.setThumbnail).toHaveBeenCalledOnce();
});

it("stages an image without a preview when none can be made", async () => {
  vi.mocked(createImageThumbnail).mockResolvedValueOnce(null);

  const stored = await create().stage(target, {
    name: "a.png",
    mimeType: "image/png",
    source: chunks("a"),
  });

  expect(stored.id).toBe("new-id");
  expect(attachments.insert).toHaveBeenCalledOnce();
  expect(attachments.setThumbnail).not.toHaveBeenCalled();
});

it("stages an image whose preview cannot be stored", async () => {
  vi.mocked(createImageThumbnail).mockResolvedValueOnce({
    mimeType: "image/webp",
    source: chunks("w"),
  });
  attachments.setThumbnail.mockRejectedValueOnce(new Error("disk"));

  const stored = await create().stage(target, {
    name: "a.png",
    mimeType: "image/png",
    source: chunks("a"),
  });

  expect(stored.id).toBe("new-id");
  expect(attachments.insert).toHaveBeenCalledOnce();
});
