import { describe, expect, it } from "vitest";

import { readPcmLayout, wavFromPcm } from "./SpeechSynthesisAudio";

describe("readPcmLayout", () => {
  it("reads rate and channels from the content type", () => {
    expect(readPcmLayout("audio/pcm;rate=48000;channels=2")).toEqual({
      sampleRate: 48_000,
      channels: 2,
    });
  });

  it("falls back to the defaults for missing or invalid values", () => {
    const defaults = { sampleRate: 24_000, channels: 1 };

    expect(readPcmLayout("audio/pcm")).toEqual(defaults);
    expect(readPcmLayout("audio/pcm;rate=abc;channels=-1")).toEqual(defaults);
    expect(readPcmLayout("audio/pcm;rate=1000;channels=5")).toEqual(defaults);
    expect(readPcmLayout("audio/pcm;rate=200000")).toEqual(defaults);
    expect(readPcmLayout("audio/pcm;flag;other=1")).toEqual(defaults);
  });
});

describe("wavFromPcm", () => {
  it("wraps samples in a WAV header and drops a trailing odd byte", () => {
    const wav = wavFromPcm(Buffer.from([1, 2, 3, 4, 5]), {
      sampleRate: 8_000,
      channels: 2,
    });

    expect(wav.toString("latin1", 0, 4)).toBe("RIFF");
    expect(wav.toString("latin1", 8, 12)).toBe("WAVE");
    expect(wav.readUInt16LE(22)).toBe(2);
    expect(wav.readUInt32LE(24)).toBe(8_000);
    expect(wav.readUInt32LE(40)).toBe(4);
    expect(wav.subarray(44)).toEqual(Buffer.from([1, 2, 3, 4]));
  });
});
