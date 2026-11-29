import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import {
  OpenRouterPricing,
  chargeOpenRouterMessage,
  parseOpenRouterCatalog,
} from "./OpenRouterPricing";

import type { Mock } from "vitest";
import type {
  CatalogSnapshot,
  OpenRouterPriceStore,
  OpenRouterPrices,
  OpenRouterTokenCounts,
} from "./OpenRouterPricing";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const NOW = Date.parse("2026-05-10T12:00:00Z");
const FRESH = "2026-05-10T00:00:00.000Z";
const STALE = "2026-05-01T00:00:00.000Z";

const PRICES: OpenRouterPrices = {
  prompt: 1,
  completion: 2,
  inputCacheRead: 3,
  inputCacheWrite: 4,
  internalReasoning: 5,
};
const TOKENS: OpenRouterTokenCounts = {
  input: 1,
  output: 1,
  reasoning: 1,
  cacheRead: 1,
  cacheWrite: 1,
};

function store(
  loaded: Awaited<ReturnType<OpenRouterPriceStore["load"]>> = null,
): {
  load: Mock<OpenRouterPriceStore["load"]>;
  save: Mock<OpenRouterPriceStore["save"]>;
} {
  return {
    load: vi.fn<OpenRouterPriceStore["load"]>().mockResolvedValue(loaded),
    save: vi.fn<OpenRouterPriceStore["save"]>().mockResolvedValue(undefined),
  };
}

function catalogResponse(entries: unknown, status = 200): Response {
  return Response.json({ data: entries }, { status });
}

describe("parseOpenRouterCatalog", () => {
  it("keeps priced models and defaults missing rates", () => {
    const prices = parseOpenRouterCatalog({
      data: [
        { id: "a/b", pricing: { prompt: "0.5", completion: 2 } },
        {
          id: "c/d",
          pricing: {
            prompt: 1,
            completion: 2,
            input_cache_read: "3",
            input_cache_write: 4,
            internal_reasoning: 5,
          },
        },
        { id: 5, pricing: { prompt: 1, completion: 1 } },
        { id: "bad/negative", pricing: { prompt: -1, completion: 1 } },
        { id: "bad/text", pricing: { prompt: "x", completion: 1 } },
        { id: "bad/missing" },
        "nothing",
      ],
    });
    expect(prices["a/b"]).toEqual({
      prompt: 0.5,
      completion: 2,
      inputCacheRead: 0.5,
      inputCacheWrite: 0.5,
      internalReasoning: 2,
    });
    expect(prices["c/d"]).toEqual(PRICES);
    expect(Object.keys(prices)).toEqual(["a/b", "c/d"]);
  });

  it.each([null, [], { data: "x" }, "x"])("rejects %j", (input) => {
    expect(() => parseOpenRouterCatalog(input)).toThrow(
      "Invalid OpenRouter catalog",
    );
  });
});

describe("chargeOpenRouterMessage", () => {
  const snapshot: CatalogSnapshot = {
    fetchedAt: FRESH,
    prices: {
      "a/b": PRICES,
      "free/zero": { ...PRICES, prompt: 0, completion: 0 },
    },
  };

  it("calculates a known charge and strips the openrouter prefix", () => {
    expect(chargeOpenRouterMessage("openrouter/a/b", TOKENS, snapshot)).toEqual(
      { state: "known", amount: 15, prices: PRICES, pricedAt: FRESH },
    );
    expect(chargeOpenRouterMessage("a/b", TOKENS, snapshot).amount).toBe(15);
  });

  it("treats a :free model and a zero price as free", () => {
    expect(chargeOpenRouterMessage("x/y:free", TOKENS, null)).toEqual({
      state: "free",
      amount: 0,
      prices: null,
      pricedAt: null,
    });
    expect(chargeOpenRouterMessage("free/zero", TOKENS, snapshot).state).toBe(
      "free",
    );
  });

  it("is unknown without a price", () => {
    expect(chargeOpenRouterMessage("x/y", TOKENS, snapshot)).toEqual({
      state: "unknown",
      amount: null,
      prices: null,
      pricedAt: FRESH,
    });
    expect(chargeOpenRouterMessage("x/y", TOKENS, null).pricedAt).toBeNull();
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("OpenRouterPricing", () => {
  it("uses a fresh saved snapshot without fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const pricing = new OpenRouterPricing(
      store({ fetchedAt: FRESH, prices: { "a/b": PRICES } }),
    );
    await pricing.start();
    expect(pricing.current()).toEqual({
      fetchedAt: FRESH,
      prices: { "a/b": PRICES },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["not an object", "x"],
    ["an incomplete rate", { "a/b": { ...PRICES, prompt: null } }],
    ["a missing rate object", { "a/b": 1 }],
    ["a missing completion", { "a/b": { ...PRICES, completion: -1 } }],
    ["a missing cache read", { "a/b": { ...PRICES, inputCacheRead: "x" } }],
    ["a missing cache write", { "a/b": { ...PRICES, inputCacheWrite: "x" } }],
    ["a missing reasoning", { "a/b": { ...PRICES, internalReasoning: "x" } }],
  ])("discards saved prices that are %s", async (label, prices) => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const pricing = new OpenRouterPricing(store({ fetchedAt: FRESH, prices }));
    await pricing.start();
    expect(pricing.current()).toBeNull();
  });

  it("fetches and saves a catalog when nothing is saved", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        catalogResponse([{ id: "a/b", pricing: { prompt: 1, completion: 2 } }]),
      );
    vi.stubGlobal("fetch", fetchMock);
    const saved = store();
    const pricing = new OpenRouterPricing(saved);
    await pricing.start();
    const snapshot = pricing.current();
    expect(snapshot?.fetchedAt).toBe(new Date(NOW).toISOString());
    expect(Object.keys(snapshot?.prices ?? {})).toEqual(["a/b"]);
    expect(saved.save).toHaveBeenCalledWith(snapshot);
    await pricing.refreshIfDue();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the saved stand and logs when the fetch fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(catalogResponse([], 503)));
    const pricing = new OpenRouterPricing(
      store({ fetchedAt: STALE, prices: { "a/b": PRICES } }),
    );
    await pricing.start();
    expect(pricing.current()?.fetchedAt).toBe(STALE);
    expect(logCaughtError).toHaveBeenCalledWith(
      "OpenRouterPricing",
      expect.objectContaining({ message: "OpenRouter catalog HTTP 503" }),
    );
  });

  it("treats an unparseable fetch time as due", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        catalogResponse([{ id: "a/b", pricing: { prompt: 1, completion: 2 } }]),
      );
    vi.stubGlobal("fetch", fetchMock);
    const pricing = new OpenRouterPricing(
      store({ fetchedAt: "never", prices: { "a/b": PRICES } }),
    );
    await pricing.start();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("starts a refresh from current() once the snapshot is due", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        catalogResponse([{ id: "a/b", pricing: { prompt: 1, completion: 2 } }]),
      );
    vi.stubGlobal("fetch", fetchMock);
    const pricing = new OpenRouterPricing(store());
    expect(pricing.current()).toBeNull();
    await vi.waitFor(() => {
      expect(pricing.current()?.prices["a/b"]).toBeDefined();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("OpenRouterPricing, part 2", () => {
  it("waits for a running refresh instead of fetching twice", async () => {
    let release: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const pricing = new OpenRouterPricing(store());
    const first = pricing.refreshIfDue();
    vi.setSystemTime(NOW + 86_400_000);
    const second = pricing.refreshIfDue();
    release(
      catalogResponse([{ id: "a/b", pricing: { prompt: 1, completion: 2 } }]),
    );
    await Promise.all([first, second]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
