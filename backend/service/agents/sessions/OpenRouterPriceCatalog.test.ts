import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import {
  OpenRouterPriceCatalog,
  openRouterPriceCatalog,
} from "./OpenRouterPriceCatalog";

import type { OpenCodeMessageUsage } from "@/backend/agents/cli/OpenCodeSessionUsage";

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
const FILE = "/data/openrouter-prices.json";

const STORED_MODELS = [
  {
    id: "anthropic/claude-x",
    prompt: 1,
    completion: 2,
    inputCacheRead: 3,
    inputCacheWrite: 4,
    internalReasoning: 5,
  },
  { id: "google/gemini", prompt: 1, completion: 1 },
  { id: "broken", prompt: "x", completion: 1 },
  "junk",
];

function usage(
  overrides: Partial<OpenCodeMessageUsage> = {},
): OpenCodeMessageUsage {
  return {
    id: "message-1",
    sessionId: "session-1",
    model: "openrouter/anthropic/claude-x",
    inputTokens: 1,
    outputTokens: 1,
    reasoningTokens: 1,
    cacheReadTokens: 1,
    cacheWriteTokens: 1,
    costUsd: 0.25,
    ...overrides,
  };
}

function store(fetchedAt = FRESH, models: unknown[] = STORED_MODELS): void {
  files.readFile.mockResolvedValue(JSON.stringify({ fetchedAt, models }));
}

function missingFile(): Error & { code: string } {
  return Object.assign(new Error("missing"), { code: "ENOENT" });
}

