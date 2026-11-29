import { expect, it, vi } from "vitest";

import {
  ConversationMediaOverviewService,
  readMediaArchiveIds,
} from "./ConversationMediaOverviewService";

import type { ConversationMediaOverviewDependencies } from "./ConversationMediaOverviewService";
import type { StoredLibraryAttachment } from "@/backend/database/repositories/conversation/ConversationAttachmentLibraryRepository";
import type { StoredConversationAttachment } from "@/backend/database/repositories/conversation/ConversationAttachmentRepository";
import type { User } from "@/definition/User";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const NOW = new Date("2026-05-10T12:00:00.000Z");
const person = doubleOf<User>({ id: "u1" });

function stored(
  id: string,
  overrides: Partial<StoredConversationAttachment> = {},
): StoredLibraryAttachment {
  return {
    attachment: {
      id,
      conversationId: "c1",
      messageId: "m1",
      uploaderId: "u1",
      name: `${id}.png`,
      mimeType: "image/png",
      sizeBytes: 5,
      storageName: `s-${id}`,
      position: 0,
      thumbnail: null,
      createdAt: "2026-05-01T00:00:00.000Z",
      ...overrides,
    },
    messageId: "m1",
    senderId: "u1",
    sequence: 1,
    sentAt: "2026-05-01T00:00:00.000Z",
    hasText: false,
  };
}

function build(
  library: readonly StoredLibraryAttachment[],
  options: { readonly isMember?: boolean; readonly useClock?: boolean } = {},
): {
  service: ConversationMediaOverviewService;
  open: ReturnType<typeof vi.fn>;
  find: ReturnType<typeof vi.fn>;
  linkedMessages: ReturnType<typeof vi.fn>;
} {
  const open = vi.fn(() => "stream");
  const find = vi.fn(async () => new Map());
  const linkedMessages = vi.fn(async () => []);
  const dependencies = doubleOf<ConversationMediaOverviewDependencies>({
    library: { attachments: vi.fn(async () => library) },
    messages: { linkedMessages },
    previews: { find },
    conversations: {
      findForMember: vi.fn(async () =>
        options.isMember === false ? null : { id: "c1" },
      ),
    },
    files: { open },
    directory: {
      read: async () => ({
        participant: (id: string) => ({
          id,
          kind: id === "a1" ? "agent" : "person",
          name: id === "a1" ? "Agent" : `Name ${id}`,
        }),
      }),
    },
    ...(options.useClock ? {} : { now: () => NOW }),
  });
  return {
    service: new ConversationMediaOverviewService(dependencies),
    open,
    find,
    linkedMessages,
  };
}

it("reads the chosen archive ids", () => {
  expect(readMediaArchiveIds(" a , b,a,bad id!")).toEqual(["a", "b"]);
  expect(() => readMediaArchiveIds(5)).toThrow("invalid");
  expect(() => readMediaArchiveIds("bad id!")).toThrow("invalid");
  const many = Array.from({ length: 201 }, (_, i) => `i${i}`).join(",");
  expect(() => readMediaArchiveIds(many)).toThrow("invalid");
});

it("lists files, links and senders for a member", async () => {
  const { service, find, linkedMessages } = build([
    stored("a", { expiresAt: "2026-05-10T00:00:00.000Z" }),
    stored("b", {
      expiredAt: "2026-05-02T00:00:00.000Z",
      name: "b.txt",
      mimeType: "text/plain",
    }),
    stored("c", { expiresAt: "2030-01-01T00:00:00.000Z" }),
  ]);
  linkedMessages.mockResolvedValue([
    {
      messageId: "m2",
      senderId: "a1",
      sentAt: "t2",
      text: "[Label](https://a.example/x) and https://b.example/",
    },
    { messageId: "m3", senderId: "u2", sentAt: "t3", text: "no link" },
  ]);
  find.mockResolvedValue(
    new Map([
      [
        "https://a.example/x",
        {
          url: "",
          title: "Stored",
          description: "",
          image: { storageName: "i", mimeType: "image/png" },
          fetchedAt: "",
        },
      ],
      [
        "https://b.example/",
        { url: "", title: "", description: "", image: null, fetchedAt: "" },
      ],
    ]),
  );
  const overview = await service.overview(person, "c1");
  expect(overview.files[0]).toMatchObject({
    tab: "images",
    attachment: { expiredAt: NOW.toISOString() },
  });
  expect(overview.files[1]?.attachment.expiredAt).toBe(
    "2026-05-02T00:00:00.000Z",
  );
  expect(overview.files[2]?.attachment.expiredAt).toBeUndefined();
  expect(overview.links).toMatchObject([
    {
      url: "https://a.example/x",
      domain: "a.example",
      title: "Stored",
      imageUrl: "/chat/link-image?url=https%3A%2F%2Fa.example%2Fx",
    },
    { url: "https://b.example/", title: "", imageUrl: null },
  ]);
  expect(overview.senders).toEqual([
    { id: "a1", name: "Agent", kind: "agent" },
    { id: "u1", name: "Name u1", kind: "person" },
  ]);
});

it("uses the label for a link without stored preview and skips lookup without links", async () => {
  const { service, find, linkedMessages } = build([]);
  expect((await service.overview(person, "c1")).links).toEqual([]);
  expect(find).not.toHaveBeenCalled();
  linkedMessages.mockResolvedValue([
    {
      messageId: "m2",
      senderId: "u1",
      sentAt: "t",
      text: "[Label](https://a.example/x)",
    },
  ]);
  expect((await service.overview(person, "c1")).links[0]?.title).toBe("Label");
});

it("refuses bad ids and non-members", async () => {
  const { service } = build([], { isMember: false });
  await expect(service.overview(person, 5)).rejects.toMatchObject({
    code: "not_found",
  });
  await expect(service.overview(person, "bad id!")).rejects.toMatchObject({
    code: "not_found",
  });
  await expect(service.overview(person, "c1")).rejects.toMatchObject({
    code: "not_found",
  });
});

it("builds an archive of the chosen files that are still there", async () => {
  const { service, open } = build([
    stored("a"),
    stored("b", { expiredAt: "2026-05-02T00:00:00.000Z" }),
    stored("c"),
  ]);
  const { entries } = await service.archive(person, {
    conversationId: "c1",
    ids: "a,b",
  });
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ name: "a.png", sizeBytes: 5 });
  entries[0]?.open();
  expect(open).toHaveBeenCalledWith("s-a");
  await expect(
    service.archive(person, { conversationId: "c1", ids: "b" }),
  ).rejects.toMatchObject({ code: "not_found" });
  await expect(
    service.archive(person, { conversationId: "c1", ids: "" }),
  ).rejects.toMatchObject({ code: "invalid" });
});

it("uses the real clock without an injected one", async () => {
  const { service } = build([stored("a")], { useClock: true });
  const { entries } = await service.archive(person, {
    conversationId: "c1",
    ids: "a",
  });
  expect(entries).toHaveLength(1);
});
