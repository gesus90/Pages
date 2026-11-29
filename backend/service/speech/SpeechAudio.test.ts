import { describe, expect, it } from "vitest";

import { inspectSpeechAudio } from "./SpeechAudio";

function wav(options: {
  readonly byteRate?: number;
  readonly dataSize?: number;
  readonly dataBytes?: number;
  readonly withFormat?: boolean;
  readonly withData?: boolean;
  readonly oddChunk?: boolean;
}): Buffer {
  const parts: Buffer[] = [];
  const riff = Buffer.alloc(12);
  riff.write("RIFF", 0, "latin1");
  riff.write("WAVE", 8, "latin1");
  parts.push(riff);
  if (options.oddChunk === true) {
    const odd = Buffer.alloc(8 + 3 + 1);
    odd.write("junk", 0, "latin1");
    odd.writeUInt32LE(3, 4);
    parts.push(odd);
  }
  if (options.withFormat !== false) {
    const format = Buffer.alloc(8 + 16);
    format.write("fmt ", 0, "latin1");
    format.writeUInt32LE(16, 4);
    format.writeUInt32LE(options.byteRate ?? 1000, 8 + 8);
    parts.push(format);
  }
  if (options.withData !== false) {
    const dataBytes = options.dataBytes ?? 500;
    const chunk = Buffer.alloc(8 + dataBytes);
    chunk.write("data", 0, "latin1");
    chunk.writeUInt32LE(options.dataSize ?? dataBytes, 4);
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

const MP3_FRAME_HEADER = [0xff, 0xfb, 0x90, 0x00];
// MPEG 1 layer 3, 128 kbit/s, 44.1 kHz: 417 bytes, 1152 samples.
function mp3Frame(): Buffer {
  const frame = Buffer.alloc(417);
  frame.set(MP3_FRAME_HEADER);
  return frame;
}

describe("inspectSpeechAudio for WAV", () => {
  it("reads the duration from the byte rate", () => {
    expect(inspectSpeechAudio(wav({}), "audio/wav")).toEqual({
      durationMs: 500,
    });
  });

  it("skips chunks with padding", () => {
    expect(inspectSpeechAudio(wav({ oddChunk: true }), "audio/wav")).toEqual({
      durationMs: 500,
    });
  });

  it("counts the remaining bytes for an open or oversized data size", () => {
    expect(inspectSpeechAudio(wav({ dataSize: 0 }), "audio/wav")).toEqual({
      durationMs: 500,
    });
    expect(inspectSpeechAudio(wav({ dataSize: 99_999 }), "audio/wav")).toEqual({
      durationMs: 500,
    });
  });

  it("rejects non-WAV bytes and broken structures", () => {
    expect(inspectSpeechAudio(Buffer.alloc(4), "audio/wav")).toBeNull();
    expect(inspectSpeechAudio(Buffer.alloc(20), "audio/wav")).toBeNull();
    expect(
      inspectSpeechAudio(wav({ withFormat: false }), "audio/wav"),
    ).toBeNull();
    expect(inspectSpeechAudio(wav({ byteRate: 0 }), "audio/wav")).toBeNull();
    expect(
      inspectSpeechAudio(wav({ withData: false }), "audio/wav"),
    ).toBeNull();
  });

  it("ignores a format chunk that the file cuts off", () => {
    const cut = wav({ withData: false }).subarray(0, 12 + 8 + 4);

    expect(inspectSpeechAudio(cut, "audio/wav")).toBeNull();
  });
});

describe("inspectSpeechAudio for MP3", () => {
  it("adds up the frames", () => {
    const result = inspectSpeechAudio(
      Buffer.concat([mp3Frame(), mp3Frame()]),
      "audio/mpeg",
    );

    expect(result?.durationMs).toBe(Math.ceil((2 * 1152 * 1000) / 44_100));
  });

  it("skips an ID3 tag with and without footer and searches the sync", () => {
    const tag = Buffer.alloc(10);
    tag.write("ID3", 0, "latin1");
    tag[9] = 4;
    const footerTag = Buffer.from(tag);
    footerTag[5] = 0x10;

    expect(
      inspectSpeechAudio(
        Buffer.concat([tag, Buffer.alloc(4), mp3Frame()]),
        "audio/mpeg",
      ),
    ).not.toBeNull();
    expect(
      inspectSpeechAudio(
        Buffer.concat([footerTag, Buffer.alloc(14), mp3Frame()]),
        "audio/mpeg",
      ),
    ).not.toBeNull();
  });

  it("reads layer 1 and MPEG 2 layer 3 frames", () => {
    const layer1 = Buffer.alloc(200);
    layer1.set([0xff, 0xff, 0x10, 0x00]);
    const mpeg2 = Buffer.alloc(200);
    // MPEG 2 layer 3, bitrate index 1 (8 kbit/s), 22.05 kHz, padding bit set.
    mpeg2.set([0xff, 0xf3, 0x12, 0x00]);

    expect(inspectSpeechAudio(layer1, "audio/mpeg")).not.toBeNull();
    expect(inspectSpeechAudio(mpeg2, "audio/mpeg")).not.toBeNull();
  });

  it("rejects bytes without a valid frame", () => {
    expect(inspectSpeechAudio(Buffer.alloc(100), "audio/mpeg")).toBeNull();
    expect(
      inspectSpeechAudio(Buffer.from([0xff, 0xe0, 0x00, 0x00]), "audio/mpeg"),
    ).toBeNull();
    // Reserved version bits, reserved layer, free bitrate.
    expect(
      inspectSpeechAudio(Buffer.from([0xff, 0xeb, 0x90, 0x00]), "audio/mpeg"),
    ).toBeNull();
    expect(
      inspectSpeechAudio(Buffer.from([0xff, 0xf9, 0x90, 0x00]), "audio/mpeg"),
    ).toBeNull();
    expect(
      inspectSpeechAudio(Buffer.from([0xff, 0xfb, 0x00, 0x00]), "audio/mpeg"),
    ).toBeNull();
  });
});
