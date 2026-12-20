import { afterEach, describe, expect, it, vi } from "vitest";

import {
  currentAgentSimulationMode,
  readAgentSimulationMode,
} from "@/backend/agents/simulation/AgentSimulationMode";

const files = vi.hoisted(() => ({ readFileSync: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));
vi.mock("node:fs", () => ({ readFileSync: files.readFileSync }));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("readAgentSimulationMode", () => {
  it("stays inactive without the switch", () => {
    expect(readAgentSimulationMode({})).toEqual({
      isActive: false,
      scenario: "ok",
    });
  });

  it("ignores the switch in production", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(
      readAgentSimulationMode({
        PAGES_AGENT_SIMULATION: "1",
        NODE_ENV: "production",
      }),
    ).toEqual({ isActive: false, scenario: "ok" });
    expect(warn).toHaveBeenCalledOnce();
  });

  it("plays the named scenario, or ok for an unknown one", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    expect(
      readAgentSimulationMode({
        PAGES_AGENT_SIMULATION: "1",
        PAGES_AGENT_SIMULATION_SCENARIO: "slow",
      }),
    ).toEqual({ isActive: true, scenario: "slow" });
    expect(
      readAgentSimulationMode({
        PAGES_AGENT_SIMULATION: "1",
        PAGES_AGENT_SIMULATION_SCENARIO: "nonsense",
      }).scenario,
    ).toBe("ok");
    expect(
      readAgentSimulationMode({ PAGES_AGENT_SIMULATION: "1" }).scenario,
    ).toBe("ok");
    expect(info).toHaveBeenCalledTimes(3);
  });

  it("reads the scenario from the file on every access", () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const mode = readAgentSimulationMode({
      PAGES_AGENT_SIMULATION: "1",
      PAGES_AGENT_SIMULATION_SCENARIO: "slow",
      PAGES_AGENT_SIMULATION_SCENARIO_FILE: "/steer",
    });
    files.readFileSync.mockReturnValueOnce("  failed\n");
    expect(mode.isActive).toBe(true);
    expect(mode.scenario).toBe("failed");
    expect(files.readFileSync).toHaveBeenCalledWith("/steer", "utf8");
    files.readFileSync.mockReturnValueOnce("nonsense");
    expect(mode.scenario).toBe("slow");
  });

  it("falls back to the environment scenario without a readable file", () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const mode = readAgentSimulationMode({
      PAGES_AGENT_SIMULATION: "1",
      PAGES_AGENT_SIMULATION_SCENARIO: "slow",
      PAGES_AGENT_SIMULATION_SCENARIO_FILE: "/missing",
    });
    files.readFileSync.mockImplementationOnce(() => {
      throw new Error("ENOENT");
    });
    expect(mode.scenario).toBe("slow");
  });

  it("reads the process environment once", () => {
    vi.stubEnv("PAGES_AGENT_SIMULATION", "");
    const first = currentAgentSimulationMode();
    expect(first.isActive).toBe(false);
    expect(currentAgentSimulationMode()).toBe(first);
  });
});
