import { Readable } from "node:stream";

import { beforeEach, expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";
import { logCaughtError } from "@/backend/logging/Logger";
import { FileTooLargeError } from "@/backend/storage/WikiFileStore";
import { CONVERSATION_MODEL_MIME_TYPE } from "@/definition/ConversationInteractiveContent";

import {
  ConversationAttachments,
  conversationAttachmentUrl,
  isConversationAttachmentExpired,
  readAttachmentMimeType,
  toConversationAttachment,
} from "./ConversationAttachments";
import { inspectModelStream } from "./ConversationModelFiles";

import type { ConversationAttachmentsDependencies } from "./ConversationAttachments";
import type { User } from "@/definition/User";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./ConversationModelFiles", () => ({ inspectModelStream: vi.fn() }));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const NOW = new Date("2026-03-01T00:00:00.000Z");
const person = doubleOf<User>({ id: "u1" });

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "a1",
    conversationId: "c1",
    messageId: "m1",
    uploaderId: "u1",
    name: "photo.png",
    mimeType: "image/png",
    sizeBytes: 100,
    storageName: "file-a1",
    thumbnail: null,
    media: null,
    document: null,
    sha256: null,
    createdAt: "2026-02-01T00:00:00.000Z",
    expiresAt: null,
    expiredAt: null,
    ...overrides,
  };
}

const attachments = {
  insert: vi.fn(),
  removeUnbound: vi.fn(),
  setThumbnail: vi.fn(),
  find: vi.fn(),
  forMessages: vi.fn(),
  forConversation: vi.fn(),
  removeUnboundBefore: vi.fn(),
  storageNames: vi.fn(),
  expireDue: vi.fn(),
  setMediaFacts: vi.fn(),
  setDocumentFacts: vi.fn(),
  bind: vi.fn(),
  imagesOfConversation: vi.fn(),
  mediaOfConversation: vi.fn(),
};
const findForMember = vi.fn();
const fileStore = {
  write: vi.fn(),
  open: vi.fn(),
  remove: vi.fn(),
  sweep: vi.fn(),
};
const packageFiles = {
  storageNamesOf: vi.fn(),
  storageNames: vi.fn(),
  removeExpired: vi.fn(),
};

function create(
  options: { clock?: boolean; packages?: boolean; directory?: boolean } = {},
): ConversationAttachments {
  const { clock = true, packages = true, directory = true } = options;
  return new ConversationAttachments(
    doubleOf<ConversationAttachmentsDependencies>({
      attachments,
      conversations: { findForMember },
      files: fileStore,
      ...(directory
        ? {
            directory: {
              read: () =>
                Promise.resolve({
                  participant: (id: string) => ({ name: `Name-${id}` }),
                }),
            },
          }
        : {}),
      ...(packages ? { packageFiles } : {}),
      ...(clock ? { now: () => NOW, createId: () => "new-id" } : {}),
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
    ...Object.values(packageFiles),
    findForMember,
    vi.mocked(inspectModelStream),
    vi.mocked(logCaughtError),
  ])
    mock.mockReset();
  findForMember.mockResolvedValue({ id: "c1" });
  fileStore.write.mockImplementation(
    async (
      source: AsyncIterable<Uint8Array>,
      options: { limitFor: () => number },
    ) => {
      expect(options.limitFor()).toBeGreaterThan(0);
      for await (const chunk of source) void chunk;
      return { storageName: "stored-file", size: 5 };
    },
  );
  fileStore.open.mockReturnValue(Readable.from([]));
  attachments.insert.mockResolvedValue(undefined);
  attachments.find.mockResolvedValue(row());
  attachments.setThumbnail.mockResolvedValue(true);
  attachments.forMessages.mockResolvedValue(new Map());
  attachments.removeUnbound.mockResolvedValue(null);
  packageFiles.storageNamesOf.mockResolvedValue(["pkg"]);
  packageFiles.storageNames.mockResolvedValue(["known-pkg"]);
  packageFiles.removeExpired.mockResolvedValue(["pkg-expired"]);
  vi.mocked(inspectModelStream).mockResolvedValue(doubleOf({ isValid: true }));
});

