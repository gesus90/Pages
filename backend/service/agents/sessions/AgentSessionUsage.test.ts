import { describe, expect, it } from "vitest";

import {
  ACP_USAGE_CAPABILITIES,
  attemptUsageEstimate,
  claudeAttemptUsage,
  claudeNodeUsage,
  keepReportedContext,
  readContextUsage,
  readTurnTokens,
  sumTurnUsage,
  UNKNOWN_CONTEXT,
  withCatalogContextWindow,
  withTurnUsage,
} from "./AgentSessionUsage";

import type { AgentSessionTurnUsage } from "@/definition/AgentSessionJournal";
import type { AcpUsageCapability } from "./AgentSessionUsage";
import type { TurnValuation } from "./AgentSessionUsage";

function turnOf(
  overrides: Partial<AgentSessionTurnUsage> = {},
): AgentSessionTurnUsage {
  return {
    attemptId: "attempt-1",
    turn: 1,
    provider: "claude_code",
    model: null,
    reportedAt: "2026-01-01T00:00:00.000Z",
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 2,
    cacheWriteTokens: 1,
    totalTokens: 18,
    inputIncludesCache: false,
    isPartial: false,
    ...overrides,
  };
}

describe("readContextUsage", () => {
  it("computes the share in percent from used and size", () => {
    expect(
      readContextUsage({ used: 250, size: 1000 }, "t", "codex_cli"),
    ).toEqual({
      contextUsed: 250,
      contextLimit: 1000,
      percent: 25,
      source: "acp_usage_update",
      reportedAt: "t",
    });
  });

  it("treats zero used of Claude Code as unmeasured and a zero size as unknown", () => {
    const claude = readContextUsage({ used: 0, size: 100 }, "t", "claude_code");
    const codex = readContextUsage({ used: 0, size: 0 }, "t", "codex_cli");

    expect(claude).toMatchObject({
      contextUsed: null,
      contextLimit: 100,
      percent: null,
    });
    expect(codex).toMatchObject({ contextUsed: 0, contextLimit: null });
  });

  it("has no source when nothing is known", () => {
    const context = readContextUsage(
      { used: -1, size: 1.5 },
      "t",
      "claude_code",
    );

    expect(context).toMatchObject({
      contextUsed: null,
      contextLimit: null,
      source: null,
    });
  });
});

describe("keepReportedContext", () => {
  const stored = {
    contextUsed: 100,
    contextLimit: 1000,
    percent: 10,
    source: "acp_usage_update" as const,
    reportedAt: "old",
  };

  it("keeps the stored occupancy when the report names nothing", () => {
    expect(keepReportedContext(stored, UNKNOWN_CONTEXT)).toBe(stored);
  });

  it("takes a complete report as it is", () => {
    const reported = { ...stored, contextUsed: 300, reportedAt: "new" };

    expect(keepReportedContext(stored, reported)).toBe(reported);
  });

  it("fills a missing used value from the stored one", () => {
    const reported = {
      ...stored,
      contextUsed: null,
      contextLimit: 2000,
      percent: null,
      reportedAt: "new",
    };

    expect(keepReportedContext(stored, reported)).toEqual({
      ...reported,
      contextUsed: 100,
      percent: 5,
      reportedAt: "old",
    });
  });

  it("fills a missing limit from the stored one and stamps the new report", () => {
    const reported = {
      ...stored,
      contextUsed: 500,
      contextLimit: null,
      percent: null,
      reportedAt: "new",
    };

    expect(keepReportedContext(stored, reported)).toMatchObject({
      contextUsed: 500,
      contextLimit: 1000,
      percent: 50,
      reportedAt: "new",
    });
  });

  it("has no percent while a value stays unknown", () => {
    const reported = {
      ...UNKNOWN_CONTEXT,
      contextUsed: 5,
      source: "acp_usage_update" as const,
      reportedAt: "new",
    };

    expect(keepReportedContext(UNKNOWN_CONTEXT, reported).percent).toBeNull();
  });
});

