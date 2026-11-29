import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  codexAttemptUsage,
  codexRunUsage,
  sumCodexUsage,
} from "./CodexRunUsage";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentSessionTurnUsage } from "@/definition/AgentSessionJournal";
import type { CodexPrice } from "@/definition/CodexPlanUsage";

interface FakeResult {
  readonly id: string;
  readonly session: {
    readonly runner: string;
    readonly attemptId: string;
  } | null;
}

const results = vi.hoisted(() => ({ list: [] as FakeResult[] }));

vi.mock("@/definition/AgentPlanLoopResults", () => ({
  allPlanRunResults: () => results.list,
}));
vi.mock("@/definition/AgentSessionJournal", () => ({
  sessionAttemptId: (record: { readonly attemptId: string }) =>
    record.attemptId,
}));

const PRICE: CodexPrice = {
  modelId: "openai/gpt",
  catalogAt: "2026-01-01T00:00:00.000Z",
  prompt: 1,
  completion: 2,
  cache: 1,
  reasoning: 2,
};

const RUN: AgentPlanRun = {
  id: "run",
  planId: "plan",
  planName: "Plan",
  planRevision: 1,
  userId: "user",
  startedAt: "2026-01-01T00:00:00.000Z",
  status: "running",
  stopRequested: false,
  steps: [],
};

function turn(
  overrides: Partial<AgentSessionTurnUsage> = {},
): AgentSessionTurnUsage {
  return {
    attemptId: "a1",
    turn: 1,
    provider: "codex_cli",
    model: "gpt",
    reportedAt: "2026-01-01T00:00:00.000Z",
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 2,
    cacheWriteTokens: null,
    reasoningTokens: 1,
    totalTokens: 15,
    inputIncludesCache: true,
    isPartial: false,
    accounting: { costUsd: 0.5, isSubscription: true, price: PRICE },
    ...overrides,
  };
}

describe("codexAttemptUsage", () => {
  it("values only the Codex turns of the attempt", () => {
    const estimate = codexAttemptUsage(
      [
        turn(),
        turn({ turn: 2 }),
        turn({ attemptId: "other" }),
        turn({ provider: "claude_code" }),
      ],
      "a1",
    );
    expect(estimate).toMatchObject({
      turns: 2,
      inputTokens: 20,
      amountUsd: 1,
      priceAsOf: [PRICE.catalogAt],
      priceModels: [PRICE.modelId],
      gaps: [],
    });
  });

  it("reports a missing model and a missing price as gaps", () => {
    expect(codexAttemptUsage([turn({ model: null })], "a1").gaps).toEqual([
      "model",
    ]);
    expect(
      codexAttemptUsage(
        [
          turn({
            accounting: { costUsd: null, isSubscription: true, price: null },
          }),
        ],
        "a1",
      ),
    ).toMatchObject({ amountUsd: null, gaps: ["price"], priceAsOf: [] });
    expect(
      codexAttemptUsage([turn({ accounting: undefined })], "a1").gaps,
    ).toEqual(["price"]);
  });

  it("reports the missing attempt without turns", () => {
    expect(codexAttemptUsage([], "a1").gaps).toEqual(["attempt"]);
  });
});

describe("sumCodexUsage", () => {
  it("is partial and empty without turns", () => {
    expect(sumCodexUsage([])).toEqual({
      inputTokens: null,
      cacheReadTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      costUsd: null,
      isSubscription: true,
      isPartial: true,
      isPriceUnknown: false,
    });
  });

  it("adds counters and costs and skips unknown values", () => {
    const sum = sumCodexUsage([
      turn(),
      turn({
        cacheReadTokens: null,
        reasoningTokens: undefined,
        accounting: { costUsd: null, isSubscription: true, price: PRICE },
      }),
    ]);
    expect(sum).toMatchObject({
      inputTokens: 20,
      cacheReadTokens: 2,
      outputTokens: 10,
      reasoningTokens: 1,
      costUsd: 0.5,
      isPartial: false,
      isPriceUnknown: false,
    });
  });

  it("marks partial turns, missing counts and a missing attempt", () => {
    expect(sumCodexUsage([turn({ isPartial: true })]).isPartial).toBe(true);
    expect(sumCodexUsage([turn({ inputTokens: null })]).isPartial).toBe(true);
    expect(sumCodexUsage([turn({ outputTokens: null })]).isPartial).toBe(true);
    expect(sumCodexUsage([turn()], true).isPartial).toBe(true);
  });

  it("marks unknown prices for turns with input but no price", () => {
    expect(
      sumCodexUsage([
        turn({
          accounting: { costUsd: null, isSubscription: true, price: null },
        }),
      ]).isPriceUnknown,
    ).toBe(true);
    expect(
      sumCodexUsage([turn({ accounting: undefined })]).isPriceUnknown,
    ).toBe(true);
    expect(
      sumCodexUsage([turn({ inputTokens: null, accounting: undefined })])
        .isPriceUnknown,
    ).toBe(false);
  });
});

describe("codexRunUsage", () => {
  beforeEach(() => {
    results.list = [];
  });

  it("is partial without any result or turn", () => {
    const usage = codexRunUsage(RUN, []);
    expect(usage.steps).toEqual([]);
    expect(usage.total.isPartial).toBe(true);
  });

  it("groups turns by step through the recorded attempt or the step id", () => {
    results.list = [
      { id: "s1", session: { runner: "codex_cli", attemptId: "a1" } },
      { id: "s2", session: { runner: "claude_code", attemptId: "x" } },
      { id: "s3", session: null },
    ];
    const usage = codexRunUsage(RUN, [
      turn(),
      turn({ attemptId: "b", stepId: "s4", turn: 1 }),
      turn({ attemptId: "c", turn: 1 }),
      turn({ provider: "claude_code", stepId: "s5" }),
    ]);
    expect(usage.steps.map((step) => step.stepId)).toEqual(["s1", "s4"]);
    expect(usage.steps[0]?.usage.inputTokens).toBe(10);
    expect(usage.steps[0]?.usage.isPartial).toBe(false);
    expect(usage.total.inputTokens).toBe(30);
    expect(usage.total.isPartial).toBe(false);
  });

  it("flags a step whose attempt has no turn as partial in the total", () => {
    results.list = [
      { id: "s1", session: { runner: "codex_cli", attemptId: "a1" } },
    ];
    const usage = codexRunUsage(RUN, [turn({ attemptId: "other" })]);
    expect(usage.steps[0]?.usage.isPartial).toBe(true);
    expect(usage.total.isPartial).toBe(true);
  });
});
