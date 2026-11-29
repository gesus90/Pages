import { Readable } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";

import { ConversationProviderTranscriber } from "./ConversationProviderTranscriber";
import { createConversationTranscriber } from "./ConversationTranscriber";

import type { ConversationTranscriptionInput } from "./ConversationTranscriber";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));
vi.mock("node:timers/promises", () => ({
  setTimeout: vi.fn(() => Promise.resolve()),
}));
vi.mock("./ConversationProviderTranscriber", () => ({
  ConversationProviderTranscriber: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
});

function audio(open: () => Readable): ConversationTranscriptionInput {
  return { open, mimeType: "audio/wav", sizeBytes: 3 };
}

const SIMULATED = { PAGES_STT_SIMULATION: "1" };

it("fails at once without a speech model or endpoint", async () => {
  const none = createConversationTranscriber({ environment: {} });
  expect(await none.transcribe(audio(() => Readable.from([])))).toEqual({
    ok: false,
  });
  const modelOnly = createConversationTranscriber({
    environment: {},
    speech: { model: "m" },
  });
  expect(await modelOnly.transcribe(audio(() => Readable.from([])))).toEqual({
    ok: false,
  });
  const urlOnly = createConversationTranscriber({
    environment: {},
    speech: { url: "http://x" },
  });
  expect(await urlOnly.transcribe(audio(() => Readable.from([])))).toEqual({
    ok: false,
  });
  expect(ConversationProviderTranscriber).not.toHaveBeenCalled();
});

it("uses the provider of the server setting", () => {
  createConversationTranscriber({
    environment: {},
    speech: { model: "m", url: "http://x", apiKeyFile: "/key" },
  });
  createConversationTranscriber({
    environment: {},
    speech: { model: "m", url: "http://x" },
  });
  expect(ConversationProviderTranscriber).toHaveBeenNthCalledWith(1, {
    model: "m",
    url: "http://x",
    apiKeyFile: "/key",
  });
  expect(ConversationProviderTranscriber).toHaveBeenNthCalledWith(2, {
    model: "m",
    url: "http://x",
    apiKeyFile: null,
  });
});

it("reads the process environment by default", () => {
  vi.stubEnv("PAGES_STT_SIMULATION", "");
  expect(() => createConversationTranscriber()).not.toThrow();
  vi.unstubAllEnvs();
});

it("ignores the simulation in production and says so", () => {
  createConversationTranscriber({
    environment: { ...SIMULATED, NODE_ENV: "production" },
    speech: { model: "m", url: "http://x" },
  });
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      event: "conversation.transcription.simulation_ignored",
    }),
  );
  expect(ConversationProviderTranscriber).toHaveBeenCalledOnce();
});

it("counts the bytes in the simulated recognition", async () => {
  const transcriber = createConversationTranscriber({ environment: SIMULATED });
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      event: "conversation.transcription.simulation_active",
      metadata: { scenario: "ok" },
    }),
  );
  const outcome = await transcriber.transcribe(
    audio(() => Readable.from([Buffer.from("abc"), "dé"])),
  );
  expect(outcome).toEqual({
    ok: true,
    text: "Simulierte Spracherkennung: 6 Bytes empfangen.",
  });
});

it("plays the failing scenario and falls back to ok for an unknown one", async () => {
  const failing = createConversationTranscriber({
    environment: {
      ...SIMULATED,
      PAGES_STT_SIMULATION_SCENARIO: "provider_failed",
    },
  });
  expect(await failing.transcribe(audio(() => Readable.from([])))).toEqual({
    ok: false,
  });
  const unknown = createConversationTranscriber({
    environment: { ...SIMULATED, PAGES_STT_SIMULATION_SCENARIO: "other" },
  });
  expect(
    await unknown.transcribe(audio(() => Readable.from([]))),
  ).toMatchObject({ ok: true });
});

it("waits in the slow scenario", async () => {
  const slow = createConversationTranscriber({
    environment: { ...SIMULATED, PAGES_STT_SIMULATION_SCENARIO: "slow" },
  });
  const outcome = await slow.transcribe(
    audio(() => Readable.from([Buffer.from("a")])),
  );
  expect(wait).toHaveBeenCalledWith(8_000);
  expect(outcome).toEqual({
    ok: true,
    text: "Simulierte Spracherkennung: 1 Bytes empfangen.",
  });
});

it("logs and fails when the audio cannot be read", async () => {
  const transcriber = createConversationTranscriber({ environment: SIMULATED });
  const broken = new Readable({
    read() {
      this.destroy(new Error("unreadable"));
    },
  });
  expect(await transcriber.transcribe(audio(() => broken))).toEqual({
    ok: false,
  });
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({ event: "conversation.transcription.failed" }),
  );
});
