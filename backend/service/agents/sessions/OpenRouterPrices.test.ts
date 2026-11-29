import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import {
  OpenRouterPrices,
  findClaudePrice,
  parseOpenRouterPrices,
} from "./OpenRouterPrices";

import type { ClaudePrice } from "@/definition/ClaudeUsage";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const FETCHED_AT = "2026-05-10T12:00:00.000Z";

function claude(modelId: string): ClaudePrice {
  return {
    modelId,
    fetchedAt: FETCHED_AT,
    prompt: "1",
    completion: "2",
    cacheRead: "1",
    cacheWrite: "1",
  };
}

function catalog(): unknown {
  return {
    data: [
      {
        id: "anthropic/claude-sonnet-4",
        pricing: {
          prompt: "0.000003",
          completion: "0.000015",
          input_cache_read: "0.0000003",
          input_cache_write: "0.00000375",
        },
      },
      {
        id: "anthropic/claude-haiku-4",
        pricing: { prompt: "0.000001", completion: "0.000005" },
      },
      { id: "anthropic/claude-broken", pricing: { prompt: "x" } },
      {
        id: "anthropic/claude-negative",
        pricing: { prompt: "-1", completion: "1" },
      },
      {
        id: "anthropic/claude-bad-cache",
        pricing: { prompt: "1", completion: "1", input_cache_read: "-1" },
      },
      { id: "openai/gpt", pricing: { prompt: "1", completion: "1" } },
    ],
  };
}

describe("parseOpenRouterPrices", () => {
  it("keeps valid Anthropic prices and defaults the cache rates", () => {
    const prices = parseOpenRouterPrices(catalog(), FETCHED_AT);
    expect(prices).toEqual([
      {
        modelId: "anthropic/claude-sonnet-4",
        fetchedAt: FETCHED_AT,
        prompt: "0.000003",
        completion: "0.000015",
        cacheRead: "0.0000003",
        cacheWrite: "0.00000375",
      },
      {
        modelId: "anthropic/claude-haiku-4",
        fetchedAt: FETCHED_AT,
        prompt: "0.000001",
        completion: "0.000005",
        cacheRead: "0.000001",
        cacheWrite: "0.000001",
      },
    ]);
  });

  it("rejects a catalog of the wrong shape", () => {
    expect(() => parseOpenRouterPrices({ data: 1 }, FETCHED_AT)).toThrow();
  });
});

describe("findClaudePrice", () => {
  const prices = [
    claude("anthropic/claude-sonnet-4"),
    claude("anthropic/claude-haiku-4"),
    claude("anthropic/claude-haiku-4.0"),
  ];

  it("resolves an override by exact id", () => {
    expect(findClaudePrice(prices, "any", "anthropic/claude-haiku-4")).toBe(
      prices[1],
    );
    expect(findClaudePrice(prices, "any", "unknown")).toBeNull();
  });

  it("resolves only a unique canonical match", () => {
    expect(findClaudePrice(prices, "claude-sonnet-4-20250514")).toBe(prices[0]);
    expect(findClaudePrice(prices, "claude-haiku-4")).toBeNull();
    expect(findClaudePrice(prices, "claude-opus-4")).toBeNull();
  });
});

describe("OpenRouterPrices", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function ok(body: unknown): Response {
    return new Response(JSON.stringify(body), { status: 200 });
  }

  it("saves the parsed prices with the fetch time", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const request = vi.fn().mockResolvedValue(ok(catalog()));
    await new OpenRouterPrices(
      { save },
      request,
      () => new Date(FETCHED_AT),
    ).refresh();
    expect(request).toHaveBeenCalledWith(
      "https://openrouter.ai/api/v1/models",
      expect.anything(),
    );
    expect(save).toHaveBeenCalledWith(FETCHED_AT, expect.any(String));
    expect(JSON.parse(save.mock.calls[0][1])).toHaveLength(2);
  });

  it("logs an HTTP failure and keeps the cache", async () => {
    const save = vi.fn();
    const request = vi
      .fn()
      .mockResolvedValue(new Response("", { status: 500 }));
    await new OpenRouterPrices({ save }, request).refresh();
    expect(save).not.toHaveBeenCalled();
    expect(logCaughtError).toHaveBeenCalledWith(
      "OpenRouterPrices",
      expect.objectContaining({ message: "OpenRouter catalog HTTP 500" }),
    );
  });

  it("logs a catalog without usable Anthropic prices", async () => {
    const save = vi.fn();
    const request = vi.fn().mockResolvedValue(ok({ data: [] }));
    await new OpenRouterPrices({ save }, request).refresh();
    expect(save).not.toHaveBeenCalled();
    expect(logCaughtError).toHaveBeenCalledWith(
      "OpenRouterPrices",
      expect.objectContaining({
        message: "OpenRouter returned no usable Anthropic prices",
      }),
    );
  });

  it("coalesces concurrent refreshes", async () => {
    const request = vi.fn().mockResolvedValue(ok({ data: [] }));
    const prices = new OpenRouterPrices({ save: vi.fn() }, request);
    await Promise.all([prices.refresh(), prices.refresh()]);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("refreshes at start and then daily", async () => {
    vi.useFakeTimers();
    const request = vi
      .fn()
      .mockImplementation(() => Promise.resolve(ok({ data: [] })));
    await new OpenRouterPrices({ save: vi.fn() }, request).start();
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("defaults to the global fetch and clock", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const globalFetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(ok(catalog()));
    try {
      await new OpenRouterPrices({ save }).refresh();
      expect(globalFetch).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalledTimes(1);
    } finally {
      globalFetch.mockRestore();
    }
  });
});
