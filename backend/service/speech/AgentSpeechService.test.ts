import { describe, expect, it, vi } from "vitest";

import {
  AgentSpeechService,
  speechSynthesisPathOf,
} from "./AgentSpeechService";

import type {
  AgentSpeechDependencies,
  AgentSpeechFormat,
  AgentSpeechInput,
} from "./AgentSpeechService";
import type {
  SpeechAudioSink,
  SpeechStreamOutcome,
} from "./SpeechSynthesisClient";
import type { SpeechSynthesisModelEntry } from "./SpeechSynthesisModels";
import type { SpeechSynthesisConfiguration } from "./SpeechSynthesisSettingsService";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function entry(
  overrides: Partial<SpeechSynthesisModelEntry> = {},
): SpeechSynthesisModelEntry {
  return {
    choice: { model: "openai/gpt-4o-mini-tts" },
    connection: { id: "connection-1" },
    voices: ["alloy", "nova"],
    ...overrides,
  } as unknown as SpeechSynthesisModelEntry;
}

function build(
  model: SpeechSynthesisModelEntry | null,
  overrides: Partial<AgentSpeechDependencies> = {},
): AgentSpeechDependencies {
  return {
    settings: {
      configuration: vi.fn(
        async (): Promise<SpeechSynthesisConfiguration | null> =>
          model === null ? null : { model, maxDurationMs: 30_000 },
      ),
    },
    connections: { findSecretEncrypted: vi.fn(async () => "cipher") },
    cipher: { decrypt: vi.fn(() => "secret") },
    client: { synthesize: vi.fn(), synthesizeStream: vi.fn() },
    simulation: { isActive: false, scenario: "ok" },
    ...overrides,
  };
}

const input: AgentSpeechInput = {
  text: "Hallo",
  voiceId: "nova",
  speedTenths: 15,
  signal: new AbortController().signal,
};

describe("speechSynthesisPathOf", () => {
  it("streams the simulation and asks the model name otherwise", () => {
    expect(speechSynthesisPathOf(entry({ connection: null }))).toBe(
      "streaming",
    );
    expect(speechSynthesisPathOf(entry())).toMatch(/streaming|buffered/);
  });
});

describe("AgentSpeechService.readiness", () => {
  it("reports an unconfigured instance", async () => {
    const service = new AgentSpeechService(build(null));
    expect(await service.readiness(null)).toEqual({
      isConfigured: false,
      isVoiceMissing: false,
      path: "buffered",
    });
  });

  it("reports a missing saved voice", async () => {
    const service = new AgentSpeechService(build(entry()));
    const ready = await service.readiness("gone");
    expect(ready.isConfigured).toBe(true);
    expect(ready.isVoiceMissing).toBe(true);
    expect((await service.readiness("nova")).isVoiceMissing).toBe(false);
  });
});

describe("AgentSpeechService.speak", () => {
  it("is not configured without a model or a key", async () => {
    expect(await new AgentSpeechService(build(null)).speak(input)).toEqual({
      ok: false,
      code: "not_configured",
    });
    const noKey = build(entry(), {
      connections: { findSecretEncrypted: vi.fn(async () => null) },
    });
    expect(await new AgentSpeechService(noKey).speak(input)).toEqual({
      ok: false,
      code: "not_configured",
    });
  });

  it("is not configured when the key does not decrypt", async () => {
    const broken = build(entry(), {
      cipher: {
        decrypt: vi.fn(() => {
          throw new Error("bad key");
        }),
      },
    });
    expect(await new AgentSpeechService(broken).speak(input)).toEqual({
      ok: false,
      code: "not_configured",
    });
  });

  it("passes provider failures on and maps successes", async () => {
    const synthesize = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, code: "provider_failed" })
      .mockResolvedValueOnce({
        ok: true,
        audio: Buffer.from("a"),
        mimeType: "audio/mpeg",
        isSpeedApplied: true,
      })
      .mockResolvedValueOnce({
        ok: true,
        audio: Buffer.from("a"),
        mimeType: "audio/mpeg",
        isSpeedApplied: false,
      });
    const service = new AgentSpeechService(
      build(entry(), { client: { synthesize, synthesizeStream: vi.fn() } }),
    );
    expect(await service.speak(input)).toEqual({
      ok: false,
      code: "provider_failed",
    });
    expect(await service.speak(input)).toMatchObject({ playbackRate: 1 });
    expect(await service.speak(input)).toMatchObject({ playbackRate: 1.5 });
    expect(synthesize).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: "secret", voice: "nova", speed: 1.5 }),
    );
  });

  it("simulates without a provider", async () => {
    const service = new AgentSpeechService(build(entry({ connection: null })));
    const outcome = await service.speak(input);
    expect(outcome).toMatchObject({ ok: true, mimeType: "audio/wav" });
    const failing = new AgentSpeechService(
      build(entry({ connection: null }), {
        simulation: { isActive: true, scenario: "provider_failed" },
      }),
    );
    expect(await failing.speak(input)).toEqual({
      ok: false,
      code: "provider_failed",
    });
  });
});

