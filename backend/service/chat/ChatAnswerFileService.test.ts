import { expect, it, vi } from "vitest";

import { FileTooLargeError } from "@/backend/storage/WikiFileStore";
import { CHAT_ATTACHMENT_LIMIT_BYTES, CHAT_LIMITS } from "@/definition/Chat";

import {
  ChatAnswerFileError,
  ChatAnswerFileService,
  checkedAnswerFileName,
} from "./ChatAnswerFileService";

import type {
  ChatAnswerFileDependencies,
  ChatAnswerFileInput,
} from "./ChatAnswerFileService";
import type { StoredChatAttachment } from "@/backend/database/repositories/chat/ChatAttachmentRepository";
import type { Mock } from "vitest";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const run = { userId: "u1", sessionId: "s1", runId: "r1" };
const extensions: ReadonlySet<string> = new Set(["txt", "svg"]);

function inputOf(
  overrides: Partial<ChatAnswerFileInput> = {},
): ChatAnswerFileInput {
  return {
    fileName: "note.txt",
    bytes: Buffer.from("hello"),
    extensions,
    ...overrides,
  };
}

function storedOf(
  overrides: Partial<StoredChatAttachment> = {},
): StoredChatAttachment {
  return doubleOf<StoredChatAttachment>({
    id: "a1",
    sessionId: "s1",
    runId: "r1",
    fileName: "other.txt",
    contentType: "text/plain",
    size: 1,
    origin: "assistant",
    ...overrides,
  });
}

function setup(
  options: {
    staged?: StoredChatAttachment[];
    inserted?: StoredChatAttachment | null;
    write?: (
      body: AsyncIterable<Uint8Array>,
    ) => Promise<{ storageName: string; size: number }>;
    withRemove?: boolean;
  } = {},
): {
  service: ChatAnswerFileService;
  insertAnswerFile: ReturnType<typeof vi.fn>;
  claimAnswerFiles: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  removeUnclaimedAnswerFile: Mock<
    (
      session: string,
      run: string | null,
      id: string,
      removeStorage: (name: string) => Promise<void>,
    ) => Promise<void>
  >;
} {
  const removeUnclaimedAnswerFile = vi.fn(
    async (
      session: string,
      runId: string | null,
      id: string,
      removeStorage: (name: string) => Promise<void>,
    ) => {
      void session;
      void runId;
      void id;
      return removeStorage("stored-name");
    },
  );
  const insertAnswerFile = vi.fn(async () =>
    options.inserted === undefined ? storedOf({ id: "new" }) : options.inserted,
  );
  const claimAnswerFiles = vi.fn(async () => [storedOf({ id: "c1" })]);
  const remove = vi.fn(async () => undefined);
  const write = vi.fn(
    options.write ??
      (async (
        body: AsyncIterable<Uint8Array>,
        limits?: { limitFor: (head: Buffer) => number },
      ) => {
        limits?.limitFor(Buffer.alloc(0));
        for await (const chunk of body) void chunk;
        return { storageName: "stored-name", size: 5 };
      }),
  );
  const dependencies = doubleOf<ChatAnswerFileDependencies>({
    attachments: {
      insertAnswerFile,
      answerFiles: vi.fn(async () => options.staged ?? []),
      claimAnswerFiles,
      removeUnclaimedAnswerFiles: vi.fn(),
      ...(options.withRemove === false ? {} : { removeUnclaimedAnswerFile }),
    },
    files: { write, remove },
    isSafeSvg: () => true,
  });
  return {
    service: new ChatAnswerFileService(dependencies),
    insertAnswerFile,
    claimAnswerFiles,
    remove,
    removeUnclaimedAnswerFile,
  };
}

it("accepts a plain name and rejects bad input", () => {
  expect(checkedAnswerFileName(inputOf())).toBe("note.txt");
  expect(() =>
    checkedAnswerFileName(inputOf({ bytes: Buffer.from("token pabs_abc123") })),
  ).toThrow("FILE_CREDENTIALS");
  expect(() => checkedAnswerFileName(inputOf({ fileName: "a/b.txt" }))).toThrow(
    "FILE_NAME_INVALID",
  );
  expect(() => checkedAnswerFileName(inputOf({ fileName: "a.exe" }))).toThrow(
    "FILE_NAME_INVALID",
  );
  expect(() => checkedAnswerFileName(inputOf({ fileName: "noext" }))).toThrow(
    "FILE_NAME_INVALID",
  );
  expect(() => checkedAnswerFileName(inputOf({ fileName: "" }))).toThrow(
    "FILE_NAME_INVALID",
  );
  expect(() =>
    checkedAnswerFileName(
      inputOf({
        fileName: `${"a".repeat(CHAT_LIMITS.fileNameCharacters)}.txt`,
      }),
    ),
  ).toThrow("FILE_NAME_INVALID");
  expect(() =>
    checkedAnswerFileName(inputOf({ bytes: Buffer.alloc(0) })),
  ).toThrow("FILE_EMPTY");
});

