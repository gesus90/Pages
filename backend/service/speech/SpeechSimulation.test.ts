import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));

import { logEvent } from "@/backend/logging/Logger";

import {
  currentSpeechSimulationMode,
  readSpeechSimulationMode,
  simulatedSpeechText,
} from "./SpeechSimulation";

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(logEvent).mockClear();
});

describe("readSpeechSimulationMode", () => {
  it("stays inactive without the switch", () => {
    expect(readSpeechSimulationMode({})).toEqual({
      isActive: false,
      scenario: "ok",
    });
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("ignores the switch in production and logs it", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(
      readSpeechSimulationMode({
        PAGES_STT_SIMULATION: "1",
        NODE_ENV: "production",
      }).isActive,
    ).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "speech.simulation.ignored" }),
    );
  });

  it("activates a known scenario and falls back to ok for an unknown one", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);

    expect(
      readSpeechSimulationMode({
        PAGES_STT_SIMULATION: "1",
        PAGES_STT_SIMULATION_SCENARIO: "slow",
      }),
    ).toEqual({ isActive: true, scenario: "slow" });
    expect(
      readSpeechSimulationMode({
        PAGES_STT_SIMULATION: "1",
        PAGES_STT_SIMULATION_SCENARIO: "nonsense",
      }).scenario,
    ).toBe("ok");
    expect(info).toHaveBeenCalledTimes(2);
  });
});

describe("currentSpeechSimulationMode", () => {
  it("reads once and returns the same mode", () => {
    expect(currentSpeechSimulationMode()).toBe(currentSpeechSimulationMode());
  });
});

describe("simulatedSpeechText", () => {
  it("names the received bytes", () => {
    expect(simulatedSpeechText(12)).toContain("12 Bytes");
  });
});
