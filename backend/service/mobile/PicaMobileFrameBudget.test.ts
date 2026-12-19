import { describe, expect, it } from "vitest";

import {
  describePicaMobileFrameMismatch,
  PicaMobileFrameBudget,
  readPicaMobileFrameKind,
} from "./PicaMobileFrameBudget";

describe("readPicaMobileFrameKind", () => {
  it("recognizes audio chunks only on authenticated connections", () => {
    const frame = '{"type": "voice_chunk"}';

    expect(readPicaMobileFrameKind(frame, true)).toBe("voiceChunk");
    expect(readPicaMobileFrameKind('{"type":"speech_chunk"}', true)).toBe(
      "voiceChunk",
    );
    expect(readPicaMobileFrameKind(frame, false)).toBe("message");
    expect(readPicaMobileFrameKind('{"type":"ping"}', true)).toBe("message");
  });
});

describe("describePicaMobileFrameMismatch", () => {
  it("refuses a large frame of a small message type", () => {
    expect(
      describePicaMobileFrameMismatch("ping", {
        isLarge: true,
        kind: "message",
      }),
    ).toContain("may exceed 16384 bytes");
  });

  it("refuses an audio-looking frame of another type", () => {
    expect(
      describePicaMobileFrameMismatch("ping", {
        isLarge: false,
        kind: "voiceChunk",
      }),
    ).toContain("must be one");
  });

  it("accepts matching frames", () => {
    expect(
      describePicaMobileFrameMismatch("chat_send", {
        isLarge: true,
        kind: "message",
      }),
    ).toBeNull();
    expect(
      describePicaMobileFrameMismatch("voice_chunk", {
        isLarge: false,
        kind: "voiceChunk",
      }),
    ).toBeNull();
  });
});

describe("PicaMobileFrameBudget", () => {
  it("limits the rate per window and starts a new window after ten seconds", () => {
    let time = 0;
    const budget = new PicaMobileFrameBudget(() => time);

    for (let count = 0; count < 30; count += 1) {
      expect(budget.isOverRate("message")).toBe(false);
    }

    expect(budget.isOverRate("message")).toBe(true);

    time = 10_000;

    expect(budget.isOverRate("message")).toBe(false);
  });

  it("limits the pending frames per kind", () => {
    const budget = new PicaMobileFrameBudget(() => 0);

    for (let count = 0; count < 24; count += 1) {
      expect(budget.isQueueFull("message")).toBe(false);
      budget.countPending("message", 1);
    }

    expect(budget.isQueueFull("message")).toBe(true);
    expect(budget.isQueueFull("voiceChunk")).toBe(false);

    budget.countPending("message", -1);

    expect(budget.isQueueFull("message")).toBe(false);
  });
});
