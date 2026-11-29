import { describe, expect, it } from "vitest";

import {
  codexHighWater,
  codexTokenCost,
  codexTokenDelta,
} from "./CodexUsageCalculation";

import type { CodexPrice, CodexTokenCounts } from "@/definition/CodexPlanUsage";

function counts(
  input: number | null,
  cache: number | null,
  output: number | null,
  reasoning: number | null,
): CodexTokenCounts {
  return {
    inputTokens: input,
    cacheReadTokens: cache,
    outputTokens: output,
    reasoningTokens: reasoning,
  };
}

const PRICE: CodexPrice = {
  modelId: "openai/model",
  catalogAt: "2026-01-01T00:00:00.000Z",
  prompt: 1,
  cache: 0.5,
  completion: 2,
  reasoning: 3,
};

describe("codexHighWater", () => {
  it("keeps the highest counter and the earlier value for unknown reports", () => {
    expect(
      codexHighWater(counts(10, null, 5, 1), counts(8, 4, null, 2)),
    ).toEqual(counts(10, 4, 5, 2));
  });

  it("keeps null when neither side reported a counter", () => {
    expect(
      codexHighWater(
        counts(null, null, null, null),
        counts(null, 0, null, null),
      ),
    ).toEqual(counts(null, 0, null, null));
  });
});

describe("codexTokenDelta", () => {
  it("returns only the growth and never a negative value", () => {
    expect(
      codexTokenDelta(counts(10, null, 5, 9), counts(15, 3, null, 2)),
    ).toEqual(counts(5, 3, null, 0));
  });
});

describe("codexTokenCost", () => {
  it("cannot price without a price or without input and output", () => {
    expect(codexTokenCost(counts(1, 0, 1, 0), null)).toBeNull();
    expect(codexTokenCost(counts(null, 0, 1, 0), PRICE)).toBeNull();
    expect(codexTokenCost(counts(1, 0, null, 0), PRICE)).toBeNull();
  });

  it("charges cache and reasoning at their own rates as subsets", () => {
    expect(codexTokenCost(counts(10, 4, 8, 3), PRICE)).toBe(
      6 * 1 + 4 * 0.5 + 5 * 2 + 3 * 3,
    );
  });

  it("caps the subsets and uses the base rate for missing breakdowns", () => {
    expect(codexTokenCost(counts(2, 9, 1, 9), PRICE)).toBe(2 * 0.5 + 1 * 3);
    expect(codexTokenCost(counts(2, null, 1, null), PRICE)).toBe(2 * 1 + 1 * 2);
  });
});
