import { beforeEach, expect, it, vi } from "vitest";

import { ChatError } from "@/backend/error/ChatErrors";
import { logCaughtError } from "@/backend/logging/Logger";
import { ChatAnswerFileError } from "@/backend/service/chat/ChatAnswerFileService";
import { classifyChatFile } from "@/backend/service/chat/ChatFileTypes";
import { CHAT_ATTACHMENT_LIMIT_BYTES } from "@/definition/Chat";
import { CONVERSATION_MODEL_MIME_TYPE } from "@/definition/ConversationInteractiveContent";

import { ConversationAnswerFiles } from "./ConversationAnswerFiles";
import { inspectModelBytes } from "./ConversationModelFiles";

import type { ConversationAnswerFileDependencies } from "./ConversationAnswerFiles";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/service/chat/ChatFileTypes", () => ({
  classifyChatFile: vi.fn(),
}));
vi.mock("./ConversationModelFiles", () => ({ inspectModelBytes: vi.fn() }));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const target = { agentId: "agent", conversationId: "c1" };
const run = { userId: "u1", runId: "r1", sessionId: "s1" };
const extensions = new Set(["txt", "glb"]);

function input(
  fileName: string,
  bytes: Buffer = Buffer.from("hello"),
): {
  fileName: string;
  bytes: Buffer;
  extensions: ReadonlySet<string>;
} {
  return { fileName, bytes, extensions };
}

function create(beyond: string[] = []): {
  files: ConversationAnswerFiles;
  attachments: {
    stage: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
  };
  pending: { add: ReturnType<typeof vi.fn>; count: ReturnType<typeof vi.fn> };
} {
  let counter = 0;
  const attachments = {
    stage: vi.fn(
      async (...[, file]: [unknown, { source: AsyncIterable<Uint8Array> }]) => {
        for await (const chunk of file.source) void chunk;
        counter += 1;
        return { id: `id${String(counter)}`, sizeBytes: 5 };
      },
    ),
    release: vi.fn(() => Promise.resolve()),
  };
  const pending = {
    add: vi.fn(() => beyond),
    count: vi.fn(() => 0),
  };
  const dependencies = doubleOf<ConversationAnswerFileDependencies>({
    attachments,
    pending,
    isSafeSvg: () => true,
  });
  return {
    files: new ConversationAnswerFiles(dependencies, target),
    attachments,
    pending,
  };
}

beforeEach(() => {
  vi.mocked(classifyChatFile).mockReset();
  vi.mocked(classifyChatFile).mockReturnValue(
    doubleOf({ contentType: "text/plain" }),
  );
  vi.mocked(inspectModelBytes).mockReset();
  vi.mocked(logCaughtError).mockReset();
});

it("stores a file as an attachment of the conversation", async () => {
  const { files, attachments } = create();
  const attachment = await files.stage(run, input("a.txt"));
  expect(attachment).toEqual({
    id: "id1",
    fileName: "a.txt",
    contentType: "text/plain",
    size: 5,
    origin: "assistant",
  });
  expect(attachments.stage).toHaveBeenCalledWith(
    { conversationId: "c1", senderId: "agent" },
    expect.objectContaining({ name: "a.txt", mimeType: "text/plain" }),
  );
});

it("refuses a duplicate name, too large files and too many files", async () => {
  const { files, pending } = create();
  await files.stage(run, input("a.txt"));
  await expect(files.stage(run, input("a.txt"))).rejects.toMatchObject({
    code: "FILE_EXISTS",
  });
  await expect(
    files.stage(
      run,
      input("b.txt", Buffer.alloc(CHAT_ATTACHMENT_LIMIT_BYTES + 1)),
    ),
  ).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });
  pending.count.mockReturnValue(10);
  await expect(files.stage(run, input("c.txt"))).rejects.toBeInstanceOf(
    ChatAnswerFileError,
  );
});

it("refuses a type the classifier rejects and passes other failures on", async () => {
  const { files } = create();
  vi.mocked(classifyChatFile).mockImplementationOnce(() => {
    throw new ChatError("fileTypeNotAllowed");
  });
  await expect(files.stage(run, input("a.txt"))).rejects.toMatchObject({
    code: "FILE_TYPE_NOT_ALLOWED",
  });
  const failure = new Error("boom");
  vi.mocked(classifyChatFile).mockImplementationOnce(() => {
    throw failure;
  });
  await expect(files.stage(run, input("b.txt"))).rejects.toBe(failure);
});

it("checks models by their bytes", async () => {
  const { files } = create();
  vi.mocked(classifyChatFile).mockReturnValue(
    doubleOf({ contentType: CONVERSATION_MODEL_MIME_TYPE }),
  );
  vi.mocked(inspectModelBytes).mockReturnValueOnce(
    doubleOf({ isValid: false }),
  );
  await expect(files.stage(run, input("m.glb"))).rejects.toMatchObject({
    code: "FILE_TYPE_NOT_ALLOWED",
  });
  vi.mocked(inspectModelBytes).mockReturnValueOnce(doubleOf({ isValid: true }));
  expect((await files.stage(run, input("n.glb"))).contentType).toBe(
    CONVERSATION_MODEL_MIME_TYPE,
  );
});

it("claims nothing for a run without files", async () => {
  const { files, pending } = create();
  expect(await files.claim(run)).toEqual([]);
  expect(pending.add).not.toHaveBeenCalled();
});

it("hands files to the answer and releases those beyond the limit", async () => {
  const { files, attachments, pending } = create(["id2"]);
  await files.stage(run, input("a.txt"));
  await files.stage(run, input("b.txt"));
  const claimed = await files.claim(run);
  expect(claimed.map((file) => file.id)).toEqual(["id1"]);
  expect(pending.add).toHaveBeenCalledWith(target, ["id1", "id2"]);
  expect(attachments.release).toHaveBeenCalledWith("agent", ["id2"]);
});

it("releases nothing when no file is beyond the limit", async () => {
  const { files, attachments } = create();
  await files.stage(run, input("a.txt"));
  await files.claim(run);
  expect(attachments.release).not.toHaveBeenCalled();
});

it("discards the unclaimed files of a run", async () => {
  const { files, attachments } = create();
  await files.discard(run);
  expect(attachments.release).not.toHaveBeenCalled();
  await files.stage(run, input("a.txt"));
  await files.discard(run);
  expect(attachments.release).toHaveBeenCalledWith("agent", ["id1"]);
});

it("removes only the named staged files and logs a failed release", async () => {
  const { files, attachments } = create();
  await files.stage(run, input("a.txt"));
  await files.stage(run, input("b.txt"));
  await files.removeStaged(run, ["id1"]);
  expect(attachments.release).toHaveBeenCalledWith("agent", ["id1"]);
  const failure = new Error("boom");
  attachments.release.mockRejectedValueOnce(failure);
  await files.removeStaged(run, ["id2"]);
  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationAnswerFiles",
    failure,
  );
  expect(await files.claim(run)).toEqual([]);
  await files.removeStaged({ ...run, runId: "unknown" }, ["id9"]);
  expect(attachments.release).toHaveBeenCalledTimes(2);
});
