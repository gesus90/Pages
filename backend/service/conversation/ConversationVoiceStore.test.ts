import { expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";
import { FileTooLargeError } from "@/backend/storage/WikiFileStore";
import { CONVERSATION_VOICE_MAXIMUM_BYTES } from "@/definition/Conversation";

import { ConversationVoiceStore } from "./ConversationVoiceStore";

import type { Mock } from "vitest";
import type { WikiFileStore } from "@/backend/storage/WikiFileStore";

type VoiceFiles = Pick<WikiFileStore, "write" | "remove">;

/** A WAV header of 16000 bytes per second followed by one second of audio. */
function waveHead(dataBytes: number): Buffer {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "latin1");
  head.write("WAVE", 8, "latin1");
  head.write("fmt ", 12, "latin1");
  head.writeUInt32LE(16, 16);
  head.writeUInt32LE(16_000, 28);
  head.write("data", 36, "latin1");
  head.writeUInt32LE(dataBytes, 40);
  return head;
}

type WriteFile = VoiceFiles["write"];

interface BackingFiles extends VoiceFiles {
  write: Mock<WriteFile>;
  remove: Mock<VoiceFiles["remove"]>;
}

function files(head: Buffer, size = head.length): BackingFiles {
  return {
    write: vi.fn<WriteFile>((source, options) => {
      options.limitFor(head);
      return Promise.resolve({ storageName: "stored-1", size, checksum: "x" });
    }),
    remove: vi.fn(() => Promise.resolve()),
  };
}

async function* noBytes(): AsyncGenerator<Uint8Array> {
  await Promise.resolve();
  yield new Uint8Array();
}

function codeOf(action: () => unknown): Promise<unknown> {
  return Promise.resolve()
    .then(action)
    .then(
      () => "no error",
      (error: unknown) =>
        error instanceof ConversationError ? error.code : error,
    );
}

it("declares a checked voice message", () => {
  const store = new ConversationVoiceStore(files(Buffer.alloc(0)));
  expect(
    store.declare({ mimeType: "Audio/WAV; codecs=1", durationMs: 1000 }),
  ).toEqual({ format: "wav", durationMs: 1000 });
  expect(
    store.declare({ mimeType: "audio/mpeg", durationMs: 300_000 }),
  ).toEqual({
    format: "mp3",
    durationMs: 300_000,
  });
});

it("refuses a wrong declaration", async () => {
  const store = new ConversationVoiceStore(files(Buffer.alloc(0)), 2000);
  const declare = (mimeType: string, durationMs: number) => () =>
    store.declare({ mimeType, durationMs });
  expect(await codeOf(declare("audio/ogg", 1000))).toBe("unsupported_format");
  expect(await codeOf(declare("audio/wav", 0))).toBe("invalid");
  expect(await codeOf(declare("audio/wav", 1.5))).toBe("invalid");
  expect(await codeOf(declare("audio/wav", 2001))).toBe("too_long");
  expect(await codeOf(declare("audio/wav", 2000))).toBe("no error");
});

it("stores a WAV and reads its length from the header", async () => {
  const backing = files(waveHead(16_000), 16_044);
  const store = new ConversationVoiceStore(backing);
  const stored = await store.store(
    { format: "wav", durationMs: 5000 },
    noBytes(),
  );
  expect(stored).toEqual({
    storageName: "stored-1",
    mimeType: "audio/wav",
    sizeBytes: 16_044,
    durationMs: 1000,
  });
  const options = backing.write.mock.calls[0]?.[1];
  expect(options?.absoluteLimit).toBe(CONVERSATION_VOICE_MAXIMUM_BYTES);
  expect(options?.limitFor(Buffer.alloc(1))).toBe(
    CONVERSATION_VOICE_MAXIMUM_BYTES,
  );
});

it("keeps the declared length of an MP3 and at least one millisecond", async () => {
  const mp3 = Buffer.from("ID3-audio", "latin1");
  const store = new ConversationVoiceStore(files(mp3));
  const stored = await store.store(
    { format: "mp3", durationMs: 4000 },
    noBytes(),
  );
  expect(stored).toMatchObject({ mimeType: "audio/mpeg", durationMs: 4000 });
  const tiny = new ConversationVoiceStore(files(waveHead(0)));
  const result = await tiny.store({ format: "wav", durationMs: 9 }, noBytes());
  expect(result.durationMs).toBe(1);
});

it("removes and refuses content of another format or a longer header", async () => {
  const mismatch = files(waveHead(16_000));
  const other = new ConversationVoiceStore(mismatch);
  expect(
    await codeOf(() =>
      other.store({ format: "mp3", durationMs: 1000 }, noBytes()),
    ),
  ).toBe("unsupported_format");
  expect(mismatch.remove).toHaveBeenCalledWith(["stored-1"]);
  const unknown = new ConversationVoiceStore(files(Buffer.from("junk")));
  expect(
    await codeOf(() =>
      unknown.store({ format: "wav", durationMs: 1000 }, noBytes()),
    ),
  ).toBe("unsupported_format");
  const long = files(waveHead(16_000 * 10), 160_044);
  const store = new ConversationVoiceStore(long, 2000);
  expect(
    await codeOf(() =>
      store.store({ format: "wav", durationMs: 1000 }, noBytes()),
    ),
  ).toBe("too_long");
  expect(long.remove).toHaveBeenCalledWith(["stored-1"]);
});

it("maps an oversized upload and passes other write failures on", async () => {
  const large: VoiceFiles = {
    write: vi.fn(() => Promise.reject(new FileTooLargeError())),
    remove: vi.fn(),
  };
  const intent = { format: "wav", durationMs: 1000 } as const;
  expect(
    await codeOf(() =>
      new ConversationVoiceStore(large).store(intent, noBytes()),
    ),
  ).toBe("too_large");
  const broken = new Error("disk");
  const failing: VoiceFiles = {
    write: vi.fn(() => Promise.reject(broken)),
    remove: vi.fn(),
  };
  expect(
    await codeOf(() =>
      new ConversationVoiceStore(failing).store(intent, noBytes()),
    ),
  ).toBe(broken);
});

it("discards stored audio", async () => {
  const backing = files(Buffer.alloc(0));
  await new ConversationVoiceStore(backing).discard({
    storageName: "gone",
    mimeType: "audio/wav",
    sizeBytes: 1,
    durationMs: 1,
  });
  expect(backing.remove).toHaveBeenCalledWith(["gone"]);
});
