import { describe, expect, it, vi } from "vitest";

import { PagesPicaMobileSpeech } from "./PagesPicaMobileSpeech";

import type { PicaMobileSpeechServices } from "./PagesPicaMobileSpeech";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const session = { userId: "u1", sessionToken: "token" };
const limits = { maxDurationMs: 1000, mimeTypes: ["audio/wav"] };

function setup(
  user: object | null = { id: "u1", isActive: true, mustChangePassword: false },
  currentLimits: unknown = limits,
): {
  speech: PagesPicaMobileSpeech;
  transcribe: ReturnType<typeof vi.fn>;
} {
  const transcribe = vi.fn(async () => ({ ok: true, text: "hi" }));
  const services = stub<PicaMobileSpeechServices>({
    authService: { getAuthenticatedUser: async () => user },
    speechRecognitionService: {
      limits: async () => currentLimits,
      transcribe,
    },
  });
  return {
    speech: new PagesPicaMobileSpeech(async () => services),
    transcribe,
  };
}

describe("PagesPicaMobileSpeech", () => {
  it("reads the limits for the account", async () => {
    await expect(setup().speech.readLimits(session)).resolves.toEqual({
      kind: "limits",
      limits,
    });
  });

  it("ends the session for a missing account", async () => {
    await expect(setup(null).speech.readLimits(session)).resolves.toEqual({
      kind: "sessionEnded",
    });
    await expect(setup(null).speech.isAvailable(session)).resolves.toBe(false);
  });

  it("is available only with limits", async () => {
    await expect(setup().speech.isAvailable(session)).resolves.toBe(true);
    await expect(
      setup(undefined, null).speech.isAvailable(session),
    ).resolves.toBe(false);
  });

  it("transcribes a recording", async () => {
    const { speech, transcribe } = setup();
    const recording = {
      audio: Buffer.from([1, 2]),
      mimeType: "audio/wav",
      signal: new AbortController().signal,
    };
    await expect(speech.transcribe(session, recording)).resolves.toEqual({
      kind: "result",
      outcome: { ok: true, text: "hi" },
    });
    expect(transcribe).toHaveBeenCalledWith(recording);
  });

  it("clears the audio when the session ended", async () => {
    const audio = Buffer.from([1, 2]);
    await expect(
      setup(null).speech.transcribe(session, {
        audio,
        mimeType: "audio/wav",
        signal: new AbortController().signal,
      }),
    ).resolves.toEqual({ kind: "sessionEnded" });
    expect([...audio]).toEqual([0, 0]);
  });
});
