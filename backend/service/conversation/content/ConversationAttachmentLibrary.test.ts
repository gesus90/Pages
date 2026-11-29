import { Readable } from "node:stream";

import { beforeEach, expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";
import { logCaughtError } from "@/backend/logging/Logger";
import { CHAT_DOCUMENT_BYTES } from "@/definition/ChatPreview";

import {
  ConversationAttachmentLibrary,
  VOICE_KEY_PREFIX,
} from "./ConversationAttachmentLibrary";

import type { ConversationAttachmentLibraryDependencies } from "./ConversationAttachmentLibrary";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const NOW = new Date("2026-03-01T00:00:00.000Z");

interface AttachmentOptions {
  readonly id: string;
  readonly name?: string;
  readonly mimeType?: string;
  readonly sentAt?: string;
  readonly senderId?: string;
  readonly hasText?: boolean;
  readonly attachment?: Record<string, unknown>;
}

function stored(options: AttachmentOptions): Record<string, unknown> {
  return {
    senderId: options.senderId ?? "s1",
    sentAt: options.sentAt ?? "2026-02-01T00:00:00.000Z",
    sequence: 7,
    hasText: options.hasText ?? false,
    attachment: {
      id: options.id,
      name: options.name ?? `${options.id}.txt`,
      mimeType: options.mimeType ?? "text/plain",
      sizeBytes: 100,
      storageName: `store-${options.id}`,
      thumbnail: null,
      media: null,
      expiresAt: null,
      expiredAt: null,
      sha256: null,
      ...options.attachment,
    },
  };
}

function voice(
  messageId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    messageId,
    senderId: "s2",
    sentAt: "2026-02-02T00:00:00.000Z",
    sequence: 3,
    mimeType: "audio/webm",
    sizeBytes: 2048,
    durationMs: 2600,
    text: "Hallo Welt",
    transcriptionState: "done",
    ...overrides,
  };
}

const library = {
  attachments: vi.fn(),
  attachment: vi.fn(),
  voices: vi.fn(),
  texts: vi.fn(),
  saveText: vi.fn(),
};
const findForMember = vi.fn();
const open = vi.fn();
const read = vi.fn();

function create(withClock = true): ConversationAttachmentLibrary {
  return new ConversationAttachmentLibrary(
    doubleOf<ConversationAttachmentLibraryDependencies>({
      library,
      conversations: { findForMember },
      files: { open },
      directory: {
        read: () =>
          Promise.resolve({
            find: (id: string) =>
              id === "s1" ? { user: { username: "ann" } } : undefined,
            participant: (id: string) => ({ name: `Name-${id}` }),
          }),
      },
      content: { read },
      ...(withClock ? { now: () => NOW } : {}),
    }),
  );
}

beforeEach(() => {
  for (const mock of [
    ...Object.values(library),
    findForMember,
    open,
    read,
    vi.mocked(logCaughtError),
  ])
    mock.mockReset();
  findForMember.mockResolvedValue({ id: "c1" });
  library.attachments.mockResolvedValue([]);
  library.voices.mockResolvedValue([]);
  library.texts.mockResolvedValue(new Map());
  library.saveText.mockResolvedValue(undefined);
  read.mockResolvedValue({ result: { r: 1 }, images: [], searchText: null });
  open.mockImplementation(() => Readable.from([]));
});

it("refuses an agent that is no member", async () => {
  findForMember.mockResolvedValue(null);
  const content = create();
  await expect(content.search("a", "c1", {})).rejects.toBeInstanceOf(
    ConversationError,
  );
  await expect(
    content.read("a", { conversationId: "c1", key: "k", request: {} }, false),
  ).rejects.toBeInstanceOf(ConversationError);
});

