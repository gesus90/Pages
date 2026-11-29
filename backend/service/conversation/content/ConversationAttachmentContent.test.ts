import { Readable } from "node:stream";

import { beforeEach, expect, it, vi } from "vitest";

import { CHAT_DOCUMENT_BYTES } from "@/definition/ChatPreview";

import {
  AGENT_IMAGE_BYTES,
  AGENT_NO_IMAGE_SIGHT,
  AGENT_TRANSCRIPTION_BYTES,
  ConversationAttachmentContent,
  readLimited,
} from "./ConversationAttachmentContent";
import { readDocumentForAgent } from "./ConversationDocumentContent";

import type {
  AgentAttachmentSource,
  ConversationAttachmentContentDependencies,
} from "./ConversationAttachmentContent";
import type * as DocumentContentModule from "./ConversationDocumentContent";
import type { AgentAttachmentKind } from "./ConversationAttachmentKinds";

vi.mock("./ConversationDocumentContent", async (importOriginal) => ({
  ...(await importOriginal<typeof DocumentContentModule>()),
  readDocumentForAgent: vi.fn(),
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function source(
  kind: AgentAttachmentKind,
  content: Buffer | string | (Buffer | string)[] = "",
  overrides: Partial<AgentAttachmentSource> = {},
): AgentAttachmentSource {
  const chunks = Array.isArray(content) ? content : [content];
  return {
    name: "file",
    mimeType: "application/x",
    sizeBytes: 10,
    kind,
    open: () => Readable.from(chunks),
    preview: null,
    durationSeconds: null,
    knownText: null,
    ...overrides,
  };
}

const transcribe = vi.fn();
const frames = vi.fn();

function reader(withFrames = true): ConversationAttachmentContent {
  return new ConversationAttachmentContent(
    doubleOf<ConversationAttachmentContentDependencies>({
      transcriber: { transcribe },
      ...(withFrames ? { frames: { frames } } : {}),
    }),
  );
}

beforeEach(() => {
  transcribe.mockReset();
  frames.mockReset();
  vi.mocked(readDocumentForAgent).mockReset();
});

it("reads a stream up to a limit", async () => {
  const stream = Readable.from([Buffer.from("ab"), "cd"]);
  expect((await readLimited(stream, 10))?.toString()).toBe("abcd");
  expect(stream.destroyed).toBe(true);
  expect(await readLimited(Readable.from([Buffer.from("abc")]), 2)).toBeNull();
});

it("never opens a binary file", async () => {
  const reading = await reader().read(source("binary"), {}, true);
  expect(reading.result["hinweis"]).toContain("Binärdatei");
  expect(reading.images).toEqual([]);
  expect(reading.searchText).toBeNull();
});

it("shows images only to a model that sees them", async () => {
  const content = reader();
  expect((await content.read(source("image"), {}, false)).result).toEqual({
    hinweis: AGENT_NO_IMAGE_SIGHT,
    bildSichtbar: false,
  });
  const tooBig = source("image", "", { sizeBytes: AGENT_IMAGE_BYTES + 1 });
  expect((await content.read(tooBig, {}, true)).result["hinweis"]).toContain(
    "zu groß",
  );
  const grows = source("image", Buffer.alloc(AGENT_IMAGE_BYTES + 1));
  expect((await content.read(grows, {}, true)).result["hinweis"]).toContain(
    "20 MB",
  );
  const seen = await content.read(source("image", "png"), {}, true);
  expect(seen.result).toEqual({ bildSichtbar: true });
  expect(seen.images[0]).toMatchObject({
    label: "file",
    mimeType: "application/x",
  });
});

it("reads whole text files with their line range", async () => {
  const content = reader();
  const reading = await content.read(
    source("text", ["one\ntwo", "\nthree"]),
    { from: 2, to: 3 },
    false,
  );
  expect(reading.result).toEqual({
    zeilen: 3,
    von: 2,
    bis: 3,
    text: "two\nthree",
  });
  expect(reading.searchText).toBe("one\ntwo\nthree");
  const all = await content.read(source("text", "a\nb"), {}, false);
  expect(all.result).toMatchObject({ von: 1, bis: 2 });
  const beyond = await content.read(source("text", "a"), { from: 5 }, false);
  expect(beyond.result).toMatchObject({ von: 5, bis: 4, text: "" });
});

it("limits the characters of one reading of text", async () => {
  const line = "x".repeat(20_000);
  const reading = await reader().read(
    source("text", `${line}\n${line}\n${line}`),
    {},
    false,
  );
  expect(reading.result).toMatchObject({ bis: 1, weiterAb: 2 });
  expect(String(reading.result["hinweis"])).toContain("von 2");
  const single = await reader().read(
    source("text", "y".repeat(40_000)),
    {},
    false,
  );
  expect(String(single.result["text"])).toHaveLength(30_000);
});

it("reads only the start of a very large text file", async () => {
  const big = Buffer.alloc(4 * 1024 * 1024 + 10, "a");
  const reading = await reader().read(
    source("text", [big, "more"], { sizeBytes: big.length }),
    {},
    false,
  );
  expect(reading.result["begrenzt"]).toContain("4 MB");
});

it("hands documents to the document reader within the size limit", async () => {
  const content = reader();
  vi.mocked(readDocumentForAgent).mockResolvedValue({
    result: { ok: true },
    images: [],
    searchText: null,
  });
  const found = await content.read(source("pdf", "x"), {}, false);
  expect(found.result).toEqual({ ok: true });
  expect(
    (await content.read(source("pdf"), { image: 1 }, false)).result,
  ).toEqual({ hinweis: AGENT_NO_IMAGE_SIGHT, bildSichtbar: false });
  expect(
    (await content.read(source("word"), { image: 1 }, true)).result,
  ).toEqual({ ok: true });
  const tooBig = source("sheet", "", { sizeBytes: CHAT_DOCUMENT_BYTES + 1 });
  expect((await content.read(tooBig, {}, true)).result["hinweis"]).toContain(
    "zu groß",
  );
  const grows = source("slides", Buffer.alloc(CHAT_DOCUMENT_BYTES + 1));
  expect((await content.read(grows, {}, true)).result["hinweis"]).toContain(
    "zu groß",
  );
});

it("reads sounds by their kept or recognized text", async () => {
  const content = reader();
  const kept = await content.read(
    source("audio", "", { knownText: "bekannt", durationSeconds: 3 }),
    {},
    false,
  );
  expect(kept.result).toEqual({
    laengeSekunden: 3,
    gesprochenerText: "bekannt",
  });
  expect(kept.searchText).toBe("bekannt");
  transcribe.mockResolvedValueOnce({ ok: true, text: "  Hallo  " });
  const recognized = await content.read(source("audio"), {}, false);
  expect(recognized.result).toEqual({ gesprochenerText: "Hallo" });
  transcribe.mockResolvedValueOnce({ ok: true, text: "   " });
  const silent = await content.read(source("audio"), {}, false);
  expect(String(silent.result["hinweis"])).toContain("Kein gesprochener Text");
  transcribe.mockResolvedValueOnce({ ok: false });
  expect(
    (await content.read(source("audio"), {}, false)).searchText,
  ).toBeNull();
  const big = source("audio", "", { sizeBytes: AGENT_TRANSCRIPTION_BYTES + 1 });
  expect((await content.read(big, {}, false)).result["hinweis"]).toContain(
    "Spracherkennung",
  );
});

it("reads videos with stills from frames", async () => {
  frames.mockResolvedValueOnce([Buffer.from("1"), Buffer.from("2")]);
  transcribe.mockResolvedValueOnce({ ok: true, text: "Ton" });
  const reading = await reader().read(
    source("video", "", { durationSeconds: 8 }),
    {},
    true,
  );
  expect(reading.result).toEqual({
    laengeSekunden: 8,
    textDerTonspur: "Ton",
    standbilder: ["Standbild 1 von 2", "Standbild 2 von 2"],
  });
  expect(reading.images).toHaveLength(2);
});

it("falls back to the preview image of a video", async () => {
  const preview = (content: string): AgentAttachmentSource["preview"] => ({
    open: () => Readable.from([content]),
    mimeType: "image/webp",
  });
  transcribe.mockResolvedValue({ ok: false });
  frames.mockResolvedValueOnce([]);
  const viaEmpty = await reader().read(
    source("video", "", { preview: preview("p") }),
    {},
    true,
  );
  expect(viaEmpty.result["standbilder"]).toEqual(["Vorschaubild des Videos"]);
  expect(viaEmpty.result["tonspur"]).toContain("Kein gesprochener Text");
  const withoutFrames = await reader(false).read(
    source("video", "", { preview: preview("p") }),
    {},
    true,
  );
  expect(withoutFrames.images[0]?.mimeType).toBe("image/webp");
  const noPreview = await reader(false).read(source("video"), {}, true);
  expect(noPreview.images).toEqual([]);
  const large = source("video", "", {
    preview: {
      open: () => Readable.from([Buffer.alloc(AGENT_IMAGE_BYTES + 1)]),
      mimeType: "image/png",
    },
  });
  expect((await reader(false).read(large, {}, true)).images).toEqual([]);
});

it("tells a blind model that only the sound track is known", async () => {
  transcribe.mockResolvedValueOnce({ ok: true, text: "Ton" });
  const reading = await reader().read(source("video"), {}, false);
  expect(reading.result).toMatchObject({
    standbilder: [],
    textDerTonspur: "Ton",
  });
  expect(reading.result["hinweis"]).toContain("keine Bilder");
  expect(frames).not.toHaveBeenCalled();
});
