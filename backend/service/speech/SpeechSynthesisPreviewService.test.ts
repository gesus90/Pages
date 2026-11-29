import { describe, expect, it, vi } from "vitest";

import { SpeechSynthesisPreviewService } from "./SpeechSynthesisPreviewService";

import type {
  SpeechSynthesisPreviewDependencies,
  SpeechSynthesisPreviewInput,
} from "./SpeechSynthesisPreviewService";
import type { SpeechSynthesisOutcome } from "./SpeechSynthesisClient";
import type { SpeechSynthesisModelEntry } from "./SpeechSynthesisModels";
import type { SpeechSynthesisConfiguration } from "./SpeechSynthesisSettingsService";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function entry(
  overrides: {
    readonly choice?: object;
    readonly connection?: null;
    readonly voices?: readonly string[] | null;
  } = {},
): SpeechSynthesisModelEntry {
  return {
    choice: { model: "m", connectionId: "c" },
    connection: { id: "c" },
    voices: ["alloy"],
    ...overrides,
  } as unknown as SpeechSynthesisModelEntry;
}

function build(
  model: SpeechSynthesisModelEntry | null,
  overrides: Partial<SpeechSynthesisPreviewDependencies> = {},
): SpeechSynthesisPreviewDependencies {
  return {
    settings: {
      configuration: vi.fn(
        async (): Promise<SpeechSynthesisConfiguration | null> =>
          model === null ? null : { model, maxDurationMs: 30_000 },
      ),
    },
    connections: { findSecretEncrypted: vi.fn(async () => "cipher") },
    cipher: { decrypt: vi.fn(() => "secret") },
    client: { synthesize: vi.fn() },
    simulation: { isActive: false, scenario: "ok" },
    ...overrides,
  };
}

const input: SpeechSynthesisPreviewInput = {
  agentName: "Pica",
  voiceId: "alloy",
  speedTenths: 12,
  language: "de",
  signal: new AbortController().signal,
};

describe("SpeechSynthesisPreviewService", () => {
  it("is not configured without a model, a key or a decryptable key", async () => {
    expect(
      await new SpeechSynthesisPreviewService(build(null)).preview(input),
    ).toEqual({ ok: false, code: "not_configured" });
    const noKey = build(entry(), {
      connections: { findSecretEncrypted: vi.fn(async () => null) },
    });
    expect(
      await new SpeechSynthesisPreviewService(noKey).preview(input),
    ).toEqual({ ok: false, code: "not_configured" });
    const broken = build(entry(), {
      cipher: {
        decrypt: vi.fn(() => {
          throw new Error("bad");
        }),
      },
    });
    expect(
      await new SpeechSynthesisPreviewService(broken).preview(input),
    ).toEqual({ ok: false, code: "not_configured" });
  });

  it("keeps a successful sample and does not call the provider twice", async () => {
    const synthesize = vi.fn(async (): Promise<SpeechSynthesisOutcome> => ({
      ok: true,
      audio: Buffer.from("abc"),
      mimeType: "audio/mpeg",
      isSpeedApplied: false,
    }));
    const service = new SpeechSynthesisPreviewService(
      build(entry(), { client: { synthesize } }),
    );
    const first = await service.preview(input);
    expect(first).toMatchObject({ ok: true, sample: { playbackRate: 1.2 } });
    expect(await service.preview(input)).toEqual(first);
    expect(synthesize).toHaveBeenCalledOnce();
  });

  it("plays at normal rate when the model applied the speed", async () => {
    const synthesize = vi.fn(async (): Promise<SpeechSynthesisOutcome> => ({
      ok: true,
      audio: Buffer.from("abc"),
      mimeType: "audio/mpeg",
      isSpeedApplied: true,
    }));
    const service = new SpeechSynthesisPreviewService(
      build(entry(), { client: { synthesize } }),
    );
    expect(await service.preview(input)).toMatchObject({
      sample: { playbackRate: 1 },
    });
  });

  it("returns provider failures without keeping them", async () => {
    const synthesize = vi.fn(async (): Promise<SpeechSynthesisOutcome> => ({
      ok: false,
      code: "provider_unreachable",
    }));
    const service = new SpeechSynthesisPreviewService(
      build(entry(), { client: { synthesize } }),
    );
    expect(await service.preview(input)).toEqual({
      ok: false,
      code: "provider_unreachable",
    });
    await service.preview(input);
    expect(synthesize).toHaveBeenCalledTimes(2);
  });
});

describe("SpeechSynthesisPreviewService simulation", () => {
  it("simulates a sample or a failure", async () => {
    const ok = new SpeechSynthesisPreviewService(
      build(entry({ connection: null })),
    );
    expect(await ok.preview(input)).toMatchObject({
      ok: true,
      sample: { mimeType: "audio/wav", playbackRate: 1 },
    });
    const failing = new SpeechSynthesisPreviewService(
      build(entry({ connection: null, voices: null }), {
        simulation: { isActive: true, scenario: "provider_failed" },
      }),
    );
    expect(await failing.preview({ ...input, voiceId: null })).toEqual({
      ok: false,
      code: "provider_failed",
    });
  });

  it("simulates with an empty voice name", async () => {
    const service = new SpeechSynthesisPreviewService(
      build(entry({ connection: null, voices: [] })),
    );
    expect(await service.preview({ ...input, voiceId: null })).toMatchObject({
      ok: true,
    });
  });

  it("keys the sample without a connection ID", async () => {
    const service = new SpeechSynthesisPreviewService(
      build(
        entry({
          choice: { model: "m" },
          connection: null,
        }),
      ),
    );
    expect(await service.preview(input)).toMatchObject({ ok: true });
  });
});
