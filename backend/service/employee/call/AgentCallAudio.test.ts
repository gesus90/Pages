import { expect, it } from "vitest";

import {
  isSilentUtterance,
  measureUtterance,
  noiseReasonOf,
} from "./AgentCallAudio";

function chunk(id: string, body: Buffer, declaredSize = body.length): Buffer {
  const header = Buffer.alloc(8);
  header.write(id, 0, "latin1");
  header.writeUInt32LE(declaredSize, 4);
  const padding = declaredSize % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0);
  return Buffer.concat([header, body, padding]);
}

function format(
  sampleRate: number,
  options: { channels?: number; bits?: number; tag?: number } = {},
): Buffer {
  const body = Buffer.alloc(16);
  body.writeUInt16LE(options.tag ?? 1, 0);
  body.writeUInt16LE(options.channels ?? 1, 2);
  body.writeUInt32LE(sampleRate, 4);
  body.writeUInt16LE(options.bits ?? 16, 14);
  return chunk("fmt ", body);
}

function samplesOf(values: number[]): Buffer {
  const body = Buffer.alloc(values.length * 2);
  values.forEach((value, index) => body.writeInt16LE(value, index * 2));
  return body;
}

function wav(chunks: Buffer[], form = "WAVE"): Buffer {
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "latin1");
  header.write(form, 8, "latin1");
  return Buffer.concat([header, ...chunks]);
}

it("rejects other formats", () => {
  expect(measureUtterance(Buffer.alloc(10))).toBeNull();
  expect(measureUtterance(Buffer.alloc(60))).toBeNull();
  expect(
    measureUtterance(
      wav([format(8000), chunk("data", samplesOf([1]))], "AVI "),
    ),
  ).toBeNull();
  expect(
    measureUtterance(
      wav([
        format(8000, { channels: 2 }),
        chunk(
          "data",
          samplesOf([
            1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
            20,
          ]),
        ),
      ]),
    ),
  ).toBeNull();
  expect(
    measureUtterance(
      wav([
        format(8000, { tag: 3 }),
        chunk("data", samplesOf(new Array<number>(20).fill(1))),
      ]),
    ),
  ).toBeNull();
  expect(
    measureUtterance(
      wav([
        format(8000, { bits: 8 }),
        chunk("data", samplesOf(new Array<number>(20).fill(1))),
      ]),
    ),
  ).toBeNull();
  expect(
    measureUtterance(
      wav([format(0), chunk("data", samplesOf(new Array<number>(20).fill(1)))]),
    ),
  ).toBeNull();
  expect(
    measureUtterance(
      wav([chunk("data", samplesOf(new Array<number>(20).fill(1)))]),
    ),
  ).toBeNull();
});

it("finds no data chunk", () => {
  const padding = chunk("LIST", Buffer.from("abc"));
  const audio = wav([format(8000), padding, chunk("note", Buffer.alloc(30))]);

  expect(measureUtterance(audio)).toBeNull();
});

it("skips a truncated format chunk", () => {
  const audio = wav([
    chunk("fmt ", Buffer.alloc(4), 4),
    chunk("pad ", Buffer.alloc(40), 40),
  ]);

  expect(measureUtterance(audio)).toBeNull();
});

it("measures sound frame by frame", () => {
  const loud = new Array<number>(160).fill(16384);
  const quiet = new Array<number>(160).fill(0);
  const audio = wav([
    chunk("LIST", Buffer.from("abc")),
    format(8000),
    chunk("data", samplesOf([...loud, ...quiet, 100])),
  ]);

  expect(measureUtterance(audio)).toEqual({
    durationMs: Math.round((321 * 1000) / 8000),
    activeMs: 20,
    peak: 0.5,
    voicedMs: 0,
  });
});

it("reads a data chunk of size zero or beyond the buffer to the end", () => {
  const body = samplesOf(new Array<number>(160).fill(8000));
  const zero = wav([format(8000), chunk("data", body, 0).subarray(0, 8), body]);
  const beyond = wav([
    format(8000),
    chunk("data", body, 100_000).subarray(0, 8),
    body,
  ]);

  expect(measureUtterance(zero)?.durationMs).toBe(20);
  expect(measureUtterance(beyond)?.durationMs).toBe(20);
});

it("uses one-sample frames for very low sample rates", () => {
  const audio = wav([format(10), chunk("data", samplesOf([30000, 0]))]);

  expect(measureUtterance(audio)).toMatchObject({
    activeMs: 20,
    durationMs: 200,
  });
});

it("detects silent utterances", () => {
  expect(
    isSilentUtterance({
      durationMs: 1000,
      activeMs: 100,
      peak: 0.5,
      voicedMs: 0,
    }),
  ).toBe(true);
  expect(
    isSilentUtterance({
      durationMs: 1000,
      activeMs: 400,
      peak: 0.01,
      voicedMs: 0,
    }),
  ).toBe(true);
  expect(
    isSilentUtterance({
      durationMs: 1000,
      activeMs: 400,
      peak: 0.5,
      voicedMs: 0,
    }),
  ).toBe(false);
});

it("classifies recognized texts", () => {
  expect(noiseReasonOf("  ... ")).toBe("empty");
  expect(noiseReasonOf("[Musik]")).toBe("noise");
  expect(noiseReasonOf(`(${"x".repeat(60)})`)).toBeNull();
  expect(noiseReasonOf("Untertitel der Amara.org")).toBe("noise");
  expect(noiseReasonOf("Thanks for watching")).toBe("noise");
  expect(noiseReasonOf("Hallo Welt")).toBeNull();
});
