import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  SpeechRecognitionService,
  speechRecognitionPathOf,
} from "./SpeechRecognitionService";

import type { SpeechModelEntry } from "./SpeechModels";
import type {
  SpeechRecognitionDependencies,
  SpeechRecognitionInput,
} from "./SpeechRecognitionService";

const wait = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("node:timers/promises", () => ({ setTimeout: wait }));
vi.mock("@/backend/logging/Logger", () => ({
  logEvent: vi.fn(),
  logCaughtError: vi.fn(),
}));

function wav(seconds: number): Buffer {
  const byteRate = 1000;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.write("WAVE", 8, "latin1");
  header.write("fmt ", 12, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt32LE(byteRate, 28);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(seconds * byteRate, 40);
  return Buffer.concat([header, Buffer.alloc(seconds * byteRate, 1)]);
}

function model(provider: string | null): SpeechModelEntry {
  return {
    choice: { model: "m" },
    connection: provider === null ? null : { id: "c1", provider },
    limitMs: null,
  } as unknown as SpeechModelEntry;
}

interface Setup {
  readonly service: SpeechRecognitionService;
  readonly dependencies: SpeechRecognitionDependencies;
  readonly transcribe: ReturnType<typeof vi.fn>;
}

function build(
  options: {
    entry?: SpeechModelEntry | null;
    maxDurationMs?: number;
    scenario?: string | null;
    secret?: string | null;
    decrypt?: () => string;
  } = {},
): Setup {
  const entry =
    options.entry === undefined ? model("openrouter") : options.entry;
  const transcribe = vi.fn(() => Promise.resolve({ ok: true, text: "hi" }));
  const dependencies = {
    settings: {
      configuration: vi.fn(() =>
        Promise.resolve(
          entry === null
            ? null
            : { model: entry, maxDurationMs: options.maxDurationMs ?? 60_000 },
        ),
      ),
    },
    connections: {
      findSecretEncrypted: vi.fn(() =>
        Promise.resolve(options.secret === undefined ? "enc" : options.secret),
      ),
    },
    cipher: { decrypt: vi.fn(options.decrypt ?? (() => "key")) },
    client: { transcribe },
    simulation: {
      isActive: options.scenario != null,
      scenario: options.scenario ?? "ok",
    },
  } as unknown as SpeechRecognitionDependencies;
  return {
    service: new SpeechRecognitionService(dependencies),
    dependencies,
    transcribe,
  };
}

function input(audio: Buffer, mimeType = "audio/wav"): SpeechRecognitionInput {
  return { audio, mimeType, signal: new AbortController().signal };
}

describe("speechRecognitionPathOf", () => {
  it("derives the path from the connection provider", () => {
    expect(speechRecognitionPathOf(model(null))).toBeTypeOf("string");
    expect(speechRecognitionPathOf(model("openrouter"))).toBeTypeOf("string");
  });
});

describe("SpeechRecognitionService limits and path", () => {
  it("returns null while off", async () => {
    const { service } = build({ entry: null });

    await expect(service.limits()).resolves.toBeNull();
    await expect(service.path()).resolves.toBeNull();
  });

  it("returns limits and path while on", async () => {
    const { service } = build();

    await expect(service.limits()).resolves.toEqual({
      maxDurationMs: 60_000,
      mimeTypes: ["audio/wav", "audio/mpeg"],
    });
    await expect(service.path()).resolves.toBeTypeOf("string");
  });
});

describe("SpeechRecognitionService.transcribe", () => {
  it("fails while not configured", async () => {
    const { service } = build({ entry: null });

    await expect(service.transcribe(input(wav(1)))).resolves.toEqual({
      ok: false,
      code: "not_configured",
    });
  });

  it.each([
    ["an unknown type", wav(1), "text/plain"],
    ["an empty recording", Buffer.alloc(0), "audio/wav"],
    ["bytes that are no audio", Buffer.from("garbage bytes"), "audio/wav"],
  ])("rejects %s", async (name, audio, mimeType) => {
    expect(name).not.toBe("");
    const { service } = build();

    await expect(service.transcribe(input(audio, mimeType))).resolves.toEqual({
      ok: false,
      code: "unsupported_format",
    });
  });

  it("rejects a recording over the byte limit", async () => {
    const { service } = build();
    const audio = Buffer.alloc(25 * 1024 * 1024 + 1);

    await expect(service.transcribe(input(audio))).resolves.toEqual({
      ok: false,
      code: "too_large",
    });
  });

  it("rejects a recording that is too long", async () => {
    const { service } = build({ maxDurationMs: 1000 });

    await expect(service.transcribe(input(wav(2)))).resolves.toEqual({
      ok: false,
      code: "too_long",
    });
  });

  it("asks the provider and clears the audio", async () => {
    const { service, transcribe } = build();
    const audio = wav(1);
    const result = await service.transcribe(input(audio));

    expect(result).toEqual({ ok: true, text: "hi" });
    expect(transcribe).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "openrouter",
        apiKey: "key",
        model: "m",
      }),
    );
    expect(audio.every((byte) => byte === 0)).toBe(true);
  });

  it("passes on a provider failure", async () => {
    const { service, transcribe } = build();
    transcribe.mockResolvedValue({ ok: false, code: "provider_failed" });

    await expect(service.transcribe(input(wav(1)))).resolves.toEqual({
      ok: false,
      code: "provider_failed",
    });
  });
});

describe("SpeechRecognitionService.transcribe credentials", () => {
  it("is not configured without a connection", async () => {
    const { service } = build({ entry: model(null) });

    await expect(service.transcribe(input(wav(1)))).resolves.toEqual({
      ok: false,
      code: "not_configured",
    });
  });

  it("is not configured for another provider", async () => {
    const { service } = build({ entry: model("other") });

    await expect(service.transcribe(input(wav(1)))).resolves.toEqual({
      ok: false,
      code: "not_configured",
    });
  });

  it("is not configured without a stored key", async () => {
    const { service } = build({ secret: null });

    await expect(service.transcribe(input(wav(1)))).resolves.toEqual({
      ok: false,
      code: "not_configured",
    });
  });

  it("is not configured when the key does not decrypt", async () => {
    const { service } = build({
      decrypt: () => {
        throw new Error("bad");
      },
    });

    await expect(service.transcribe(input(wav(1)))).resolves.toEqual({
      ok: false,
      code: "not_configured",
    });
  });
});

describe("SpeechRecognitionService.transcribe simulation", () => {
  it.each(["provider_failed", "provider_unreachable"])(
    "simulates %s",
    async (scenario) => {
      const { service, transcribe } = build({ scenario });

      await expect(service.transcribe(input(wav(1)))).resolves.toEqual({
        ok: false,
        code: scenario,
      });
      expect(transcribe).not.toHaveBeenCalled();
    },
  );

  it("simulates a successful recognition", async () => {
    const { service } = build({ scenario: "ok" });
    const audio = wav(1);
    const length = audio.length;
    const result = await service.transcribe(input(audio));

    expect(result).toEqual({
      ok: true,
      text: `Simulierte Spracherkennung: ${length} Bytes empfangen.`,
    });
  });

  it("waits in the slow simulation", async () => {
    const { service } = build({ scenario: "slow" });
    const result = await service.transcribe(input(wav(1)));

    expect(wait).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
  });
});

beforeEach(() => {
  vi.clearAllMocks();
});