describe("withCatalogContextWindow", () => {
  const context = { ...UNKNOWN_CONTEXT, contextUsed: 50 };

  it("fills the window of the catalog model", () => {
    expect(withCatalogContextWindow(context, 200)).toMatchObject({
      contextLimit: 200,
      percent: 25,
    });
  });

  it("has no percent without a used value", () => {
    expect(withCatalogContextWindow(UNKNOWN_CONTEXT, 200).percent).toBeNull();
  });

  it("keeps the reported window and ignores a missing or empty catalog window", () => {
    const reported = { ...context, contextLimit: 10 };

    expect(withCatalogContextWindow(reported, 200)).toBe(reported);
    expect(withCatalogContextWindow(context, null)).toBe(context);
    expect(withCatalogContextWindow(context, 0)).toBe(context);
  });
});

describe("readTurnTokens", () => {
  const perPrompt: AcpUsageCapability = {
    counting: "per_prompt",
    inputIncludesCache: false,
    isPartial: false,
  };
  const sessionTotal: AcpUsageCapability = {
    counting: "session_total",
    inputIncludesCache: true,
    isPartial: true,
  };
  const invalid = { inputTokens: -1, outputTokens: 1.5, totalTokens: -2 };
  const first = {
    inputTokens: 10,
    outputTokens: 4,
    totalTokens: 14,
    cachedReadTokens: 3,
  };

  it("knows the counting of every provider", () => {
    expect(ACP_USAGE_CAPABILITIES.claude_code.counting).toBe("per_prompt");
  });

  it("returns nothing without a report or without a valid count", () => {
    expect(readTurnTokens(perPrompt, null, null)).toBeNull();
    expect(readTurnTokens(perPrompt, invalid, null)).toBeNull();
  });

  it("reads a per-prompt report as it is", () => {
    expect(readTurnTokens(perPrompt, first, first)).toEqual({
      isReset: false,
      tokens: {
        inputTokens: 10,
        outputTokens: 4,
        cacheReadTokens: 3,
        cacheWriteTokens: null,
        totalTokens: 14,
        inputIncludesCache: false,
        isPartial: false,
      },
    });
  });

  it("counts a session total on its own without an earlier report", () => {
    expect(readTurnTokens(sessionTotal, first, null)).toMatchObject({
      isReset: false,
      tokens: { inputTokens: 10, inputIncludesCache: true, isPartial: true },
    });
  });

  it("takes the difference to the earlier report of a session total", () => {
    const next = {
      inputTokens: 25,
      outputTokens: 9,
      totalTokens: 34,
      cachedWriteTokens: 6,
    };

    expect(readTurnTokens(sessionTotal, next, first)).toMatchObject({
      isReset: false,
      tokens: {
        inputTokens: 15,
        outputTokens: 5,
        cacheReadTokens: null,
        cacheWriteTokens: 6,
        totalTokens: 20,
      },
    });
  });

  it("counts a decreased session total as a new start", () => {
    const lower = { inputTokens: 2, outputTokens: 1, totalTokens: 3 };

    expect(readTurnTokens(sessionTotal, lower, first)).toMatchObject({
      isReset: true,
      tokens: { inputTokens: 2, totalTokens: 3 },
    });
  });

  it("does not call a total a reset when only unknown counts differ", () => {
    const unknownBefore = { ...invalid, inputTokens: 5 };

    expect(readTurnTokens(sessionTotal, first, unknownBefore)?.isReset).toBe(
      false,
    );
    expect(
      readTurnTokens(sessionTotal, { ...first, outputTokens: -1 }, first)
        ?.isReset,
    ).toBe(false);
  });
});

describe("withTurnUsage", () => {
  it("replaces a repeated report and sorts by attempt and turn", () => {
    const a2 = turnOf({ attemptId: "a", turn: 2 });
    const b1 = turnOf({ attemptId: "b", turn: 1 });
    const a1 = turnOf({ attemptId: "a", turn: 1, inputTokens: 1 });
    const a1Again = turnOf({ attemptId: "a", turn: 1, inputTokens: 99 });

    const turns = withTurnUsage(withTurnUsage([b1, a2, a1], a1Again), b1);

    expect(turns).toEqual([a1Again, a2, b1]);
  });
});

