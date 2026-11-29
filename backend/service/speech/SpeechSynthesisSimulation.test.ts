import { afterEach, describe, expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";

import {
  SPEECH_SYNTHESIS_SIMULATION_VOICES,
  currentSpeechSynthesisSimulationMode,
  readSpeechSynthesisSimulationMode,
  simulatedSpeech,
} from "./SpeechSynthesisSimulation";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("readSpeechSynthesisSimulationMode", () => {
  it("stays inactive without the switch", () => {
    expect(readSpeechSynthesisSimulationMode({})).toEqual({
      isActive: false,
      scenario: "ok",
    });
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("ignores the switch in production and warns", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const mode = readSpeechSynthesisSimulationMode({
      PAGES_TTS_SIMULATION: "1",
      NODE_ENV: "production",
    });

    expect(mode.isActive).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("plays the named scenario and logs it", () => {
    const mode = readSpeechSynthesisSimulationMode({
      PAGES_TTS_SIMULATION: "1",
      PAGES_TTS_SIMULATION_SCENARIO: "no_voices",
    });

    expect(mode).toEqual({ isActive: true, scenario: "no_voices" });
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { kind: "no_voices" } }),
    );
  });

  it("falls back to ok for an unknown scenario", () => {
    const mode = readSpeechSynthesisSimulationMode({
      PAGES_TTS_SIMULATION: "1",
      PAGES_TTS_SIMULATION_SCENARIO: "unknown",
    });

    expect(mode).toEqual({ isActive: true, scenario: "ok" });
  });

  it("reads the process environment by default", () => {
    expect(readSpeechSynthesisSimulationMode().isActive).toBe(
      process.env.PAGES_TTS_SIMULATION === "1" &&
        process.env.NODE_ENV !== "production",
    );
  });
});

describe("currentSpeechSynthesisSimulationMode", () => {
  it("returns the same mode on every call", () => {
    expect(currentSpeechSynthesisSimulationMode()).toBe(
      currentSpeechSynthesisSimulationMode(),
    );
  });
});

describe("simulatedSpeech", () => {
  it("builds a mono WAV whose length follows text and speed", () => {
    const normal = simulatedSpeech({ text: "Hallo", voice: "Puck", speed: 1 });
    const fast = simulatedSpeech({ text: "Hallo", voice: "Puck", speed: 2 });

    expect(normal.toString("latin1", 0, 4)).toBe("RIFF");
    expect(normal.readUInt32LE(24)).toBe(24_000);
    expect(normal.length).toBeGreaterThan(fast.length);
  });

  it("changes the pitch with the voice", () => {
    const [first, second] = SPEECH_SYNTHESIS_SIMULATION_VOICES;
    const a = simulatedSpeech({ text: "Hallo Welt", voice: first, speed: 1 });
    const b = simulatedSpeech({ text: "Hallo Welt", voice: second, speed: 1 });

    expect(a.equals(b)).toBe(false);
  });

  it("handles an empty voice name", () => {
    expect(
      simulatedSpeech({ text: "a", voice: "", speed: 1 }).length,
    ).toBeGreaterThan(44);
  });

  it("counts a character without a code point as zero", () => {
    vi.spyOn(String.prototype, "codePointAt").mockReturnValue(undefined);

    expect(
      simulatedSpeech({ text: "a", voice: "Puck", speed: 1 }).length,
    ).toBeGreaterThan(44);
  });
});