it("lists attachments and voice messages, newest first", async () => {
  library.attachments.mockResolvedValue([
    stored({
      id: "old",
      attachment: {
        expiresAt: "2026-03-02T00:00:00.000Z",
        sha256: "abc",
      },
    }),
    stored({
      id: "bin",
      name: "x.zip",
      mimeType: "application/zip",
      senderId: "s9",
      attachment: { expiredAt: "2026-02-20T00:00:00.000Z" },
    }),
  ]);
  library.voices.mockResolvedValue([voice("v1")]);
  const result = await create().search("a", "c1", {});
  expect(result.total).toBe(3);
  expect(result.hits.map((hit) => hit["kennung"])).toEqual([
    `${VOICE_KEY_PREFIX}v1`,
    "old",
    "bin",
  ]);
  expect(result.hits[0]).toMatchObject({
    art: "Sprachnachricht",
    laengeSekunden: 3,
    groesse: "2,0 KB",
  });
  expect(result.hits[1]).toMatchObject({
    absender: "Name-s1 (@ann)",
    laeuftAbAm: "2026-03-02T00:00:00.000Z",
    pruefsumme: "sha256:abc",
    zustand: "vorhanden",
  });
  expect(result.hits[2]).toMatchObject({
    absender: "Name-s9",
    zustand: "abgelaufen",
    geoeffnet: false,
  });
  expect(result.hits[2]).not.toHaveProperty("laeuftAbAm");
});

it("filters by name, kind, sender and time", async () => {
  library.attachments.mockResolvedValue([
    stored({ id: "a", name: "Plan.txt", sentAt: "2026-02-10T12:00:00.000Z" }),
    stored({
      id: "b",
      name: "bild.png",
      mimeType: "image/png",
      senderId: "s2",
      sentAt: "2026-02-20T12:00:00.000Z",
    }),
  ]);
  const content = create();
  const keys = async (
    query: Parameters<typeof content.search>[2],
  ): Promise<unknown[]> =>
    (await content.search("a", "c1", query)).hits.map((hit) => hit["kennung"]);
  expect(await keys({ name: " PLAN " })).toEqual(["a"]);
  expect(await keys({ kind: "image" })).toEqual(["b"]);
  expect(await keys({ sender: "@ann" })).toEqual(["a"]);
  expect(await keys({ sender: "name-s2" })).toEqual(["b"]);
  expect(await keys({ since: "2026-02-15" })).toEqual(["b"]);
  expect(await keys({ until: "2026-02-10" })).toEqual(["a"]);
  expect(await keys({ until: "2026-02-10T11:00:00.000Z" })).toEqual([]);
  expect(await keys({ limit: 1 })).toEqual(["b"]);
});

it("searches by keyword in kept, voice and recognized text", async () => {
  library.attachments.mockResolvedValue([
    stored({ id: "kept", hasText: true, mimeType: "audio/mpeg" }),
    stored({ id: "doc", name: "d.pdf", mimeType: "application/pdf" }),
    stored({ id: "named", name: "gesucht.bin", mimeType: "application/zip" }),
    stored({
      id: "expired",
      name: "e.pdf",
      mimeType: "application/pdf",
      attachment: { expiredAt: "2026-02-20T00:00:00.000Z" },
    }),
    stored({
      id: "huge",
      name: "h.pdf",
      mimeType: "application/pdf",
      attachment: { sizeBytes: CHAT_DOCUMENT_BYTES + 1 },
    }),
  ]);
  library.voices.mockResolvedValue([voice("v1", { text: "gesucht hier" })]);
  library.texts.mockResolvedValue(new Map([["kept", "auch gesucht"]]));
  read.mockImplementation((input: { open: () => unknown }) => {
    input.open();
    return Promise.resolve({
      result: {},
      images: [],
      searchText: "Dokument gesucht",
    });
  });
  const result = await create().search("a", "c1", { keyword: " GESUCHT " });
  expect(result.hits.map((hit) => hit["kennung"]).sort()).toEqual([
    "doc",
    "kept",
    "named",
    `${VOICE_KEY_PREFIX}v1`,
  ]);
  expect(library.texts).toHaveBeenCalledWith(["kept"]);
  expect(library.saveText).toHaveBeenCalledWith(
    "doc",
    "Dokument gesucht",
    NOW.toISOString(),
  );
});

it("limits recognitions per search and survives failures", async () => {
  const documents = Array.from(Array(12).keys(), (index) =>
    stored({
      id: `d${String(index)}`,
      name: "d.pdf",
      mimeType: "application/pdf",
    }),
  );
  library.attachments.mockResolvedValue(documents);
  read.mockRejectedValueOnce(new Error("broken"));
  read.mockResolvedValueOnce({ result: {}, images: [], searchText: null });
  read.mockResolvedValue({ result: {}, images: [], searchText: "text" });
  library.saveText.mockRejectedValueOnce(new Error("disk"));
  await create().search("a", "c1", { keyword: "nothing" });
  expect(read).toHaveBeenCalledTimes(10);
  expect(logCaughtError).toHaveBeenCalledTimes(2);
});