describe("sumTurnUsage", () => {
  it("sums per provider and counts a repeated turn once", () => {
    const totals = sumTurnUsage([
      turnOf({ turn: 1, model: "m1" }),
      turnOf({ turn: 1, model: "m1" }),
      turnOf({ turn: 2, model: "m2" }),
      turnOf({ turn: 3, model: null }),
      turnOf({
        attemptId: "attempt-2",
        provider: "codex_cli",
        inputIncludesCache: null,
      }),
    ]);

    expect(totals).toHaveLength(2);
    expect(totals[0]).toMatchObject({
      provider: "claude_code",
      turns: 3,
      models: ["m1", "m2"],
      inputTokens: 30,
      totalTokens: 54,
      inputIncludesCache: false,
      isPartial: false,
    });
    expect(totals[0]).not.toHaveProperty("reasoningTokens");
    expect(totals[0]).not.toHaveProperty("costAmount");
    expect(totals[1]).toMatchObject({
      provider: "codex_cli",
      inputIncludesCache: null,
    });
  });

  it("has no sum for a count no turn reports", () => {
    const totals = sumTurnUsage([turnOf({ cacheWriteTokens: null })]);

    expect(totals[0]).toMatchObject({
      cacheWriteTokens: null,
      isPartial: false,
    });
  });

  it("marks a sum with a missing count or a partial turn as partial", () => {
    const missing = sumTurnUsage([
      turnOf({ turn: 1 }),
      turnOf({ turn: 2, cacheReadTokens: null }),
    ]);
    const partial = sumTurnUsage([turnOf({ isPartial: true })]);

    expect(missing[0]).toMatchObject({ cacheReadTokens: 2, isPartial: true });
    expect(partial[0]?.isPartial).toBe(true);
  });

  it("leaves the cache counting open when the turns disagree", () => {
    const totals = sumTurnUsage([
      turnOf({ turn: 1, inputIncludesCache: true }),
      turnOf({ turn: 2, inputIncludesCache: false }),
    ]);

    expect(totals[0]?.inputIncludesCache).toBeNull();
  });

  it("sums reasoning tokens when any turn reports them", () => {
    const totals = sumTurnUsage([
      turnOf({ turn: 1, reasoningTokens: 7 }),
      turnOf({ turn: 2, reasoningTokens: null }),
      turnOf({ turn: 3 }),
    ]);

    expect(totals[0]).toMatchObject({ reasoningTokens: 7 });
  });

  it("sums known costs", () => {
    const totals = sumTurnUsage([
      turnOf({ turn: 1, costState: "known", costAmount: 1.5 }),
      turnOf({ turn: 2, costState: "free", costAmount: null }),
    ]);

    expect(totals[0]).toMatchObject({ costAmount: 1.5, costState: "known" });
  });

  it("calls a sum of free turns free", () => {
    const totals = sumTurnUsage([
      turnOf({ turn: 1, costState: "free", costAmount: 0 }),
    ]);

    expect(totals[0]).toMatchObject({ costAmount: 0, costState: "free" });
  });

  it("has no amount once a priced turn is unknown", () => {
    const totals = sumTurnUsage([
      turnOf({ turn: 1, costState: "known", costAmount: 1 }),
      turnOf({ turn: 2, costState: "unknown", costAmount: null }),
    ]);

    expect(totals[0]).toMatchObject({ costAmount: null, costState: "unknown" });
  });

  it("returns no sums without turns", () => {
    expect(sumTurnUsage([])).toEqual([]);
  });
});

