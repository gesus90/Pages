import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readFile: vi.fn(),
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({ readFile: mocks.readFile }));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logCaughtError,
  logEvent: mocks.logEvent,
}));

import {
  currentQuotaSimulation,
  QUOTA_SIMULATION_KEY_PREFIX,
  QUOTA_SIMULATION_MANAGEMENT_KEY_PREFIX,
  QuotaSimulation,
  readQuotaSimulation,
} from "@/backend/agents/simulation/QuotaSimulation";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";

const SIGNAL = new AbortController().signal;
const KEY = `${QUOTA_SIMULATION_KEY_PREFIX}c1`;
const MANAGEMENT_KEY = `${QUOTA_SIMULATION_MANAGEMENT_KEY_PREFIX}c1`;

function connection(
  overrides: Partial<AgentConnectionRecord> = {},
): AgentConnectionRecord {
  return {
    id: "c1",
    provider: "claude_code",
    cliLoggedInAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  } as unknown as AgentConnectionRecord;
}

function steer(rule: unknown): void {
  mocks.readFile.mockResolvedValue(
    JSON.stringify({ connections: { c1: rule } }),
  );
}

function abortedSignal(): AbortSignal {
  const controller = new AbortController();
  controller.abort();
  return controller.signal;
}

beforeEach(() => {
  mocks.readFile.mockRejectedValue(new Error("ENOENT"));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it("answers a Claude query with fixed figures without a steering file", async () => {
  const reading = await new QuotaSimulation(null).readClaudeUsage(
    connection(),
    SIGNAL,
  );
  expect(reading.plan).toBe("max");
  expect(reading.windows?.map((window) => window.kind)).toEqual([
    "five_hour",
    "seven_day",
  ]);
  expect(reading.windows?.[0]?.usedPercentage).toBe(48.5);
  expect(mocks.readFile).not.toHaveBeenCalled();
});

it("refuses a Claude query for another provider or before the login", async () => {
  const simulation = new QuotaSimulation(null);
  await expect(
    simulation.readClaudeUsage(connection({ provider: "codex_cli" }), SIGNAL),
  ).rejects.toMatchObject({ code: "provider_invalid" });
  await expect(
    simulation.readClaudeUsage(connection({ cliLoggedInAt: null }), SIGNAL),
  ).rejects.toMatchObject({ code: "cli_not_logged_in" });
});

it("applies the rule of the steering file to a Claude query", async () => {
  const simulation = new QuotaSimulation("/steer");
  steer({ mode: "ok", remainingPercent: 10 });
  const reading = await simulation.readClaudeUsage(connection(), SIGNAL);
  expect(reading.windows?.[0]?.usedPercentage).toBe(90);
  steer({ mode: "fail" });
  await expect(
    simulation.readClaudeUsage(connection(), SIGNAL),
  ).rejects.toMatchObject({ code: "provider_unavailable" });
  steer({ mode: "slow", delayMs: 1 });
  await expect(
    simulation.readClaudeUsage(connection(), SIGNAL),
  ).resolves.toMatchObject({ plan: "max" });
  steer({ mode: "slow" });
  await expect(
    simulation.readClaudeUsage(connection(), SIGNAL),
  ).resolves.toMatchObject({ plan: "max" });
});

it("ends a Claude query that was given up with check_timeout", async () => {
  await expect(
    new QuotaSimulation(null).readClaudeUsage(connection(), abortedSignal()),
  ).rejects.toMatchObject({ code: "check_timeout" });
});

it("answers an OpenRouter key query by the rule of its connection", async () => {
  const simulation = new QuotaSimulation("/steer");
  expect(await simulation.readUsage("other", SIGNAL)).toEqual({
    ok: false,
    errorCode: "provider_auth_failed",
  });
  expect(
    await simulation.readUsage(QUOTA_SIMULATION_KEY_PREFIX, SIGNAL),
  ).toEqual({ ok: false, errorCode: "provider_auth_failed" });
  mocks.readFile.mockRejectedValue(new Error("ENOENT"));
  expect(await simulation.readUsage(KEY, SIGNAL)).toEqual({
    ok: true,
    value: { usage: 37.5, limit: 100, remaining: 62.5, reset: "monthly" },
  });
  steer({ mode: "ok", remainingPercent: 20 });
  expect(await simulation.readUsage(KEY, SIGNAL)).toMatchObject({
    ok: true,
    value: { usage: 80, remaining: 20 },
  });
  steer({ mode: "fail" });
  expect(await simulation.readUsage(KEY, SIGNAL)).toEqual({
    ok: false,
    errorCode: "provider_unavailable",
  });
  expect(
    await new QuotaSimulation(null).readUsage(KEY, abortedSignal()),
  ).toEqual({ ok: false, errorCode: "check_timeout" });
});

it("answers an OpenRouter management key query by the rule of its connection", async () => {
  const simulation = new QuotaSimulation("/steer");
  expect(await simulation.readCredits("other", SIGNAL)).toEqual({
    ok: false,
    errorCode: "provider_auth_failed",
  });
  expect(await simulation.readCredits(MANAGEMENT_KEY, SIGNAL)).toEqual({
    ok: true,
    value: { purchased: 50, used: 12.5 },
  });
  steer({ mode: "fail" });
  expect(await simulation.readCredits(MANAGEMENT_KEY, SIGNAL)).toEqual({
    ok: false,
    errorCode: "provider_unavailable",
  });
  expect(
    await new QuotaSimulation(null).readCredits(
      MANAGEMENT_KEY,
      abortedSignal(),
    ),
  ).toEqual({ ok: false, errorCode: "check_timeout" });
});

it("falls back to the fixed figures for an unusable steering file", async () => {
  const simulation = new QuotaSimulation("/steer");
  mocks.readFile.mockResolvedValue("not json");
  expect(await simulation.readCredits(MANAGEMENT_KEY, SIGNAL)).toMatchObject({
    ok: true,
  });
  expect(mocks.logCaughtError).toHaveBeenCalledOnce();
  mocks.readFile.mockResolvedValue(JSON.stringify({ connections: {} }));
  expect(await simulation.readCredits(MANAGEMENT_KEY, SIGNAL)).toMatchObject({
    ok: true,
  });
  expect(mocks.logCaughtError).toHaveBeenCalledOnce();
});

it("stays off without the switch and ignores it in production", () => {
  expect(readQuotaSimulation({})).toBeNull();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(
    readQuotaSimulation({
      PAGES_QUOTA_SIMULATION: "1",
      NODE_ENV: "production",
    }),
  ).toBeNull();
  expect(warn).toHaveBeenCalledOnce();
});

it("starts the simulation with or without a steering file", async () => {
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  expect(readQuotaSimulation({ PAGES_QUOTA_SIMULATION: "1" })).toBeInstanceOf(
    QuotaSimulation,
  );
  const steered = readQuotaSimulation({
    PAGES_QUOTA_SIMULATION: "1",
    PAGES_QUOTA_SIMULATION_FILE: "/steer",
  });
  steer({ mode: "fail" });
  expect(await steered?.readUsage(KEY, SIGNAL)).toEqual({
    ok: false,
    errorCode: "provider_unavailable",
  });
  expect(info).toHaveBeenCalledTimes(2);
});

it("reads the process environment once", () => {
  vi.stubEnv("PAGES_QUOTA_SIMULATION", "");
  const first = currentQuotaSimulation();
  expect(first).toBeNull();
  vi.stubEnv("PAGES_QUOTA_SIMULATION", "1");
  expect(currentQuotaSimulation()).toBeNull();
});
