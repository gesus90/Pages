import { Readable } from "node:stream";

import { expect, it, vi } from "vitest";

import { FileTooLargeError } from "@/backend/storage/WikiFileStore";
import { CHAT_ATTACHMENT_LIMIT_BYTES, CHAT_LIMITS } from "@/definition/Chat";

import {
  ChatAttachmentService,
  isChatTextAttachment,
} from "./ChatAttachmentService";

import type { ChatAttachmentDependencies } from "./ChatAttachmentService";
import type { StoredChatAttachment } from "@/backend/database/repositories/chat/ChatAttachmentRepository";
import type { UploadedFile } from "@/backend/service/wiki/WikiAttachmentService";
import type { User } from "@/definition/User";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./ChatAttachmentPreviews", () => ({
  readChatAttachmentPreview: vi.fn(async () => ({
    kind: "unavailable",
    reason: "unsupported",
  })),
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const actor = doubleOf<User>({ id: "u1", isActive: true });
const SESSION = "aa-bb-cc-dd-ee";

function storedOf(
  overrides: Partial<StoredChatAttachment> = {},
): StoredChatAttachment {
  return doubleOf<StoredChatAttachment>({
    id: "a1",
    fileName: "n.txt",
    contentType: "text/plain",
    size: 3,
    storageName: "disk",
    messageId: null,
    origin: "user",
    ...overrides,
  });
}

function fileOf(overrides: Partial<UploadedFile> = {}): UploadedFile {
  return doubleOf<UploadedFile>({
    fileName: "n.txt",
    contentLength: 5,
    body: Readable.from([Buffer.from("hello")]),
    ...overrides,
  });
}

function setup(
  options: {
    list?: StoredChatAttachment[];
    session?: unknown;
    insertResult?: unknown;
    write?: (body: AsyncIterable<Uint8Array>) => Promise<unknown>;
    chunks?: Buffer[];
  } = {},
): {
  service: ChatAttachmentService;
  attachments: {
    list: ReturnType<typeof vi.fn>;
    find: ReturnType<typeof vi.fn>;
    removeUnsent: ReturnType<typeof vi.fn>;
    link: ReturnType<typeof vi.fn>;
    insertUpload: ReturnType<typeof vi.fn>;
  };
  remove: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  write: ReturnType<typeof vi.fn>;
} {
  const destroy = vi.fn();
  const remove = vi.fn(async () => undefined);
  const open = vi.fn(() => {
    const stream = Readable.from(options.chunks ?? [Buffer.from("héllo")]);
    const original = stream.destroy.bind(stream);
    vi.spyOn(stream, "destroy").mockImplementation((error) => {
      destroy(error);
      return original(error);
    });
    return stream;
  });
  const attachments = {
    list: vi.fn(async () => options.list ?? []),
    find: vi.fn(async () => storedOf()),
    removeUnsent: vi.fn(async () => "disk"),
    link: vi.fn(async () => undefined),
    insertUpload: vi.fn(
      async () =>
        options.insertResult ?? { kind: "stored", attachment: storedOf() },
    ),
  };
  const write = vi.fn(
    options.write ??
      (async (
        body: AsyncIterable<Uint8Array>,
        limits?: { limitFor: (head: Buffer) => number },
      ) => {
        limits?.limitFor(Buffer.alloc(0));
        let size = 0;
        for await (const chunk of body) size += chunk.length;
        return { storageName: "disk", size };
      }),
  );
  const dependencies = doubleOf<ChatAttachmentDependencies>({
    sessions: {
      find: vi.fn(async () =>
        options.session === undefined ? { id: SESSION } : options.session,
      ),
    },
    attachments,
    files: { write, open, remove },
    isSafeSvg: () => true,
  });
  return {
    service: new ChatAttachmentService(dependencies),
    attachments,
    remove,
    destroy,
    write,
  };
}

it("re-exports the text check", () => {
  expect(isChatTextAttachment("text/plain")).toBe(true);
});

it("uploads a file", async () => {
  const { service } = setup();
  expect(await service.upload(actor, SESSION, fileOf())).toMatchObject({
    id: "a1",
  });
});

it("refuses uploads for bad sessions, names and counts", async () => {
  await expect(
    setup({ session: null }).service.upload(actor, SESSION, fileOf()),
  ).rejects.toThrow("sessionMissing");
  await expect(
    setup().service.upload(
      actor,
      SESSION,
      fileOf({ fileName: `${"a".repeat(300)}.txt` }),
    ),
  ).rejects.toThrow("fileNameTooLong");
  const full = Array.from(
    { length: CHAT_LIMITS.attachmentsPerMessage },
    (_, i) => storedOf({ id: `x${i}` }),
  );
  await expect(
    setup({ list: full }).service.upload(actor, SESSION, fileOf()),
  ).rejects.toThrow("tooManyAttachments");
  await expect(
    setup().service.upload(
      actor,
      SESSION,
      fileOf({ contentLength: CHAT_ATTACHMENT_LIMIT_BYTES + 1 }),
    ),
  ).rejects.toThrow("fileTooLarge");
});

it("ignores sent and assistant attachments when counting", async () => {
  const list = Array.from(
    { length: CHAT_LIMITS.attachmentsPerMessage },
    (_, i) => storedOf({ id: `x${i}`, origin: "assistant" }),
  );
  const { service } = setup({ list });
  await expect(service.upload(actor, SESSION, fileOf())).resolves.toBeTruthy();
});

