import { describe, expect, it } from "vitest";

import {
  isNamedFreeModel,
  isSubscriptionModel,
  nativeOpenCodePrice,
  openCodeAttemptUsage,
  sumOpenCodeUsage,
} from "./OpenCodeUsage";

import type { OpenCodeMessageUsage } from "@/backend/agents/cli/OpenCodeSessionUsage";
import type { OpenCodeMessagePrice } from "./OpenRouterPriceCatalog";
import type { StoredOpenCodeUsage } from "./OpenCodeUsage";

const NATIVE: OpenCodeMessagePrice = {
  amount: 0.5,
  state: "native",
  priceAsOf: null,
};

function stored(
  overrides: Partial<StoredOpenCodeUsage> = {},
): StoredOpenCodeUsage {
  return {
    id: "message-1",
    sessionId: "session-1",
    model: "openrouter/a/b",
    inputTokens: 10,
    outputTokens: 20,
    reasoningTokens: 5,
    cacheReadTokens: 2,
    cacheWriteTokens: 1,
    costUsd: 0.5,
    attemptId: "attempt-1",
    turn: 1,
    price: NATIVE,
    reportedAt: "2026-05-10T00:00:00.000Z",
    ...overrides,
  };
}

function reported(
  overrides: Partial<OpenCodeMessageUsage> = {},
): OpenCodeMessageUsage {
  return {
    id: "message-1",
    sessionId: "session-1",
    model: "openrouter/a/b",
    inputTokens: 1,
    outputTokens: 1,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.25,
    ...overrides,
  };
}

describe("isNamedFreeModel", () => {
  it.each([
    [null, false],
    ["opencode/big-pickle-free", true],
    ["opencode/paid", false],
    ["openrouter/x/y:free", true],
    ["openrouter/x/y", false],
    ["other/x-free", false],
  ])("%s -> %s", (model, expected) => {
    expect(isNamedFreeModel(model)).toBe(expected);
  });
});

describe("isSubscriptionModel", () => {
  it("recognizes only the Z.AI Coding Plan", () => {
    expect(isSubscriptionModel(null)).toBe(false);
    expect(isSubscriptionModel("zai-coding-plan/glm-5.1")).toBe(true);
    expect(isSubscriptionModel("openrouter/a/b")).toBe(false);
  });
});

describe("nativeOpenCodePrice", () => {
  it("is unknown without a reported cost", () => {
    expect(nativeOpenCodePrice(reported({ costUsd: null }))).toEqual({
      amount: null,
      state: "unknown",
      priceAsOf: null,
    });
  });

  it("confirms a zero for a model named free", () => {
    expect(
      nativeOpenCodePrice(
        reported({ costUsd: 0, model: "opencode/big-pickle-free" }),
      ).state,
    ).toBe("free");
  });

  it("keeps any other cost as the provider amount", () => {
    expect(nativeOpenCodePrice(reported({ costUsd: 0 }))).toEqual({
      amount: 0,
      state: "native",
      priceAsOf: null,
    });
    expect(nativeOpenCodePrice(reported())).toEqual({
      amount: 0.25,
      state: "native",
      priceAsOf: null,
    });
  });
});

describe("sumOpenCodeUsage", () => {
  it("sums counts and amounts of complete messages", () => {
    const total = sumOpenCodeUsage(
      [
        stored(),
        stored({
          id: "message-2",
          price: {
            amount: 1,
            state: "catalog",
            priceAsOf: "2026-05-10T00:00:00.000Z",
          },
        }),
        stored({
          id: "message-3",
          price: {
            amount: 1,
            state: "catalog",
            priceAsOf: "2026-05-10T00:00:00.000Z",
          },
        }),
      ],
      new Set(["attempt-1"]),
    );
    expect(total).toEqual({
      messages: 3,
      inputTokens: 30,
      outputTokens: 60,
      reasoningTokens: 15,
      cacheReadTokens: 6,
      cacheWriteTokens: 3,
      costUsd: 2.5,
      costState: "known",
      isIncomplete: false,
      priceAsOf: ["2026-05-10T00:00:00.000Z"],
    });
  });

  it("is incomplete and unknown without messages", () => {
    const total = sumOpenCodeUsage([]);
    expect(total.isIncomplete).toBe(true);
    expect(total.inputTokens).toBeNull();
    expect(total.costUsd).toBeNull();
    expect(total.costState).toBe("unknown");
  });

  it("is incomplete for an expected attempt without a message", () => {
    expect(
      sumOpenCodeUsage([stored()], new Set(["attempt-2"])).isIncomplete,
    ).toBe(true);
  });

  it("is incomplete for a message with a missing count", () => {
    const total = sumOpenCodeUsage([
      stored({ cacheWriteTokens: null }),
      stored({ id: "message-2" }),
    ]);
    expect(total.isIncomplete).toBe(true);
    expect(total.cacheWriteTokens).toBe(1);
  });

  it("has no cost when a message has no amount or a native zero", () => {
    const unknown = {
      amount: null,
      state: "unknown",
      priceAsOf: null,
    } as const;
    expect(
      sumOpenCodeUsage([stored(), stored({ id: "m2", price: unknown })])
        .costUsd,
    ).toBeNull();
    const zero = { amount: 0, state: "native", priceAsOf: null } as const;
    expect(sumOpenCodeUsage([stored({ price: zero })]).costState).toBe(
      "unknown",
    );
  });

  it("is free when every message is confirmed free", () => {
    const free = { amount: 0, state: "free", priceAsOf: null } as const;
    const total = sumOpenCodeUsage([stored({ price: free })]);
    expect(total.costUsd).toBe(0);
    expect(total.costState).toBe("free");
  });
});