it("stages, claims and discards files", async () => {
  const { service, insertAnswerFile, claimAnswerFiles } = setup({
    staged: [storedOf()],
  });
  const staged = await service.stage(run, inputOf());
  expect(staged.id).toBe("new");
  expect(insertAnswerFile).toHaveBeenCalledOnce();
  expect(await service.claim(run, "m1")).toHaveLength(1);
  expect(claimAnswerFiles).toHaveBeenCalledWith("s1", "r1", "m1");
  await service.discard(run);
  expect(await service.claim(run, "m1")).toEqual([]);
});

it("refuses files over the limits", async () => {
  const many = Array.from({ length: CHAT_LIMITS.filesPerAnswer }, (_, i) =>
    storedOf({ id: `f${i}` }),
  );
  await expect(
    setup({ staged: many }).service.stage(run, inputOf()),
  ).rejects.toThrow("FILE_LIMIT");
  await expect(
    setup({ staged: [storedOf({ fileName: "note.txt" })] }).service.stage(
      run,
      inputOf(),
    ),
  ).rejects.toThrow("FILE_EXISTS");
  await expect(
    setup().service.stage(
      run,
      inputOf({ bytes: Buffer.alloc(CHAT_ATTACHMENT_LIMIT_BYTES + 1, 97) }),
    ),
  ).rejects.toThrow("FILE_TOO_LARGE");
});

it("maps write failures", async () => {
  await expect(
    setup({
      write: async () => {
        throw new FileTooLargeError();
      },
    }).service.stage(run, inputOf()),
  ).rejects.toThrow("FILE_TOO_LARGE");
  const failure = new Error("disk");
  await expect(
    setup({
      write: async () => {
        throw failure;
      },
    }).service.stage(run, inputOf()),
  ).rejects.toBe(failure);
});

it("removes the stored file when the type or the record is refused", async () => {
  const wrongType = setup();
  await expect(
    wrongType.service.stage(
      run,
      inputOf({ fileName: "pic.svg", bytes: Buffer.from([0, 1, 2]) }),
    ),
  ).rejects.toThrow("FILE_TYPE_NOT_ALLOWED");
  expect(wrongType.remove).toHaveBeenCalledWith(["stored-name"]);
  const missing = setup({ inserted: null });
  await expect(missing.service.stage(run, inputOf())).rejects.toBeInstanceOf(
    ChatAnswerFileError,
  );
  expect(missing.remove).toHaveBeenCalledWith(["stored-name"]);
});

it("rolls back only the named staged files", async () => {
  const { service, removeUnclaimedAnswerFile, remove } = setup({
    staged: [storedOf({ id: "a" }), storedOf({ id: "b", runId: undefined })],
  });
  await service.removeStaged(run, ["b"]);
  expect(removeUnclaimedAnswerFile).toHaveBeenCalledTimes(1);
  expect(removeUnclaimedAnswerFile.mock.calls[0]?.[1]).toBeNull();
  expect(remove).toHaveBeenCalledWith(["stored-name"]);
});

it("fails a rollback without a rollback method", async () => {
  const { service } = setup({ staged: [storedOf()], withRemove: false });
  await expect(service.discard(run)).rejects.toThrow("rollback unavailable");
});

it("serializes concurrent calls of a run and keeps queues of staged runs", async () => {
  const { service } = setup();
  await Promise.all([
    service.stage(run, inputOf({ fileName: "a.txt" })),
    service.stage(run, inputOf({ fileName: "b.txt" })),
  ]);
  expect(await service.claim(run, "m")).toHaveLength(1);
});

it("finishes a queue whose user count was already cleared", async () => {
  const holder: { service: ChatAnswerFileService | null } = { service: null };
  const { service } = setup({
    write: async (body) => {
      const users: unknown = Reflect.get(holder.service ?? {}, "queueUsers");
      if (users instanceof Map) users.clear();
      for await (const chunk of body) void chunk;
      return { storageName: "stored-name", size: 5 };
    },
  });
  holder.service = service;
  await service.stage(run, inputOf());
  const users: unknown = Reflect.get(service, "queueUsers");
  expect(users instanceof Map ? users.size : -1).toBe(0);
});
