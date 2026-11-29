import { beforeEach, describe, expect, it, vi } from "vitest";

import { accountClaudeUsage, claudeModelCost } from "./ClaudeUsageAccounting";

import type { AgentSessionDatabase } from "@/backend/database/repositories/agent/AgentSessionDatabase";
import type { AgentSessionTurnUsage } from "@/definition/AgentSessionJournal";
import type {
  ClaudeAccounting,
  ClaudeLedger,
  ClaudeModelUsage,
  ClaudePrice,
  ClaudeUsageObservation,
} from "@/definition/ClaudeUsage";
import type { OpenRouterPrices } from "@/backend/service/agents/usage/OpenRouterPrices";

const mocks = vi.hoisted(() => ({
  usage: {
    lock: vi.fn(),
    save: vi.fn(),
    modelOverrides: vi.fn(),
  },
  sessions: {
    findTurnUsage: vi.fn(),
    listAttemptUsage: vi.fn(),
    saveTurnUsage: vi.fn(),
    constructed: [] as unknown[],
  },
  prices: { read: vi.fn() },
}));

vi.mock("@/backend/database/repositories/agent/ClaudeUsageRepository", () => ({
  ClaudeUsageRepository: class {
    public constructor() {
      return mocks.usage;
    }
  },
}));
vi.mock(
  "@/backend/database/repositories/agent/OpenRouterPriceRepository",
  () => ({
    OpenRouterPriceRepository: class {
      public constructor() {
        return mocks.prices;
      }
    },
  }),
);
vi.mock("@/backend/database/repositories/agent/AgentSessionRepository", () => ({
  AgentSessionRepository: class {
    public constructor(database: unknown) {
      mocks.sessions.constructed.push(database);
      return mocks.sessions;
    }
  },
}));

const EMPTY: ClaudeLedger = { settled: [], messages: {}, seen: [] };
const HAIKU = "claude-haiku-5-5";

const PRICE: ClaudePrice = {
  modelId: `anthropic/${HAIKU}`,
  fetchedAt: "2026-02-01T00:00:00.000Z",
  prompt: "0.000001",
  completion: "0.000005",
  cacheRead: "0.0000001",
  cacheWrite: "0.00000125",
};

function modelUsage(
  model: string,
  tokens: readonly [number | null, number | null, number | null, number | null],
): ClaudeModelUsage {
  return {
    model,
    inputTokens: tokens[0],
    outputTokens: tokens[1],
    cacheReadTokens: tokens[2],
    cacheWriteTokens: tokens[3],
  };
}

function observationOf(
  kind: ClaudeUsageObservation["kind"],
  models: readonly ClaudeModelUsage[],
): ClaudeUsageObservation {
  return { sessionId: "native-1", id: "o1", kind, models: [...models] };
}