describe("attemptUsageEstimate", () => {
  const valuation = (
    overrides: Partial<TurnValuation> = {},
  ): TurnValuation => ({
    amountUsd: 1,
    missing: "price",
    priceAsOf: ["2026-01-01"],
    priceModels: ["anthropic/x"],
    ...overrides,
  });

  it("reports an attempt without turns as a gap", () => {
    expect(attemptUsageEstimate([], () => valuation())).toMatchObject({
      inputTokens: null,
      inputIncludesCache: null,
      isPartial: true,
      turns: 0,
      amountUsd: null,
      isAmountPartial: false,
      gaps: ["attempt"],
    });
  });

  it("sums the stored amounts and deduplicates prices", () => {
    const estimate = attemptUsageEstimate(
      [turnOf({ turn: 1 }), turnOf({ turn: 2 })],
      () => valuation({ amountUsd: 0.5 }),
    );

    expect(estimate).toMatchObject({
      inputTokens: 20,
      isPartial: false,
      turns: 2,
      amountUsd: 1,
      isAmountPartial: false,
      priceAsOf: ["2026-01-01"],
      priceModels: ["anthropic/x"],
      gaps: [],
    });
  });

  it("counts an amount that disappears after the gap check as zero", () => {
    let reads = 0;
    const flickering: TurnValuation = {
      get amountUsd() {
        reads += 1;
        return reads === 1 ? 1 : null;
      },
      missing: "price",
      priceAsOf: [],
      priceModels: [],
    };

    expect(attemptUsageEstimate([turnOf()], () => flickering).amountUsd).toBe(
      0,
    );
  });

  it("marks the amount as partial while a turn is partial", () => {
    const estimate = attemptUsageEstimate([turnOf({ isPartial: true })], () =>
      valuation(),
    );

    expect(estimate).toMatchObject({ amountUsd: 1, isAmountPartial: true });
  });

  it("names the gap of a turn without tokens or without a valuation", () => {
    const estimate = attemptUsageEstimate(
      [
        turnOf({ turn: 1, outputTokens: null }),
        turnOf({ turn: 2 }),
        turnOf({ turn: 3, inputTokens: null }),
      ],
      (turn) => valuation({ amountUsd: turn.turn === 2 ? null : 1 }),
    );

    expect(estimate.amountUsd).toBeNull();
    expect(estimate.isPartial).toBe(true);
    expect(estimate.gaps).toEqual(["tokens", "price"]);
  });
});

describe("claudeAttemptUsage", () => {
  it("values the Claude turns of one attempt by their frozen prices", () => {
    const price = {
      modelId: "anthropic/claude-haiku-5-5",
      fetchedAt: "2026-02-01",
      prompt: "1",
      completion: "2",
      cacheRead: "3",
      cacheWrite: "4",
    };
    const model = {
      model: "claude-haiku-5-5",
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 1,
      cacheWriteTokens: 1,
    };
    const priced = turnOf({
      claudeAccounting: {
        sessionId: "s",
        subscription: true,
        costUsd: 0.25,
        models: [
          { ...model, price },
          { ...model, model: "unpriced", price: null },
        ],
      },
    });

    const estimate = claudeAttemptUsage(
      [
        priced,
        turnOf({ turn: 2 }),
        turnOf({ attemptId: "other", turn: 3 }),
        turnOf({ provider: "codex_cli", turn: 4 }),
      ],
      "attempt-1",
    );

    expect(estimate).toMatchObject({
      turns: 2,
      amountUsd: null,
      priceAsOf: ["2026-02-01"],
      priceModels: ["anthropic/claude-haiku-5-5"],
      gaps: ["price"],
    });
    expect(claudeAttemptUsage([priced], "attempt-1").amountUsd).toBe(0.25);
  });
});

describe("claudeNodeUsage", () => {
  it("sums the turns of the node attempts", () => {
    const usage = claudeNodeUsage(
      [turnOf(), turnOf({ attemptId: "other" })],
      new Set(["attempt-1"]),
    );

    expect(usage).toMatchObject({ inputTokens: 10, isIncomplete: false });
  });

  it("is incomplete while an attempt has no stored turn", () => {
    const usage = claudeNodeUsage(
      [turnOf()],
      new Set(["attempt-1", "attempt-2"]),
    );

    expect(usage.isIncomplete).toBe(true);
  });

  it("stays incomplete when the summary already is", () => {
    expect(
      claudeNodeUsage([turnOf({ isPartial: true })], new Set(["attempt-1"]))
        .isIncomplete,
    ).toBe(true);
  });
});