describe("openCodeAttemptUsage", () => {
  it("sums the attempt only and prices it by source", () => {
    const usage = openCodeAttemptUsage(
      [
        stored(),
        stored({
          id: "message-2",
          turn: 2,
          model: null,
          price: { amount: 1, state: "catalog", priceAsOf: "2026-05-10" },
        }),
        stored({ id: "other", attemptId: "attempt-2" }),
      ],
      "attempt-1",
      false,
    );
    expect(usage).toMatchObject({
      inputTokens: 20,
      outputTokens: 50,
      reasoningTokens: 10,
      cacheReadTokens: 4,
      cacheWriteTokens: 2,
      totalTokens: 76,
      inputIncludesCache: false,
      isPartial: false,
      turns: 2,
      amountUsd: 1.5,
      isAmountPartial: false,
      amountSource: "mixed",
      priceAsOf: ["2026-05-10"],
      priceModels: ["openrouter/a/b"],
      gaps: [],
    });
  });

  it("marks a running attempt as partial and names a single source", () => {
    const usage = openCodeAttemptUsage([stored()], "attempt-1", true);
    expect(usage.isPartial).toBe(true);
    expect(usage.isAmountPartial).toBe(true);
    expect(usage.amountSource).toBe("provider");
  });

  it("names the free source", () => {
    const free = { amount: 0, state: "free", priceAsOf: null } as const;
    expect(
      openCodeAttemptUsage([stored({ price: free })], "attempt-1", false)
        .amountSource,
    ).toBe("free");
  });

  it("leaves a message of unknown state out of the source", () => {
    const odd = { amount: 1, state: "unknown", priceAsOf: null } as const;
    expect(
      openCodeAttemptUsage(
        [stored({ price: odd }), stored({ id: "m2" })],
        "attempt-1",
        false,
      ).amountSource,
    ).toBe("provider");
  });

  it("names the attempt gap without messages", () => {
    const usage = openCodeAttemptUsage([], "attempt-1", false);
    expect(usage.gaps).toEqual(["attempt"]);
    expect(usage.amountUsd).toBeNull();
    expect(usage.totalTokens).toBeNull();
    expect(usage.outputTokens).toBeNull();
    expect(usage).not.toHaveProperty("amountSource");
  });

  it("names token, price and subscription gaps", () => {
    const unknown = {
      amount: null,
      state: "unknown",
      priceAsOf: null,
    } as const;
    const usage = openCodeAttemptUsage(
      [
        stored({ inputTokens: null }),
        stored({ id: "m2", outputTokens: null }),
        stored({ id: "m3", price: unknown }),
        stored({ id: "m4", price: unknown, model: "zai-coding-plan/glm" }),
      ],
      "attempt-1",
      false,
    );
    expect(usage.gaps).toEqual(["tokens", "price", "subscription"]);
    expect(usage.amountUsd).toBeNull();
    expect(usage.isPartial).toBe(true);
    expect(usage.isAmountPartial).toBe(false);
    expect(usage.totalTokens).not.toBeNull();
  });
});

describe("openCodeAttemptUsage, part 2", () => {
  it("keeps the input open when no message reported it", () => {
    const usage = openCodeAttemptUsage(
      [stored({ inputTokens: null, reasoningTokens: null })],
      "attempt-1",
      false,
    );
    expect(usage.inputTokens).toBeNull();
    expect(usage.totalTokens).toBeNull();
    expect(usage.outputTokens).toBe(20);
  });

  it("counts a missing cache as zero in the total", () => {
    const usage = openCodeAttemptUsage(
      [stored({ cacheReadTokens: null, cacheWriteTokens: null })],
      "attempt-1",
      false,
    );
    expect(usage.totalTokens).toBe(35);
  });
});
