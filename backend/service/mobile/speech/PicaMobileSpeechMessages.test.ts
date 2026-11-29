import { describe, expect, it } from "vitest";

import {
  encodePicaMobileSpeech,
  isPicaMobileSpeechType,
  parsePicaMobileSpeechPayload,
} from "./PicaMobileSpeechMessages";

describe("PicaMobileSpeechMessages", () => {
  it("recognizes the five speech request types", () => {
    expect(isPicaMobileSpeechType("speech_start")).toBe(true);
    expect(isPicaMobileSpeechType("chat_open")).toBe(false);
  });

  it("parses a valid payload with its request identifier", () => {
    expect(
      parsePicaMobileSpeechPayload("speech_cancel", "r1", { id: "rec" }),
    ).toEqual({
      ok: true,
      message: {
        type: "speech_cancel",
        payload: { id: "rec" },
        requestId: "r1",
      },
    });
  });

  it("rejects an invalid payload as invalid_message", () => {
    expect(
      parsePicaMobileSpeechPayload("speech_cancel", "r1", { id: "no good" }),
    ).toEqual({
      ok: false,
      rejection: {
        code: "invalid_message",
        message: 'The payload of "speech_cancel" is invalid.',
        requestId: "r1",
      },
    });
  });

  it("returns null for a foreign type", () => {
    expect(parsePicaMobileSpeechPayload("chat_open", "r1", {})).toBeNull();
  });

  it("encodes an answer with version and request identifier", () => {
    const frame = JSON.parse(
      encodePicaMobileSpeech(null, {
        type: "speech_error",
        payload: { id: "a", code: "too_large" },
      }),
    ) as Record<string, unknown>;
    expect(frame).toMatchObject({
      requestId: null,
      type: "speech_error",
      payload: { id: "a", code: "too_large" },
    });
    expect(frame.version).toBeDefined();
  });
});
