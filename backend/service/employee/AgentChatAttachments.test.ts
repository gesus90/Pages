import { expect, it, vi } from "vitest";

import { AgentChatAttachments } from "./AgentChatAttachments";

import type { Mock } from "vitest";
import type { StoredChatAttachment } from "@/backend/database/repositories/chat/ChatAttachmentRepository";
import type { User } from "@/definition/User";
import type { VirtualChatMessage } from "@/definition/VirtualChat";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const person = stub<User>({ id: "p1" });
const agent = stub<User>({ id: "a1", isAgent: true, isActive: true });

function stored(
  overrides: Partial<StoredChatAttachment> = {},
): StoredChatAttachment {
  return stub<StoredChatAttachment>({
    id: "f1",
    fileName: "a.png",
    contentType: "image/png",
    size: 5,
    messageId: null,
    origin: "user",
    ...overrides,
  });
}

interface Doubles {
  readonly service: AgentChatAttachments;
  readonly ensure: Mock;
  readonly find: Mock;
  readonly files: Record<"upload" | "discard" | "open", Mock>;
}

function setup(
  options: { user?: unknown; records?: StoredChatAttachment[] } = {},
): Doubles {
  const ensure = vi.fn(async () => ({ sessionId: "s1" }));
  const find = vi.fn(async (): Promise<{ sessionId: string } | null> => ({
    sessionId: "s1",
  }));
  const files = {
    upload: vi.fn(async () => ({ id: "up" })),
    discard: vi.fn(async () => undefined),
    open: vi.fn(async () => ({
      stream: (async function* () {
        yield new Uint8Array([1]);
        yield new Uint8Array([2]);
      })(),
    })),
  };
  const service = new AgentChatAttachments(
    stub({
      users: {
        findById: vi.fn(async () => ("user" in options ? options.user : agent)),
      },
      store: { conversations: () => ({ ensure, find }) },
      files,
      records: { list: vi.fn(async () => options.records ?? []) },
      createSessionId: () => "new-session",
    }),
  );
  return { service, ensure, find, files };
}

it("uploads a file into the direct chat session", async () => {
  const { service, ensure, files } = setup();

  const result = await service.upload(person, "a1", stub({ name: "f" }));

  expect(result).toEqual({ id: "up" });
  expect(ensure).toHaveBeenCalledWith(
    { agentId: "a1", personId: "p1", purpose: "chat" },
    "new-session",
  );
  expect(files.upload).toHaveBeenCalledWith(agent, "s1", { name: "f" });
});

it("rejects a malformed, unknown, human and inactive agent", async () => {
  await expect(
    setup().service.upload(person, 5, stub({})),
  ).rejects.toMatchObject({ code: "invalidInput" });
  await expect(
    setup().service.upload(person, "bad id!", stub({})),
  ).rejects.toMatchObject({ code: "invalidInput" });
  await expect(
    setup({ user: null }).service.upload(person, "a1", stub({})),
  ).rejects.toMatchObject({ code: "notFound" });
  await expect(
    setup({ user: { isAgent: false } }).service.upload(person, "a1", stub({})),
  ).rejects.toMatchObject({ code: "notFound" });
  await expect(
    setup({ user: { isAgent: true, isActive: false } }).service.upload(
      person,
      "a1",
      stub({}),
    ),
  ).rejects.toMatchObject({ code: "inactive" });
});

it("discards an unsent upload only", async () => {
  const { service, files } = setup({
    records: [stored(), stored({ id: "sent", messageId: "m1" })],
  });

  await service.discard(person, "a1", "f1");

  expect(files.discard).toHaveBeenCalledWith(agent, "f1");
  await expect(service.discard(person, "a1", "sent")).rejects.toMatchObject({
    code: "attachmentMissing",
  });
});

it("opens an own upload and refuses foreign or assistant files", async () => {
  const { service, files, find } = setup({
    records: [stored(), stored({ id: "ai", origin: "assistant" })],
  });

  await service.open(person, "a1", "f1");
  expect(files.open).toHaveBeenCalledWith(agent, "f1");
  await expect(service.open(person, "a1", "ai")).rejects.toMatchObject({
    code: "attachmentMissing",
  });
  await expect(service.open(person, "a1", "none")).rejects.toMatchObject({
    code: "attachmentMissing",
  });
  await expect(service.open(person, "a1", 5)).rejects.toMatchObject({
    code: "attachmentMissing",
  });
  find.mockResolvedValueOnce(null);
  await expect(service.open(person, "a1", "f1")).rejects.toMatchObject({
    code: "attachmentMissing",
  });
});

it("archives the files of one sent message", async () => {
  const { service, files } = setup({
    records: [
      stored({ messageId: "m1" }),
      stored({ id: "f2", messageId: "m1", origin: "assistant" }),
      stored({ id: "f3", messageId: "m2" }),
    ],
  });

  const { entries } = await service.archive(person, "a1", "m1");

  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ name: "a.png", sizeBytes: 5 });
  const chunks: Uint8Array[] = [];
  for await (const chunk of entries[0]?.open() ?? []) chunks.push(chunk);
  expect(chunks).toEqual([new Uint8Array([1]), new Uint8Array([2])]);
  expect(files.open).toHaveBeenCalledWith(agent, "f1");
});

it("refuses an archive without files, chat or message ID", async () => {
  const { service, find } = setup({ records: [stored()] });

  await expect(service.archive(person, "a1", "m9")).rejects.toMatchObject({
    code: "attachmentMissing",
  });
  await expect(service.archive(person, "a1", 5)).rejects.toMatchObject({
    code: "attachmentMissing",
  });
  find.mockResolvedValueOnce(null);
  await expect(service.archive(person, "a1", "m1")).rejects.toMatchObject({
    code: "attachmentMissing",
  });
});

it("adds sent files and the archive address to their messages", async () => {
  const { service } = setup({
    records: [
      stored({ messageId: "m1" }),
      stored({
        id: "f2",
        messageId: "m1",
        fileName: "b.txt",
        contentType: "text/plain",
      }),
      stored({ id: "f3", messageId: null }),
      stored({ id: "f4", messageId: "m3", origin: "assistant" }),
    ],
  });
  const messages = [
    { id: "m1" },
    { id: "m2" },
    { id: "m3" },
  ] as VirtualChatMessage[];

  const result = await service.withFiles("a1", "s1", messages);

  expect(result[1]).toBe(messages[1]);
  expect(result[2]).toBe(messages[2]);
  expect(result[0]).toEqual({
    id: "m1",
    archiveUrl: "/chat/agent-files/a1/messages/m1/files.zip",
    attachments: [
      {
        id: "f1",
        name: "a.png",
        mimeType: "image/png",
        sizeBytes: 5,
        kind: "image",
        url: "/chat/agent-files/a1/f1",
        thumbnailUrl: "/chat/agent-files/a1/f1",
      },
      {
        id: "f2",
        name: "b.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        kind: "file",
        url: "/chat/agent-files/a1/f2",
      },
    ],
  });
});
