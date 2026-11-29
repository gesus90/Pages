import { describe, expect, it, vi } from "vitest";

import { antigravityUsage } from "./AntigravityUsage";

import type { Mock } from "vitest";
import type { AgentSessionTurnUsage } from "@/definition/AgentSessionJournal";
import type { AgentSessionEstimate } from "@/definition/AgentSessionPricing";

function turn(
  overrides: Partial<AgentSessionTurnUsage> = {},
): AgentSessionTurnUsage {
  return {
    attemptId: "attempt-1",
    turn: 1,
    provider: "antigravity",
    model: "google/gemini",
    reportedAt: "2026-05-10T00:00:00.000Z",
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 15,
    inputIncludesCache: false,
    isPartial: false,
    ...overrides,
  };
}

function estimate(
  overrides: Partial<AgentSessionEstimate> = {},
): AgentSessionEstimate {
  return {
    amountUsd: 1,
    isPartial: false,
    modelId: "google/gemini",
    priceAsOf: "2026-05-10T00:00:00.000Z",
    gap: null,
    ...overrides,
  };
}

function catalogOf(...estimates: AgentSessionEstimate[]): {
  calculate: Mock<
    (usage: AgentSessionTurnUsage) => Promise<AgentSessionEstimate>
  >;
} {
  const calculate =
    vi.fn<(usage: AgentSessionTurnUsage) => Promise<AgentSessionEstimate>>();
  for (const entry of estimates) calculate.mockResolvedValueOnce(entry);
  calculate.mockResolvedValue(estimate());
  return { calculate };
}

describe("antigravityUsage", () => {
  it("totals attempt, step and run of priced turns", async () => {
    const catalog = catalogOf(
      estimate({ amountUsd: 1 }),
      estimate({ amountUsd: 2 }),
      estimate({ amountUsd: 4, modelId: "google/other", priceAsOf: null }),
    );
    const view = await antigravityUsage({
      turns: [
        turn(),
        turn({ turn: 2 }),
        turn({ attemptId: "attempt-2" }),
        turn({ attemptId: "foreign", provider: "codex_cli" }),
      ],
      attemptId: "attempt-1",
      stepAttempts: new Set(["attempt-1", "attempt-2"]),
      runAttempts: new Set(["attempt-1", "attempt-2"]),
      catalog,
    });
    expect(view.attempt).toMatchObject({
      turns: 2,
      inputTokens: 20,
      amountUsd: 3,
      isAmountPartial: false,
      isPartial: false,
      reasoningTokens: null,
      priceModels: ["google/gemini"],
      priceAsOf: ["2026-05-10T00:00:00.000Z"],
      gaps: [],
    });
    expect(view.step).toMatchObject({ turns: 3, amountUsd: 7 });
    expect(view.step.priceModels).toEqual(["google/gemini", "google/other"]);
    expect(view.run.turns).toBe(3);
    expect(catalog.calculate).toHaveBeenCalledTimes(3);
  });

  it("counts a stored turn once", async () => {
    const view = await antigravityUsage({
      turns: [turn(), turn()],
      attemptId: "attempt-1",
      stepAttempts: new Set(["attempt-1"]),
      runAttempts: new Set(["attempt-1"]),
      catalog: catalogOf(),
    });
    expect(view.attempt.turns).toBe(1);
  });

  it("falls back to the confirmed model of the attempt", async () => {
    const catalog = catalogOf();
    await antigravityUsage({
      turns: [
        turn({ model: null }),
        turn({ attemptId: "attempt-2", model: null }),
      ],
      attemptId: "attempt-1",
      stepAttempts: new Set(),
      runAttempts: new Set(),
      confirmedModels: new Map([["attempt-1", "google/confirmed"]]),
      catalog,
    });
    expect(catalog.calculate.mock.calls.map(([usage]) => usage.model)).toEqual([
      "google/confirmed",
      null,
    ]);
  });

  it("names the price gap without a catalogue", async () => {
    const view = await antigravityUsage({
      turns: [turn()],
      attemptId: "attempt-1",
      stepAttempts: new Set(["attempt-1"]),
      runAttempts: new Set(["attempt-1"]),
    });
    expect(view.attempt).toMatchObject({
      amountUsd: null,
      isAmountPartial: false,
      isPartial: true,
      gaps: ["price"],
      priceAsOf: [],
      priceModels: [],
    });
  });
});

describe("antigravityUsage, part 2", () => {
  it("names the attempt gap without turns or for an attempt that never reported", async () => {
    const view = await antigravityUsage({
      turns: [],
      attemptId: "attempt-1",
      stepAttempts: new Set(["attempt-1"]),
      runAttempts: new Set(["attempt-1", "attempt-2"]),
      catalog: catalogOf(),
    });
    expect(view.attempt).toMatchObject({
      turns: 0,
      isPartial: true,
      amountUsd: null,
      inputTokens: null,
      totalTokens: null,
      inputIncludesCache: null,
      gaps: ["attempt"],
    });
    const run = await antigravityUsage({
      turns: [turn()],
      attemptId: "attempt-1",
      stepAttempts: new Set(["attempt-1"]),
      runAttempts: new Set(["attempt-1", "attempt-2"]),
      catalog: catalogOf(),
    });
    expect(run.run.gaps).toEqual(["attempt"]);
    expect(run.run.amountUsd).toBeNull();
    expect(run.step.gaps).toEqual([]);
  });

  it("leaves no amount for a turn without an amount", async () => {
    const view = await antigravityUsage({
      turns: [turn(), turn({ turn: 2 })],
      attemptId: "attempt-1",
      stepAttempts: new Set(["attempt-1"]),
      runAttempts: new Set(["attempt-1"]),
      catalog: catalogOf(
        estimate({ amountUsd: null, gap: "model" }),
        estimate(),
      ),
    });
    expect(view.attempt).toMatchObject({ amountUsd: null, gaps: ["model"] });
  });

  it("marks an amount as partial for a partly priced or partly counted turn", async () => {
    const priced = await antigravityUsage({
      turns: [turn()],
      attemptId: "attempt-1",
      stepAttempts: new Set(),
      runAttempts: new Set(),
      catalog: catalogOf(estimate({ isPartial: true })),
    });
    expect(priced.attempt).toMatchObject({
      amountUsd: 1,
      isAmountPartial: true,
    });
    const counted = await antigravityUsage({
      turns: [turn({ isPartial: true })],
      attemptId: "attempt-1",
      stepAttempts: new Set(),
      runAttempts: new Set(),
      catalog: catalogOf(),
    });
    expect(counted.attempt).toMatchObject({
      amountUsd: 1,
      isAmountPartial: true,
      isPartial: true,
    });
  });
});
