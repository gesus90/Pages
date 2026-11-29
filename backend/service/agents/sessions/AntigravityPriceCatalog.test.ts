import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { AntigravityPriceCatalog } from "./AntigravityPriceCatalog";

import type { AgentSessionTurnUsage } from "@/definition/AgentSessionJournal";

const files = vi.hoisted(() => ({
  readFile: vi.fn(),
  mkdir: vi.fn(),
  writeFile: vi.fn(),
  rename: vi.fn(),
}));

vi.mock("node:fs/promises", () => files);
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const NOW = Date.parse("2026-05-10T12:00:00Z");
const FRESH = "2026-05-10T00:00:00.000Z";
const FILE = "/data/antigravity-prices.json";

const STORED_MODELS = [
  {
    id: "google/gemini",
    prompt: "2",
    completion: 3,
    inputCacheRead: 1,
    inputCacheWrite: 4,
  },
  { id: "google/plain", prompt: 2, completion: 3 },
  { id: "other/model", prompt: 1, completion: 1 },
  { id: "invalid", prompt: -1, completion: 1 },
  { id: "blank", prompt: " ", completion: 1 },
  { id: "text", prompt: "x", completion: 1 },
  7,
];

function turn(
  overrides: Partial<AgentSessionTurnUsage> = {},
): AgentSessionTurnUsage {
  return {
    attemptId: "attempt-1",
    turn: 1,
    provider: "antigravity",
    model: "google/gemini",
    reportedAt: FRESH,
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

function missingFile(): Error & { code: string } {
  return Object.assign(new Error("missing"), { code: "ENOENT" });
}

function store(
  models: unknown = STORED_MODELS,
  fetchedAt: unknown = FRESH,
): void {
  files.readFile.mockResolvedValue(JSON.stringify({ fetchedAt, models }));
}

function remote(payload: unknown, status = 200): Response {
  return Response.json(payload, { status });
}

function catalog(): AntigravityPriceCatalog {
  return new AntigravityPriceCatalog(FILE);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  files.readFile.mockRejectedValue(missingFile());
  files.mkdir.mockResolvedValue(undefined);
  files.writeFile.mockResolvedValue(undefined);
  files.rename.mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("AntigravityPriceCatalog calculate", () => {
  it("names the model gap without a model", async () => {
    expect(await catalog().calculate(turn({ model: null }))).toEqual({
      amountUsd: null,
      isPartial: false,
      modelId: null,
      priceAsOf: null,
      gap: "model",
    });
    expect(files.readFile).not.toHaveBeenCalled();
  });

  it.each([
    [
      "no count",
      {
        inputTokens: null,
        outputTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
      },
    ],
    ["a negative count", { inputTokens: -1 }],
    ["a fractional count", { outputTokens: 1.5 }],
  ])("names the token gap for %s", async (label, counts) => {
    expect((await catalog().calculate(turn(counts))).gap).toBe("tokens");
    expect(files.readFile).not.toHaveBeenCalled();
  });

  it("prices a turn with plain input", async () => {
    store();
    const estimate = await catalog().calculate(turn());
    expect(estimate).toEqual({
      amountUsd: 10 * 2 + 5 * 3,
      isPartial: false,
      modelId: "google/gemini",
      priceAsOf: FRESH,
      gap: null,
    });
  });

  it("strips the openrouter prefix and adds google for a bare Antigravity model", async () => {
    store();
    const prefixed = await catalog().calculate(
      turn({ model: "openrouter/google/gemini" }),
    );
    expect(prefixed.modelId).toBe("google/gemini");
    const bare = await catalog().calculate(turn({ model: "gemini" }));
    expect(bare.modelId).toBe("google/gemini");
  });

  it("needs an exact catalogue ID for other selectors", async () => {
    store();
    const other = await catalog().calculate(
      turn({ model: "gemini", provider: "codex_cli" }),
    );
    expect(other).toMatchObject({
      gap: "model",
      modelId: null,
      priceAsOf: FRESH,
    });
    const slashed = await catalog().calculate(turn({ model: "x/gemini" }));
    expect(slashed.gap).toBe("model");
  });

  it("has no stand without any catalogue", async () => {
    const estimate = await catalog().calculate(turn());
    expect(estimate).toMatchObject({
      gap: "model",
      modelId: null,
      priceAsOf: null,
    });
    const bare = await catalog().calculate(turn({ model: "gemini" }));
    expect(bare.gap).toBe("model");
  });

  it("subtracts the cache reads when the input contains them", async () => {
    store();
    const estimate = await catalog().calculate(
      turn({ inputIncludesCache: true, cacheReadTokens: 4 }),
    );
    expect(estimate.amountUsd).toBe(6 * 2 + 5 * 3 + 4 * 1);
  });
});

describe("AntigravityPriceCatalog calculate, part 2", () => {
  it("names the cache gap when the counts cannot say what the input contains", async () => {
    store();
    const gap = async (
      overrides: Partial<AgentSessionTurnUsage>,
    ): Promise<unknown> => (await catalog().calculate(turn(overrides))).gap;
    expect(await gap({ inputIncludesCache: true, cacheWriteTokens: 1 })).toBe(
      "cache_semantics",
    );
    expect(await gap({ inputIncludesCache: true, cacheReadTokens: null })).toBe(
      "cache_semantics",
    );
    expect(await gap({ inputIncludesCache: true, cacheReadTokens: 11 })).toBe(
      "cache_semantics",
    );
    expect(await gap({ inputIncludesCache: null, cacheReadTokens: 1 })).toBe(
      "cache_semantics",
    );
    expect(await gap({ inputIncludesCache: null, cacheWriteTokens: 1 })).toBe(
      "cache_semantics",
    );
    expect(await gap({ inputIncludesCache: null, cacheReadTokens: null })).toBe(
      "cache_semantics",
    );
  });

  it("prices an unverified counting without cache counts", async () => {
    store();
    const estimate = await catalog().calculate(
      turn({ inputIncludesCache: null }),
    );
    expect(estimate.amountUsd).toBe(35);
  });

  it("prices the cache counts at their own rates", async () => {
    store();
    const estimate = await catalog().calculate(
      turn({ cacheReadTokens: 2, cacheWriteTokens: 1 }),
    );
    expect(estimate.amountUsd).toBe(20 + 15 + 2 * 1 + 1 * 4);
  });

  it("marks a turn without input as partial and prices the rest", async () => {
    store();
    const estimate = await catalog().calculate(turn({ inputTokens: null }));
    expect(estimate).toMatchObject({ amountUsd: 15, isPartial: true });
  });

  it("names the price gap for a count without a rate", async () => {
    store();
    const estimate = await catalog().calculate(
      turn({ model: "google/plain", cacheReadTokens: 2 }),
    );
    expect(estimate).toMatchObject({
      amountUsd: null,
      gap: "price",
      modelId: "google/plain",
    });
  });

  it("names the price gap for an amount that is not finite", async () => {
    store([{ id: "google/huge", prompt: 1e308, completion: 1e308 }]);
    const estimate = await catalog().calculate(
      turn({ model: "google/huge", inputTokens: 1e10, outputTokens: 1e10 }),
    );
    expect(estimate.gap).toBe("price");
  });
});

describe("AntigravityPriceCatalog loading", () => {
  it("ignores a missing file silently and stores a fetched catalogue", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        remote({
          data: [
            {
              id: "google/gemini",
              pricing: { prompt: "1", completion: "2" },
            },
            { id: "bad" },
          ],
        }),
      ),
    );
    const estimate = await catalog().calculate(turn());
    expect(estimate.priceAsOf).toBe(new Date(NOW).toISOString());
    expect(estimate.amountUsd).toBe(10 + 10);
    expect(files.mkdir).toHaveBeenCalledWith("/data", { recursive: true });
    expect(files.writeFile).toHaveBeenCalledWith(
      `${FILE}.pending`,
      expect.any(String),
      { mode: 0o600 },
    );
    expect(files.rename).toHaveBeenCalledWith(`${FILE}.pending`, FILE);
    expect(logCaughtError).not.toHaveBeenCalled();
  });

  it("logs a failed read of the file", async () => {
    files.readFile.mockRejectedValue(new Error("denied"));
    await catalog().refresh();
    expect(logCaughtError).toHaveBeenCalledWith(
      "AntigravityPriceCatalog",
      expect.objectContaining({ message: "denied" }),
    );
  });

  it.each([
    ["a missing time", [{ id: "a/b", prompt: 1, completion: 1 }], null],
    ["an invalid time", [{ id: "a/b", prompt: 1, completion: 1 }], "never"],
    ["no model list", "x", FRESH],
    ["no valid model", [{ id: "a/b" }], FRESH],
  ])("fetches again for a file with %s", async (label, models, fetchedAt) => {
    store(models, fetchedAt);
    await catalog().refresh();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not fetch for a fresh snapshot", async () => {
    store();
    const catalogue = catalog();
    await catalogue.refresh();
    await catalogue.refresh();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps a stale snapshot and retries only after a day", async () => {
    store(STORED_MODELS, "2026-05-01T00:00:00.000Z");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(remote({}, 503)));
    const catalogue = catalog();
    await catalogue.refresh();
    await catalogue.refresh();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(logCaughtError).toHaveBeenCalledWith(
      "AntigravityPriceCatalog",
      expect.objectContaining({
        message: "OpenRouter catalogue unavailable",
      }),
    );
    vi.setSystemTime(NOW + 86_400_000);
    await catalogue.refresh();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a payload without a list", { data: "x" }, "Invalid OpenRouter catalogue"],
    ["an empty list", { data: [] }, "Empty OpenRouter catalogue"],
  ])("logs %s", async (label, payload, message) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(remote(payload)));
    await catalog().refresh();
    expect(logCaughtError).toHaveBeenCalledWith(
      "AntigravityPriceCatalog",
      expect.objectContaining({ message }),
    );
  });
});

describe("AntigravityPriceCatalog loading, part 2", () => {
  it("coalesces concurrent refreshes", async () => {
    const catalogue = catalog();
    await Promise.all([catalogue.refresh(), catalogue.refresh()]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