it("counts parallel uploads", async () => {
  const list = Array.from(
    { length: CHAT_LIMITS.attachmentsPerMessage - 1 },
    (_, i) => storedOf({ id: `x${i}` }),
  );
  const { service } = setup({ list });
  const results = await Promise.allSettled([
    service.upload(actor, SESSION, fileOf()),
    service.upload(actor, SESSION, fileOf()),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual([
    "fulfilled",
    "rejected",
  ]);
});

it("maps storage failures", async () => {
  await expect(
    setup({
      write: async () => {
        throw new FileTooLargeError();
      },
    }).service.upload(actor, SESSION, fileOf({ contentLength: null })),
  ).rejects.toThrow("fileTooLarge");
  const failure = new Error("disk");
  await expect(
    setup({
      write: async () => {
        throw failure;
      },
    }).service.upload(actor, SESSION, fileOf()),
  ).rejects.toBe(failure);
});

it("removes the stored file when recording fails", async () => {
  const empty = setup({
    write: async () => ({ storageName: "disk", size: 0 }),
  });
  await expect(empty.service.upload(actor, SESSION, fileOf())).rejects.toThrow(
    "fileEmpty",
  );
  expect(empty.remove).toHaveBeenCalledWith(["disk"]);
  await expect(
    setup({ insertResult: { kind: "full" } }).service.upload(
      actor,
      SESSION,
      fileOf(),
    ),
  ).rejects.toThrow("tooManyAttachments");
  await expect(
    setup({ insertResult: { kind: "sessionMissing" } }).service.upload(
      actor,
      SESSION,
      fileOf(),
    ),
  ).rejects.toThrow("sessionMissing");
});

it("opens attachments and images", async () => {
  const { service, attachments } = setup();
  expect((await service.open(actor, "a1")).attachment.id).toBe("a1");
  await expect(service.openImage(actor, "a1")).rejects.toThrow(
    "attachmentMissing",
  );
  attachments.find.mockResolvedValueOnce(
    storedOf({ contentType: "image/png" }),
  );
  expect((await service.openImage(actor, "a1")).attachment.id).toBe("a1");
  attachments.find.mockResolvedValueOnce(null);
  await expect(service.open(actor, "a1")).rejects.toThrow("attachmentMissing");
  await expect(service.open(actor, "bad id")).rejects.toThrow("invalidInput");
  await expect(service.open(actor, 5)).rejects.toThrow("invalidInput");
});

it("previews an attachment", async () => {
  expect(await setup().service.preview(actor, "a1")).toEqual({
    kind: "unavailable",
    reason: "unsupported",
  });
});

it("discards unsent attachments", async () => {
  const { service, attachments, remove } = setup();
  await service.discard(actor, "a1");
  expect(remove).toHaveBeenCalledWith(["disk"]);
  attachments.removeUnsent.mockResolvedValueOnce(null);
  await expect(service.discard(actor, "a1")).rejects.toThrow(
    "attachmentMissing",
  );
});

it("returns the pending attachments a message names", async () => {
  const { service } = setup({
    list: [
      storedOf({ id: "a1" }),
      storedOf({ id: "a2", messageId: "m" }),
      storedOf({ id: "a3", origin: "assistant" }),
    ],
  });
  expect(await service.pending(SESSION, ["a1"])).toHaveLength(1);
  await expect(service.pending(SESSION, ["a2"])).rejects.toThrow(
    "attachmentMissing",
  );
  await expect(service.pending(SESSION, "a1")).rejects.toThrow("invalidInput");
  await expect(
    service.pending(
      SESSION,
      Array.from({ length: CHAT_LIMITS.attachmentsPerMessage + 1 }, () => "a1"),
    ),
  ).rejects.toThrow("tooManyAttachments");
});

it("links attachments to a message", async () => {
  const { service, attachments } = setup();
  await service.link(SESSION, "m1", [storedOf()]);
  expect(attachments.link).toHaveBeenCalledWith(SESSION, "m1", ["a1"]);
});

it("reads text and stops early", async () => {
  const { service, destroy } = setup({
    chunks: [Buffer.from("héllo"), Buffer.from("world")],
  });
  expect(await service.readText(storedOf(), 1)).toBe("h");
  expect(destroy).toHaveBeenCalled();
  expect(await setup().service.readText(storedOf(), 100)).toBe("héllo");
});

it("reads bytes within a limit", async () => {
  const { service } = setup({
    chunks: [Buffer.from("abc"), Buffer.from("de")],
  });
  expect(await service.readBytes(storedOf({ size: 99 }), 10)).toBeNull();
  expect(await service.readBytes(storedOf({ size: 5 }), 4)).toBeNull();
  expect((await service.readBytes(storedOf({ size: 5 }), 10))?.toString()).toBe(
    "abcde",
  );
  expect(
    await setup({
      chunks: [Buffer.from("abc"), Buffer.from("de")],
    }).service.readBytes(storedOf({ size: 1 }), 4),
  ).toBeNull();
});

it("keeps the reservation while another upload streams", async () => {
  const list = Array.from(
    { length: CHAT_LIMITS.attachmentsPerMessage - 2 },
    (_, i) => storedOf({ id: `x${i}` }),
  );
  const { service } = setup({ list });
  const results = await Promise.all([
    service.upload(actor, SESSION, fileOf()),
    service.upload(actor, SESSION, fileOf()),
  ]);
  expect(results).toHaveLength(2);
});

it("releases the reservation of an upload whose count was already cleared", async () => {
  const holder: { service: ChatAttachmentService | null } = { service: null };
  const { service } = setup({
    write: async (body) => {
      const reserved: unknown = Reflect.get(holder.service ?? {}, "reserved");
      if (reserved instanceof Map) reserved.clear();
      let size = 0;
      for await (const chunk of body) size += chunk.length;
      return { storageName: "disk", size };
    },
  });
  holder.service = service;
  await service.upload(actor, SESSION, fileOf());
  const reserved: unknown = Reflect.get(service, "reserved");
  expect(reserved instanceof Map ? reserved.size : -1).toBe(0);
});