it("maps stored attachments for clients", () => {
  expect(conversationAttachmentUrl("a/b")).toBe("/chat/files/a%2Fb");
  const plain = toConversationAttachment(doubleOf(row()));
  expect(plain).not.toHaveProperty("thumbnailUrl");
  expect(plain).toMatchObject({ kind: "image", url: "/chat/files/a1" });
  const rich = toConversationAttachment(
    doubleOf(
      row({
        thumbnail: { storageName: "t", mimeType: "image/png", sizeBytes: 1 },
        expiresAt: "2026-03-05T00:00:00.000Z",
        sha256: "abc",
        media: { width: 4, height: 3, durationMs: 1000 },
        document: { pageCount: 2, title: "T" },
      }),
    ),
  );
  expect(rich).toMatchObject({
    thumbnailUrl: "/chat/files/a1/thumbnail",
    expiresAt: "2026-03-05T00:00:00.000Z",
    sha256: "abc",
    width: 4,
    pageCount: 2,
  });
  const gone = toConversationAttachment(
    doubleOf(
      row({
        thumbnail: { storageName: "t", mimeType: "image/png", sizeBytes: 1 },
        expiredAt: "2026-02-02T00:00:00.000Z",
      }),
    ),
  );
  expect(gone).not.toHaveProperty("thumbnailUrl");
  expect(gone.expiredAt).toBe("2026-02-02T00:00:00.000Z");
});

it("decides whether a file is expired", () => {
  const check = (fields: Record<string, unknown>): boolean =>
    isConversationAttachmentExpired(
      doubleOf({ expiresAt: null, expiredAt: null, ...fields }),
      NOW,
    );
  expect(check({ expiredAt: "x" })).toBe(true);
  expect(check({ expiresAt: "2026-02-01T00:00:00.000Z" })).toBe(true);
  expect(check({ expiresAt: "2026-04-01T00:00:00.000Z" })).toBe(false);
  expect(check({})).toBe(false);
});

it("reads a declared MIME type", () => {
  expect(readAttachmentMimeType("Image/PNG; q=1")).toBe("image/png");
  expect(readAttachmentMimeType("nonsense")).toBe("application/octet-stream");
  expect(readAttachmentMimeType("")).toBe("application/octet-stream");
});

it("uploads a file of a member", async () => {
  const stored = await create().upload(
    person,
    { conversationId: "c1", name: " a.png ", mimeType: "image/PNG" },
    chunks("ab", "cd"),
  );
  expect(stored).toMatchObject({ id: "new-id", name: "a.png", sizeBytes: 5 });
  expect(attachments.insert).toHaveBeenCalledWith(
    expect.objectContaining({ uploaderId: "u1", position: 0 }),
  );
  expect(stored.sha256).toMatch(/^[0-9a-f]{64}$/u);
});

it("generates an ID and uses the clock without a given one", async () => {
  const stored = await create({ clock: false }).upload(
    person,
    { conversationId: "c1", name: "a.png", mimeType: "image/png" },
    chunks("a"),
  );
  expect(stored.id).toMatch(/^[0-9a-f-]{36}$/u);
});