describe("AgentSpeechService without any voice", () => {
  it("simulates with an empty voice name", async () => {
    const service = new AgentSpeechService(
      build(entry({ connection: null, voices: [] })),
    );
    const sink = { begin: vi.fn(), block: vi.fn() };
    expect(await service.speak({ ...input, voiceId: null })).toMatchObject({
      ok: true,
    });
    expect(
      await service.speakStream({ ...input, voiceId: null }, sink),
    ).toEqual({ ok: true });
  });
});

describe("AgentSpeechService.speakStream", () => {
  it("is not configured without a model or a key", async () => {
    const sink = { begin: vi.fn(), block: vi.fn() };
    expect(
      await new AgentSpeechService(build(null)).speakStream(input, sink),
    ).toEqual({ ok: false, code: "not_configured" });
    const noKey = build(entry(), {
      connections: { findSecretEncrypted: vi.fn(async () => null) },
    });
    expect(
      await new AgentSpeechService(noKey).speakStream(input, sink),
    ).toEqual({ ok: false, code: "not_configured" });
  });

  it("forwards the provider stream with the playback rate", async () => {
    const formats: AgentSpeechFormat[] = [];
    const blocks: Buffer[] = [];
    const synthesizeStream = vi.fn(
      async (
        request: unknown,
        provider: SpeechAudioSink,
      ): Promise<SpeechStreamOutcome> => {
        provider.begin({
          mimeType: "audio/pcm",
          layout: { sampleRate: 24_000, channels: 1 },
          isSpeedApplied: false,
        });
        provider.begin({
          mimeType: "audio/mpeg",
          layout: null,
          isSpeedApplied: true,
        });
        provider.block(Buffer.from("x"));
        return { ok: true };
      },
    );
    const service = new AgentSpeechService(
      build(entry(), {
        client: { synthesize: vi.fn(), synthesizeStream },
      }),
    );
    const outcome = await service.speakStream(input, {
      begin: (format) => formats.push(format),
      block: (audio) => blocks.push(audio),
    });
    expect(outcome).toEqual({ ok: true });
    expect(formats).toEqual([
      {
        mimeType: "audio/pcm",
        sampleRate: 24_000,
        channels: 1,
        playbackRate: 1.5,
      },
      { mimeType: "audio/mpeg", sampleRate: 0, channels: 0, playbackRate: 1 },
    ]);
    expect(blocks).toHaveLength(1);
  });

  it("streams the simulated tone in blocks or fails", async () => {
    const sink = { begin: vi.fn(), block: vi.fn() };
    const service = new AgentSpeechService(build(entry({ connection: null })));
    expect(await service.speakStream(input, sink)).toEqual({ ok: true });
    expect(sink.begin).toHaveBeenCalledOnce();
    expect(sink.block).toHaveBeenCalled();
    const failing = new AgentSpeechService(
      build(entry({ connection: null }), {
        simulation: { isActive: true, scenario: "provider_failed" },
      }),
    );
    expect(await failing.speakStream(input, sink)).toEqual({
      ok: false,
      code: "provider_failed",
    });
  });
});
