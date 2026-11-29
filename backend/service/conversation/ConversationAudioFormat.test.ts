import { expect, it } from "vitest";

import {
  readAudioFacts,
  readVoiceFormat,
  voiceMimeType,
} from "./ConversationAudioFormat";

interface WaveChunk {
  readonly id: string;
  readonly body: Buffer;
  /** The length the header states; defaults to the body length. */
  readonly length?: number;
}

function chunkOf({ id, body, length }: WaveChunk): Buffer {
  const header = Buffer.alloc(8);
  header.write(id, 0, "latin1");
  header.writeUInt32LE(length ?? body.length, 4);
  const padding = body.length % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0);
  return Buffer.concat([header, body, padding]);
}

function formatBody(byteRate: number): Buffer {
  const body = Buffer.alloc(16);
  body.writeUInt32LE(byteRate, 8);
  return body;
}

function waveOf(chunks: readonly Buffer[]): Buffer {
  const riff = Buffer.alloc(12);
  riff.write("RIFF", 0, "latin1");
  riff.write("WAVE", 8, "latin1");
  return Buffer.concat([riff, ...chunks]);
}

it("reads the format of a declared MIME type", () => {
  expect(readVoiceFormat("audio/wav")).toBe("wav");
  expect(readVoiceFormat(" Audio/X-WAV ; codecs=1")).toBe("wav");
  expect(readVoiceFormat("audio/mpeg")).toBe("mp3");
  expect(readVoiceFormat("audio/ogg")).toBeNull();
  expect(readVoiceFormat("")).toBeNull();
});

it("names the canonical MIME type of a format", () => {
  expect(voiceMimeType("wav")).toBe("audio/wav");
  expect(voiceMimeType("mp3")).toBe("audio/mpeg");
});

it("reads the duration from the chunks of a WAV header", () => {
  const head = waveOf([
    chunkOf({ id: "LIST", body: Buffer.alloc(3) }),
    chunkOf({ id: "fmt ", body: formatBody(1000) }),
    chunkOf({ id: "data", body: Buffer.alloc(2000) }),
  ]);

  expect(readAudioFacts(head, head.length)).toEqual({
    format: "wav",
    durationMs: 2000,
  });
});

it("takes the file size for a streamed WAV of unknown length", () => {
  const head = waveOf([
    chunkOf({ id: "fmt ", body: formatBody(1000) }),
    chunkOf({ id: "data", body: Buffer.alloc(0), length: 0xffffffff }),
  ]);

  expect(readAudioFacts(head, head.length + 500)?.durationMs).toBe(500);
});

it("tells no duration without a usable byte rate", () => {
  const noRate = waveOf([chunkOf({ id: "data", body: Buffer.alloc(10) })]);
  const zeroRate = waveOf([
    chunkOf({ id: "fmt ", body: formatBody(0) }),
    chunkOf({ id: "data", body: Buffer.alloc(10) }),
  ]);
  const truncatedFormat = waveOf([
    chunkOf({ id: "fmt ", body: Buffer.alloc(4) }),
  ]);
  const noData = waveOf([chunkOf({ id: "fmt ", body: formatBody(1000) })]);

  for (const head of [noRate, zeroRate, truncatedFormat, noData])
    expect(readAudioFacts(head, head.length)).toEqual({
      format: "wav",
      durationMs: null,
    });
});

it("recognizes an MP3 by its ID3 tag or its frame sync", () => {
  const expected = { format: "mp3", durationMs: null };

  expect(readAudioFacts(Buffer.from("ID3\u0004rest", "latin1"), 9)).toEqual(
    expected,
  );
  expect(readAudioFacts(Buffer.from([0xff, 0xfb, 0x90, 0x00]), 4)).toEqual(
    expected,
  );
});

it("rejects bytes that are neither WAV nor MP3", () => {
  expect(readAudioFacts(Buffer.alloc(0), 0)).toBeNull();
  expect(readAudioFacts(Buffer.from([0xff]), 1)).toBeNull();
  expect(readAudioFacts(Buffer.from([0xff, 0x00]), 2)).toBeNull();
  expect(readAudioFacts(Buffer.from([0x00, 0xfb]), 2)).toBeNull();
  // Layer I and reserved version are no layer III frames.
  expect(readAudioFacts(Buffer.from([0xff, 0xfd]), 2)).toBeNull();
  expect(readAudioFacts(Buffer.from([0xff, 0xeb]), 2)).toBeNull();
  expect(readAudioFacts(Buffer.from("RIFF0000AVI "), 12)).toBeNull();
  expect(readAudioFacts(Buffer.from("RIFF"), 4)).toBeNull();
});