it("refuses an upload with a bad name or for a non-member", async () => {
  const content = create();
  const upload = { conversationId: "c1", name: "", mimeType: "image/png" };
  await expect(content.upload(person, upload, chunks())).rejects.toMatchObject({
    code: "invalid",
  });
  findForMember.mockResolvedValue(null);
  await expect(
    content.upload(person, { ...upload, name: "a" }, chunks()),
  ).rejects.toMatchObject({ code: "not_found" });
  await expect(
    content.upload(
      person,
      { ...upload, name: "a", conversationId: "bad id" },
      chunks(),
    ),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("checks uploaded models and stores broken ones as plain bytes", async () => {
  const content = create();
  const upload = { conversationId: "c1", name: "M.GLB", mimeType: "x/y" };
  expect(await content.upload(person, upload, chunks("a"))).toMatchObject({
    mimeType: CONVERSATION_MODEL_MIME_TYPE,
  });
  vi.mocked(inspectModelStream).mockResolvedValue(doubleOf({ isValid: false }));
  expect(await content.upload(person, upload, chunks("a"))).toMatchObject({
    mimeType: "application/octet-stream",
  });
});

it("leaves nothing behind when an upload fails", async () => {
  const content = create();
  const upload = { conversationId: "c1", name: "a", mimeType: "image/png" };
  fileStore.write.mockRejectedValueOnce(new FileTooLargeError());
  await expect(content.upload(person, upload, chunks())).rejects.toMatchObject({
    code: "too_large",
  });
  const failure = new Error("disk");
  fileStore.write.mockRejectedValueOnce(failure);
  await expect(content.upload(person, upload, chunks())).rejects.toBe(failure);
  attachments.insert.mockRejectedValueOnce(failure);
  await expect(content.upload(person, upload, chunks())).rejects.toBe(failure);
  expect(fileStore.remove).toHaveBeenCalledWith(["stored-file"]);
});

it("stages an agent file with a 72 hour lifetime", async () => {
  const stored = await create().stage(
    { conversationId: "c1", senderId: "agent" },
    { name: "a.txt", mimeType: "text/plain", source: chunks("a") },
  );
  expect(stored.expiresAt).toBe("2026-03-04T00:00:00.000Z");
  expect(attachments.setThumbnail).not.toHaveBeenCalled();
});

it("stages the preview image a file brings along", async () => {
  const content = create();
  const target = { conversationId: "c1", senderId: "agent" };
  const file = (mimeType: string): Parameters<typeof content.stage>[1] => ({
    name: "m.glb",
    mimeType: "text/plain",
    source: chunks("a"),
    thumbnail: { mimeType, source: chunks("p") },
  });
  attachments.find.mockResolvedValue(row({ id: "found" }));
  expect((await content.stage(target, file("image/png"))).id).toBe("found");
  attachments.setThumbnail.mockResolvedValueOnce(false);
  await content.stage(target, file("image/webp"));
  expect(fileStore.remove).toHaveBeenCalledWith(["stored-file"]);
  attachments.find.mockResolvedValue(null);
  expect((await content.stage(target, file("image/jpeg"))).id).toBe("new-id");
  expect((await content.stage(target, file("image/gif"))).id).toBe("new-id");
  const failure = new Error("disk");
  attachments.setThumbnail.mockRejectedValueOnce(failure);
  await content.stage(target, file("image/png"));
  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationAttachments",
    failure,
  );
});

it("releases staged files that no message took", async () => {
  const content = create();
  attachments.removeUnbound.mockResolvedValueOnce(
    row({ thumbnail: { storageName: "thumb" } }),
  );
  await content.release("agent", ["a1", "a2"]);
  expect(fileStore.remove).toHaveBeenCalledTimes(1);
  expect(fileStore.remove).toHaveBeenCalledWith(["file-a1", "thumb", "pkg"]);
});

it("discards an own upload only", async () => {
  const content = create({ packages: false });
  await content.discard(person, 5);
  await content.discard(person, "bad id");
  expect(attachments.removeUnbound).not.toHaveBeenCalled();
  await content.discard(person, "a1");
  expect(fileStore.remove).not.toHaveBeenCalled();
  attachments.removeUnbound.mockResolvedValueOnce(row());
  await content.discard(person, "a1");
  expect(fileStore.remove).toHaveBeenCalledWith(["file-a1"]);
});

it("stores the preview image of an attachment", async () => {
  const content = create();
  const thumbnail = { attachmentId: "a1", mimeType: "image/png" };
  const current = row({ id: "current" });
  attachments.find.mockResolvedValueOnce(row());
  attachments.find.mockResolvedValueOnce(current);
  expect(
    (await content.uploadThumbnail(person, thumbnail, chunks("p"))).id,
  ).toBe("current");
  attachments.find.mockResolvedValueOnce(row());
  attachments.setThumbnail.mockResolvedValueOnce(false);
  attachments.find.mockResolvedValueOnce(null);
  expect(
    (await content.uploadThumbnail(person, thumbnail, chunks("p"))).id,
  ).toBe("a1");
  expect(fileStore.remove).toHaveBeenCalledWith(["stored-file"]);
});

it("refuses a preview image of the wrong type and keeps an existing one", async () => {
  const content = create();
  await expect(
    content.uploadThumbnail(
      person,
      { attachmentId: "a1", mimeType: "image/gif" },
      chunks(),
    ),
  ).rejects.toMatchObject({ code: "unsupported_format" });
  attachments.find.mockResolvedValue(
    row({
      thumbnail: { storageName: "t", mimeType: "image/png", sizeBytes: 1 },
    }),
  );
  const result = await content.uploadThumbnail(
    person,
    { attachmentId: "a1", mimeType: "image/png", facts: { pageCount: 1 } },
    chunks(),
  );
  expect(result.thumbnailUrl).toBeDefined();
  expect(attachments.setThumbnail).not.toHaveBeenCalled();
});

it("records the facts of media and documents once", async () => {
  const content = create();
  attachments.find.mockResolvedValue(row({ mimeType: "video/mp4" }));
  const facts = { width: 10, height: 10, durationSeconds: 3 };
  await content.recordMediaFacts(person, "a1", facts);
  expect(attachments.setMediaFacts).toHaveBeenCalledTimes(1);
  attachments.find.mockResolvedValue(
    row({ mimeType: "video/mp4", media: { durationMs: 1 } }),
  );
  await content.recordMediaFacts(person, "a1", facts);
  expect(attachments.setMediaFacts).toHaveBeenCalledTimes(1);
  attachments.find.mockResolvedValue(row({ mimeType: "application/pdf" }));
  await content.recordMediaFacts(person, "a1", { pageCount: 3 });
  expect(attachments.setDocumentFacts).toHaveBeenCalledTimes(1);
  attachments.find.mockResolvedValue(
    row({
      mimeType: "application/pdf",
      document: { pageCount: 1, title: null },
    }),
  );
  await content.recordMediaFacts(person, "a1", { pageCount: 3 });
  expect(attachments.setDocumentFacts).toHaveBeenCalledTimes(1);
  attachments.find.mockResolvedValueOnce(row({ mimeType: "video/mp4" }));
  attachments.find.mockResolvedValueOnce(null);
  expect((await content.recordMediaFacts(person, "a1", facts)).id).toBe("a1");
  attachments.find.mockResolvedValue(null);
  await expect(
    content.recordMediaFacts(person, "a1", {}),
  ).rejects.toMatchObject({
    code: "not_found",
  });
  attachments.find.mockResolvedValue(row());
  await expect(
    content.recordMediaFacts(person, "a1", {}),
  ).rejects.toMatchObject({
    code: "invalid",
  });
});

it("opens the original with a clamped range, or the preview image", async () => {
  const content = create();
  const open = async (
    range?: { start: number; end: number } | null,
  ): Promise<unknown> =>
    (
      await content.open(person, {
        attachmentId: "a1",
        variant: "original",
        range,
      })
    ).range;
  expect(await open()).toBeNull();
  expect(await open({ start: 10, end: 500 })).toEqual({ start: 10, end: 99 });
  expect(await open({ start: 100, end: 200 })).toBeNull();
  expect(await open({ start: 5, end: 2 })).toBeNull();
  attachments.find.mockResolvedValue(row({ sizeBytes: 0 }));
  expect(await open({ start: 0, end: 1 })).toBeNull();
  await expect(
    content.open(person, { attachmentId: "a1", variant: "thumbnail" }),
  ).rejects.toMatchObject({ code: "not_found" });
  attachments.find.mockResolvedValue(
    row({
      thumbnail: { storageName: "t", mimeType: "image/webp", sizeBytes: 2 },
    }),
  );
  expect(
    await content.open(person, { attachmentId: "a1", variant: "thumbnail" }),
  ).toMatchObject({ mimeType: "image/webp", sizeBytes: 2, range: null });
});

it("hides attachments the person may not see", async () => {
  const content = create();
  const target = { attachmentId: "a1", variant: "original" as const };
  await expect(
    content.open(person, { ...target, attachmentId: 5 }),
  ).rejects.toBeInstanceOf(ConversationError);
  attachments.find.mockResolvedValue(null);
  await expect(content.open(person, target)).rejects.toBeInstanceOf(
    ConversationError,
  );
  attachments.find.mockResolvedValue(
    row({ messageId: null, uploaderId: "other" }),
  );
  await expect(content.open(person, target)).rejects.toBeInstanceOf(
    ConversationError,
  );
  attachments.find.mockResolvedValue(row({ messageId: null }));
  await expect(content.open(person, target)).resolves.toBeDefined();
  attachments.find.mockResolvedValue(
    row({ expiresAt: "2026-01-01T00:00:00.000Z" }),
  );
  await expect(content.open(person, target)).rejects.toBeInstanceOf(
    ConversationError,
  );
  attachments.find.mockResolvedValue(row());
  findForMember.mockResolvedValue(null);
  await expect(content.open(person, target)).rejects.toBeInstanceOf(
    ConversationError,
  );
});

it("binds attachments to a message", async () => {
  const content = create();
  const message = { id: "m1", conversationId: "c1", senderId: "u1" };
  attachments.bind.mockResolvedValueOnce(true);
  await content.bind(message, ["a1"]);
  attachments.bind.mockResolvedValueOnce(false);
  await expect(content.bind(message, ["a1"])).rejects.toMatchObject({
    code: "invalid",
  });
});

it("lists and collects the attachments of messages and conversations", async () => {
  const content = create();
  attachments.forMessages.mockResolvedValue(
    new Map([
      [
        "m1",
        [
          row(),
          row({
            id: "a2",
            storageName: "f2",
            thumbnail: { storageName: "t2" },
          }),
        ],
      ],
    ]),
  );
  expect((await content.forMessages(["m1"])).get("m1")).toHaveLength(2);
  await (
    await content.collect("m1")
  )();
  expect(fileStore.remove).toHaveBeenLastCalledWith([
    "file-a1",
    "f2",
    "t2",
    "pkg",
  ]);
  await (
    await content.collect("none")
  )();
  attachments.forConversation.mockResolvedValue([row()]);
  await (
    await content.collectConversation("c1")
  )();
  expect(fileStore.remove).toHaveBeenLastCalledWith(["file-a1", "pkg"]);
});

it("sweeps stale uploads and unknown files", async () => {
  attachments.removeUnboundBefore.mockResolvedValue([row()]);
  attachments.storageNames.mockResolvedValueOnce(new Set(["x"]));
  fileStore.sweep.mockResolvedValue(4);
  expect(await create().sweep()).toBe(4);
  expect(attachments.removeUnboundBefore).toHaveBeenCalledWith(
    "2026-02-28T00:00:00.000Z",
  );
  expect(fileStore.sweep).toHaveBeenCalledWith(
    new Set(["x", "known-pkg"]),
    3_600_000,
  );
  fileStore.sweep.mockResolvedValue(0);
  attachments.storageNames.mockResolvedValueOnce(new Set(["x"]));
  await create({ packages: false }).sweep();
  expect(fileStore.sweep).toHaveBeenLastCalledWith(new Set(["x"]), 3_600_000);
});

it("expires the files whose time ends before the next run", async () => {
  attachments.expireDue.mockResolvedValue(["a"]);
  expect(await create().expire()).toBe(2);
  expect(attachments.expireDue).toHaveBeenCalledWith(
    "2026-03-01T00:05:00.000Z",
    "2026-03-01T00:00:00.000Z",
  );
  expect(fileStore.remove).toHaveBeenCalledWith(["a", "pkg-expired"]);
  attachments.expireDue.mockResolvedValue([]);
  fileStore.remove.mockClear();
  expect(await create({ packages: false }).expire()).toBe(0);
  expect(fileStore.remove).not.toHaveBeenCalled();
});

it("lists the images and videos of a conversation", async () => {
  const content = create();
  const entry = (attachment: Record<string, unknown>): unknown => ({
    attachment,
    messageId: "m1",
    senderId: "s1",
    sentAt: "2026-02-01T00:00:00.000Z",
  });
  attachments.imagesOfConversation.mockResolvedValue([
    entry(row()),
    entry(row({ expiresAt: "2026-01-01T00:00:00.000Z" })),
    entry(row({ expiredAt: "2026-02-05T00:00:00.000Z" })),
  ]);
  const images = await content.images(person, "c1");
  expect(images.map((image) => image.attachment.expiredAt)).toEqual([
    undefined,
    NOW.toISOString(),
    "2026-02-05T00:00:00.000Z",
  ]);
  expect(images[0]?.senderName).toBe("Name-s1");
  attachments.mediaOfConversation.mockResolvedValue([entry(row())]);
  const videos = await create({ directory: false }).videos(person, "c1");
  expect(videos[0]?.senderName).toBe("");
  expect(attachments.mediaOfConversation).toHaveBeenCalledWith("c1", "video");
  await expect(content.images(person, 5)).rejects.toBeInstanceOf(
    ConversationError,
  );
});

it("archives the files of a message that are still there", async () => {
  const content = create();
  await expect(content.archive(person, "m1")).rejects.toMatchObject({
    code: "not_found",
  });
  attachments.forMessages.mockResolvedValue(
    new Map([
      ["m1", [row(), row({ id: "a2", expiredAt: "2026-02-01T00:00:00.000Z" })]],
    ]),
  );
  const { entries } = await content.archive(person, "m1");
  expect(entries).toHaveLength(1);
  entries[0]?.open();
  expect(fileStore.open).toHaveBeenCalledWith("file-a1");
  attachments.forMessages.mockResolvedValue(
    new Map([["m1", [row({ expiredAt: "2026-02-01T00:00:00.000Z" })]]]),
  );
  await expect(content.archive(person, "m1")).rejects.toMatchObject({
    code: "not_found",
  });
});