function remote(entries: unknown, status = 200): Response {
  return Response.json({ data: entries }, { status });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  files.readFile.mockRejectedValue(missingFile());
  files.mkdir.mockResolvedValue(undefined);
  files.writeFile.mockResolvedValue(undefined);
  files.rename.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("OpenRouterPriceCatalog calculate", () => {
  it("keeps the native cost of a subscription model", async () => {
    const catalog = new OpenRouterPriceCatalog(FILE);
    const price = await catalog.calculate(
      usage({ model: "zai-coding-plan/glm", costUsd: 0 }),
      undefined,
      true,
    );
    expect(price).toEqual({ amount: 0, state: "native", priceAsOf: null });
    expect(files.readFile).not.toHaveBeenCalled();
  });

  it("confirms zero for a free flag and for a named free model", async () => {
    const catalog = new OpenRouterPriceCatalog(FILE);
    const free = { amount: 0, state: "free", priceAsOf: null };
    expect(await catalog.calculate(usage(), undefined, true)).toEqual(free);
    expect(
      await catalog.calculate(usage({ model: "openrouter/x/y:free" })),
    ).toEqual(free);
  });

  it("prices a catalogue model with every count", async () => {
    store();
    const catalog = new OpenRouterPriceCatalog(FILE);
    expect(await catalog.calculate(usage())).toEqual({
      amount: 15,
      state: "catalog",
      priceAsOf: FRESH,
    });
  });

  it("uses a mapped catalogue ID and defaults missing rates", async () => {
    store();
    const catalog = new OpenRouterPriceCatalog(FILE);
    const price = await catalog.calculate(usage({ model: "local" }), {
      local: "google/gemini",
    });
    expect(price.amount).toBe(5);
  });

  it("does not guess for a mapped or openrouter model without a match", async () => {
    store();
    const catalog = new OpenRouterPriceCatalog(FILE);
    const mapped = await catalog.calculate(usage({ model: "provider/known" }), {
      "provider/known": "nowhere/x",
    });
    expect(mapped).toEqual({
      amount: 0.25,
      state: "native",
      priceAsOf: null,
    });
    const direct = await catalog.calculate(
      usage({ model: "openrouter/nowhere/x", costUsd: null }),
    );
    expect(direct).toEqual({
      amount: null,
      state: "unknown",
      priceAsOf: null,
    });
  });

  it("does not guess a model by its name under another provider", async () => {
    store();
    const catalog = new OpenRouterPriceCatalog(FILE);
    const price = await catalog.calculate(usage({ model: "vendor/gemini" }));
    expect(price.state).toBe("native");
  });

  it("falls back to the native cost with an incomplete count", async () => {
    store();
    const catalog = new OpenRouterPriceCatalog(FILE);
    for (const field of [
      "inputTokens",
      "outputTokens",
      "reasoningTokens",
      "cacheReadTokens",
      "cacheWriteTokens",
    ] as const) {
      expect((await catalog.calculate(usage({ [field]: null }))).state).toBe(
        "native",
      );
    }
  });
});

describe("OpenRouterPriceCatalog calculate, part 2", () => {
  it("has no price for a model without any", async () => {
    const catalog = new OpenRouterPriceCatalog(FILE);
    files.readFile.mockRejectedValue(missingFile());
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(
      await catalog.calculate(usage({ model: null, costUsd: null })),
    ).toEqual({ amount: null, state: "unknown", priceAsOf: null });
  });
});

describe("OpenRouterPriceCatalog loading", () => {
  it("ignores a missing file silently and fetches the catalogue", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        remote([
          { id: "a/b", pricing: { prompt: "1", completion: "2" } },
          { id: "bad" },
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);
    const catalog = new OpenRouterPriceCatalog(FILE);
    const price = await catalog.calculate(usage({ model: "a/b" }));
    expect(price).toMatchObject({
      state: "catalog",
      amount: 1 + 2 + 2 + 1 + 1,
      priceAsOf: new Date(NOW).toISOString(),
    });
    expect(files.mkdir).toHaveBeenCalledWith("/data", { recursive: true });
    expect(files.writeFile).toHaveBeenCalledWith(
      `${FILE}.pending`,
      expect.any(String),
      { mode: 0o600 },
    );
    expect(files.rename).toHaveBeenCalledWith(`${FILE}.pending`, FILE);
    expect(logCaughtError).not.toHaveBeenCalled();
  });

  it("logs a failed read and a thrown non-object error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    files.readFile.mockRejectedValueOnce(new Error("denied"));
    await new OpenRouterPriceCatalog(FILE).refresh();
    files.readFile.mockRejectedValueOnce("broken");
    await new OpenRouterPriceCatalog(FILE).refresh();
    expect(logCaughtError).toHaveBeenCalledWith(
      "OpenRouterPriceCatalog",
      "broken",
    );
    expect(logCaughtError).toHaveBeenCalledTimes(4);
  });

  it.each([
    ["a missing time", JSON.stringify({ models: [{}] })],
    ["no models", JSON.stringify({ fetchedAt: FRESH, models: [] })],
    ["models of no value", JSON.stringify({ fetchedAt: FRESH, models: [1] })],
    ["not an object", "[]"],
  ])("refetches for a file with %s", async (label, content) => {
    files.readFile.mockResolvedValue(content);
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    await new OpenRouterPriceCatalog(FILE).refresh();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not fetch for a fresh snapshot", async () => {
    store();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await new OpenRouterPriceCatalog(FILE).refresh();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps a stale snapshot, logs a failure and retries after a day", async () => {
    store("2026-05-01T00:00:00.000Z");
    const fetchMock = vi.fn().mockResolvedValue(remote([], 503));
    vi.stubGlobal("fetch", fetchMock);
    const catalog = new OpenRouterPriceCatalog(FILE);
    await catalog.refresh();
    await catalog.refresh();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logCaughtError).toHaveBeenCalledWith(
      "OpenRouterPriceCatalog",
      expect.objectContaining({
        message: "OpenRouter catalogue unavailable",
      }),
    );
    vi.setSystemTime(NOW + 86_400_000);
    await catalog.refresh();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("OpenRouterPriceCatalog loading, part 2", () => {
  it.each([
    ["a payload without a list", { data: "x" }, "Invalid OpenRouter catalogue"],
    ["an empty list", { data: [{ id: "x" }] }, "Empty OpenRouter catalogue"],
  ])("logs %s", async (label, payload, message) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(payload),
      }),
    );
    await new OpenRouterPriceCatalog(FILE).refresh();
    expect(logCaughtError).toHaveBeenCalledWith(
      "OpenRouterPriceCatalog",
      expect.objectContaining({ message }),
    );
  });

  it("coalesces concurrent refreshes", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        remote([{ id: "a/b", pricing: { prompt: 1, completion: 1 } }]),
      );
    vi.stubGlobal("fetch", fetchMock);
    const catalog = new OpenRouterPriceCatalog(FILE);
    await Promise.all([catalog.refresh(), catalog.refresh()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("OpenRouterPriceCatalog", () => {
  it("shares one catalogue per directory", () => {
    const first = openRouterPriceCatalog("/home/a");
    expect(openRouterPriceCatalog("/home/a")).toBe(first);
    expect(openRouterPriceCatalog("/home/b")).not.toBe(first);
  });
});