function turnOf(
  overrides: Partial<AgentSessionTurnUsage> = {},
): AgentSessionTurnUsage {
  return {
    attemptId: "attempt-1",
    turn: 2,
    provider: "claude_code",
    model: HAIKU,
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

function accountingOf(
  sessionId: string,
  models: ClaudeAccounting["models"] = [],
): ClaudeAccounting {
  return { sessionId, subscription: true, models, costUsd: null };
}

function catalog(models: OpenRouterPrices["models"]): OpenRouterPrices {
  return { fetchedAt: PRICE.fetchedAt, models };
}

const transaction = {
  execute: vi.fn(() => Promise.resolve()),
  query: vi.fn(() => Promise.resolve([])),
};
const database: AgentSessionDatabase = {
  ...transaction,
  transaction: (work) => work(transaction),
};

function savedUsage(): AgentSessionTurnUsage | undefined {
  return vi.mocked<(usage: AgentSessionTurnUsage) => Promise<void>>(
    mocks.sessions.saveTurnUsage,
  ).mock.calls[0]?.[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sessions.constructed.length = 0;
  mocks.usage.lock.mockResolvedValue(EMPTY);
  mocks.usage.modelOverrides.mockResolvedValue({});
  mocks.sessions.findTurnUsage.mockResolvedValue(null);
  mocks.sessions.listAttemptUsage.mockResolvedValue([]);
  mocks.prices.read.mockResolvedValue(null);
});

describe("claudeModelCost", () => {
  const model = modelUsage(HAIKU, [10, 5, 2, 1]);

  it("prices all four counters at the frozen rates", () => {
    expect(claudeModelCost(model, PRICE)).toBeCloseTo(
      10 * 0.000001 + 5 * 0.000005 + 2 * 0.0000001 + 1 * 0.00000125,
      12,
    );
  });

  it("treats missing cache counters as zero", () => {
    expect(
      claudeModelCost(modelUsage(HAIKU, [10, 5, null, null]), PRICE),
    ).toBeCloseTo(10 * 0.000001 + 5 * 0.000005, 12);
  });

  it("has no amount without a price or without input or output", () => {
    expect(claudeModelCost(model, null)).toBeNull();
    expect(
      claudeModelCost(modelUsage(HAIKU, [null, 5, 0, 0]), PRICE),
    ).toBeNull();
    expect(
      claudeModelCost(modelUsage(HAIKU, [5, null, 0, 0]), PRICE),
    ).toBeNull();
  });

  it("has no amount for a rate that is not a number", () => {
    expect(claudeModelCost(model, { ...PRICE, prompt: "x" })).toBeNull();
  });
});

describe("accountClaudeUsage with an observation", () => {
  it("allocates a prompt, prices it with the catalog and saves the ledger", async () => {
    mocks.prices.read.mockResolvedValue(
      catalog([
        {
          id: PRICE.modelId,
          pricing: {
            prompt: 0.000001,
            completion: 0.000005,
            input_cache_read: 0.0000001,
            input_cache_write: 0.00000125,
          },
        },
        { id: "openai/gpt-5", pricing: { prompt: 1, completion: 2 } },
      ]),
    );
    const observation = observationOf("prompt", [
      modelUsage(HAIKU, [10, 5, 2, 1]),
    ]);

    await accountClaudeUsage(
      database,
      turnOf({ claudeObservation: observation, isPartial: false }),
    );

    const saved = savedUsage();
    expect(saved).toMatchObject({
      attemptId: "attempt-1",
      turn: 2,
      inputTokens: 10,
      totalTokens: 18,
      isPartial: true,
      claudeAccounting: {
        sessionId: "native-1",
        subscription: true,
        models: [{ model: HAIKU, price: PRICE }],
      },
    });
    expect(saved?.claudeAccounting?.costUsd).toBeCloseTo(0.00003645, 10);
    expect(saved).not.toHaveProperty("claudeObservation");
    expect(mocks.usage.lock).toHaveBeenCalledWith("native-1");
    expect(mocks.usage.save).toHaveBeenCalledWith("native-1", {
      settled: [modelUsage(HAIKU, [10, 5, 2, 1])],
      messages: {},
      seen: ["prompt:o1"],
    });
  });

  it("wraps the transaction for the session repository", async () => {
    await accountClaudeUsage(
      database,
      turnOf({ claudeObservation: observationOf("prompt", []) }),
    );

    const wrapped = mocks.sessions.constructed[0] as AgentSessionDatabase;
    await expect(
      wrapped.transaction((inner) => Promise.resolve(inner)),
    ).resolves.toBe(transaction);
  });

  it("skips an observation that was applied before", async () => {
    mocks.usage.lock.mockResolvedValue({ ...EMPTY, seen: ["prompt:o1"] });

    await accountClaudeUsage(
      database,
      turnOf({ claudeObservation: observationOf("prompt", []) }),
    );

    expect(mocks.sessions.saveTurnUsage).not.toHaveBeenCalled();
    expect(mocks.usage.save).not.toHaveBeenCalled();
  });

  it("allocates only the growth on top of the counters of the turn", async () => {
    mocks.usage.lock.mockResolvedValue({
      ...EMPTY,
      settled: [modelUsage(HAIKU, [100, 50, 0, 0])],
    });
    mocks.sessions.findTurnUsage.mockResolvedValue(
      turnOf({
        claudeAccounting: accountingOf("native-1", [
          { ...modelUsage(HAIKU, [5, 5, 0, 0]), price: null },
        ]),
      }),
    );

    await accountClaudeUsage(
      database,
      turnOf({
        claudeObservation: observationOf("total", [
          modelUsage(HAIKU, [130, 60, 0, 0]),
        ]),
      }),
    );

    expect(savedUsage()).toMatchObject({
      inputTokens: 35,
      outputTokens: 15,
      claudeAccounting: { costUsd: null },
    });
  });
});

describe("accountClaudeUsage without an observation", () => {
  it("keeps counters a session ledger allocated", async () => {
    mocks.sessions.findTurnUsage.mockResolvedValue(
      turnOf({ claudeAccounting: accountingOf("native-1") }),
    );

    await accountClaudeUsage(database, turnOf());

    expect(mocks.usage.lock).toHaveBeenCalledWith("prompt:attempt-1");
    expect(mocks.sessions.saveTurnUsage).not.toHaveBeenCalled();
  });

  it("replaces a running sum with the counters of the turn end", async () => {
    mocks.sessions.findTurnUsage.mockResolvedValue(
      turnOf({ claudeAccounting: accountingOf("") }),
    );

    await accountClaudeUsage(database, turnOf());

    expect(savedUsage()).toMatchObject({
      isPartial: false,
      claudeAccounting: {
        sessionId: "",
        models: [{ model: HAIKU, price: null }],
        costUsd: null,
      },
    });
    expect(mocks.usage.save).not.toHaveBeenCalled();
  });

  it("stores a turn without a model or counters as partial and unknown", async () => {
    await accountClaudeUsage(
      database,
      turnOf({
        model: null,
        inputTokens: null,
        outputTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        totalTokens: null,
      }),
    );

    expect(savedUsage()).toMatchObject({
      totalTokens: null,
      isPartial: true,
      claudeAccounting: { sessionId: "", models: [{ model: "unknown" }] },
    });
  });

  it("marks a turn with an unreported cache counter as partial with a total", async () => {
    await accountClaudeUsage(database, turnOf({ cacheReadTokens: null }));

    expect(savedUsage()).toMatchObject({ totalTokens: 16, isPartial: true });
  });

  it("keeps a partial turn partial even with every counter known", async () => {
    await accountClaudeUsage(database, turnOf({ isPartial: true }));

    expect(savedUsage()?.isPartial).toBe(true);
  });

  it("completes a turn whose models are all priced", async () => {
    mocks.prices.read.mockResolvedValue(
      catalog([{ id: PRICE.modelId, pricing: { prompt: 1, completion: 2.5 } }]),
    );

    await accountClaudeUsage(database, turnOf());

    const saved = savedUsage();
    expect(saved?.isPartial).toBe(false);
    expect(saved?.claudeAccounting?.models[0]?.price).toMatchObject({
      prompt: "1",
      completion: "2.5",
      cacheRead: "1",
      cacheWrite: "1",
    });
  });
});

describe("accountClaudeUsage prices", () => {
  const priced = (price: ClaudePrice | null): ClaudeAccounting["models"] => [
    { ...modelUsage(HAIKU, [1, 1, 0, 0]), price },
  ];

  it("keeps the price frozen with the earlier turns of the attempt", async () => {
    const frozen = { ...PRICE, prompt: "9" };
    mocks.sessions.listAttemptUsage.mockResolvedValue([
      turnOf({ turn: 1 }),
      turnOf({
        turn: 1,
        claudeAccounting: accountingOf("native-1", priced(frozen)),
      }),
    ]);
    mocks.prices.read.mockResolvedValue(
      catalog([{ id: PRICE.modelId, pricing: { prompt: 1, completion: 1 } }]),
    );

    await accountClaudeUsage(database, turnOf());

    expect(savedUsage()?.claudeAccounting?.models[0]?.price).toBe(frozen);
  });

  it("keeps the price stored with the turn itself", async () => {
    const stored = { ...PRICE, prompt: "7" };
    mocks.sessions.findTurnUsage.mockResolvedValue(
      turnOf({ claudeAccounting: accountingOf("", priced(stored)) }),
    );

    await accountClaudeUsage(database, turnOf());

    expect(savedUsage()?.claudeAccounting?.models[0]?.price).toBe(stored);
  });

  it("prices a model by the override of the connection", async () => {
    mocks.usage.modelOverrides.mockResolvedValue({
      "Other-Model": "anthropic/other",
      [HAIKU.toUpperCase()]: "anthropic/custom",
    });
    mocks.prices.read.mockResolvedValue(
      catalog([
        { id: PRICE.modelId, pricing: { prompt: 1, completion: 1 } },
        { id: "anthropic/custom", pricing: { prompt: 3, completion: 3 } },
      ]),
    );

    await accountClaudeUsage(database, turnOf());

    expect(savedUsage()?.claudeAccounting?.models[0]?.price).toMatchObject({
      modelId: "anthropic/custom",
      prompt: "3",
    });
  });

  it("has no price for an ambiguous model", async () => {
    mocks.prices.read.mockResolvedValue(
      catalog([
        { id: PRICE.modelId, pricing: { prompt: 1, completion: 1 } },
        {
          id: `anthropic/${HAIKU}-20260101`,
          pricing: { prompt: 1, completion: 1 },
        },
      ]),
    );

    await accountClaudeUsage(database, turnOf());

    expect(savedUsage()?.claudeAccounting).toMatchObject({
      models: [{ price: null }],
      costUsd: null,
    });
  });

  it("formats fractional rates without trailing zeros", async () => {
    mocks.prices.read.mockResolvedValue(
      catalog([{ id: PRICE.modelId, pricing: { prompt: 0.1, completion: 2 } }]),
    );

    await accountClaudeUsage(database, turnOf());

    expect(savedUsage()?.claudeAccounting?.models[0]?.price).toMatchObject({
      prompt: "0.1",
      completion: "2",
    });
  });
});