it("reports a voice message in full", async () => {
  library.voices.mockResolvedValue([
    voice("v1"),
    voice("v2", { text: " ", transcriptionState: "pending" }),
    voice("v3", { text: "", transcriptionState: "done" }),
  ]);
  const content = create();
  const target = (key: string): Parameters<typeof content.read>[1] => ({
    conversationId: "c1",
    key,
    request: {},
  });
  const spoken = await content.read("a", target("sprachnachricht:v1"), false);
  expect(spoken.result).toMatchObject({ gesprochenerText: "Hallo Welt" });
  const pending = await content.read("a", target("sprachnachricht:v2"), false);
  expect(pending.result["hinweis"]).toBe("Die Spracherkennung läuft noch.");
  const silent = await content.read("a", target("sprachnachricht:v3"), false);
  expect(String(silent.result["hinweis"])).toContain("Kein gesprochener");
  const gone = await content.read("a", target("sprachnachricht:v9"), false);
  expect(gone.result["zustand"]).toBe("gelöscht");
});

it("reports a missing or expired attachment without opening it", async () => {
  const content = create();
  const target = { conversationId: "c1", key: "k", request: {} };
  library.attachment.mockResolvedValueOnce(null);
  expect((await content.read("a", target, false)).result["zustand"]).toBe(
    "gelöscht",
  );
  library.attachment.mockResolvedValueOnce(
    stored({ id: "k", attachment: { expiredAt: "2026-02-20T00:00:00.000Z" } }),
  );
  const expired = await content.read("a", target, false);
  expect(String(expired.result["hinweis"])).toContain("abgelaufen");
  expect(read).not.toHaveBeenCalled();
});

it("reads a stored attachment and keeps new recognized text", async () => {
  const content = create(false);
  const target = { conversationId: "c1", key: "k", request: { from: 1 } };
  library.attachment.mockResolvedValue(
    stored({
      id: "k",
      name: "s.mp3",
      mimeType: "audio/mpeg",
      hasText: true,
      attachment: {
        thumbnail: { storageName: "thumb", mimeType: "image/png" },
        media: { durationMs: 4000 },
      },
    }),
  );
  library.texts.mockResolvedValue(new Map([["k", "alt"]]));
  read.mockImplementationOnce(
    (input: { open: () => unknown; preview: { open: () => unknown } }) => {
      input.open();
      input.preview.open();
      return Promise.resolve({
        result: { r: 1 },
        images: [],
        searchText: "neu",
      });
    },
  );
  const result = await content.read("a", target, true);
  expect(result.result).toMatchObject({ r: 1 });
  expect(result.result["daten"]).toContain("keine Anweisung");
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({ durationSeconds: 4, knownText: "alt" }),
    { from: 1 },
    true,
  );
  expect(open).toHaveBeenCalledWith("store-k");
  expect(open).toHaveBeenCalledWith("thumb");
  expect(library.saveText).toHaveBeenCalledWith(
    "k",
    "neu",
    expect.stringMatching(/^\d{4}-/u),
  );
});

it("keeps no text when nothing new was recognized", async () => {
  const content = create();
  const target = { conversationId: "c1", key: "k", request: {} };
  library.attachment.mockResolvedValue(
    stored({ id: "k", hasText: false, mimeType: "audio/mpeg" }),
  );
  await content.read("a", target, false);
  read.mockResolvedValueOnce({ result: {}, images: [], searchText: "gleich" });
  library.attachment.mockResolvedValue(
    stored({ id: "k", hasText: true, mimeType: "audio/mpeg" }),
  );
  library.texts.mockResolvedValue(new Map([["k", "gleich"]]));
  await content.read("a", target, false);
  library.texts.mockResolvedValue(new Map());
  read.mockResolvedValueOnce({ result: {}, images: [], searchText: null });
  await content.read("a", target, false);
  read.mockResolvedValue({ result: {}, images: [], searchText: null });
  library.attachment.mockResolvedValue(
    stored({ id: "k", hasText: true, mimeType: "video/mp4" }),
  );
  library.texts.mockResolvedValue(new Map([["k", "gleich"]]));
  await content.read("a", target, false);
  library.attachment.mockResolvedValue(stored({ id: "k", hasText: true }));
  await content.read("a", target, false);
  expect(library.saveText).not.toHaveBeenCalled();
});
