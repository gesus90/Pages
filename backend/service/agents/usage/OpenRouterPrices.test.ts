import { describe, expect, it } from "vitest";

import { parseOpenRouterPrices, resolveCodexPrice } from "./OpenRouterPrices";

import type { OpenRouterPrices } from "./OpenRouterPrices";

const FETCHED_AT = "2026-02-01T00:00:00.000Z";

function model(
  id: string,
  pricing: OpenRouterPrices["models"][number]["pricing"] = {
    prompt: 1,
    completion: 2,
  },
): OpenRouterPrices["models"][number] {
  return { id, pricing };
}

function catalog(...models: OpenRouterPrices["models"]): OpenRouterPrices {
  return { fetchedAt: FETCHED_AT, models };
}

describe("parseOpenRouterPrices", () => {
  it("accepts numeric and string rates and drops invalid entries", () => {
    const parsed = parseOpenRouterPrices(
      {
        data: [
          {
            id: "openai/a",
            pricing: {
              prompt: "0.5",
              completion: 2,
              input_cache_read: "0.1",
              internal_reasoning: null,
            },
          },
          { id: "openai/bad", pricing: { prompt: "-1", completion: 1 } },
          { id: "openai/blank", pricing: { prompt: " ", completion: 1 } },
          "nonsense",
        ],
      },
      FETCHED_AT,
    );
    expect(parsed).toEqual({
      fetchedAt: FETCHED_AT,
      models: [
        {
          id: "openai/a",
          pricing: {
            prompt: 0.5,
            completion: 2,
            input_cache_read: 0.1,
            internal_reasoning: null,
          },
        },
      ],
    });
  });

  it("rejects a catalog without any valid model", () => {
    expect(() => parseOpenRouterPrices({ data: [1] }, FETCHED_AT)).toThrow(
      "OpenRouter price catalog is empty",
    );
  });

  it("rejects a response without a data list", () => {
    expect(() => parseOpenRouterPrices({}, FETCHED_AT)).toThrow();
  });
});

describe("resolveCodexPrice", () => {
  it("has no price without a catalog", () => {
    expect(resolveCodexPrice(null, "gpt")).toBeNull();
  });

  it("prefers the exact OpenAI identifier and falls back to base rates", () => {
    const price = resolveCodexPrice(
      catalog(model("openai/gpt-5-2026-01-01"), model("openai/gpt-5")),
      "gpt-5",
    );
    expect(price).toEqual({
      modelId: "openai/gpt-5",
      catalogAt: FETCHED_AT,
      prompt: 1,
      completion: 2,
      cache: 1,
      reasoning: 2,
    });
  });

  it("uses the cache and reasoning rates when the catalog has them", () => {
    const price = resolveCodexPrice(
      catalog(
        model("openai/gpt-5", {
          prompt: 1,
          completion: 2,
          input_cache_read: 0.25,
          internal_reasoning: 4,
        }),
      ),
      "gpt-5",
    );
    expect(price).toMatchObject({ cache: 0.25, reasoning: 4 });
  });

  it("matches a dated variant when it is the only candidate", () => {
    expect(
      resolveCodexPrice(
        catalog(model("openai/gpt-5-2026-01-01"), model("other/gpt-5")),
        "gpt-5",
      )?.modelId,
    ).toBe("openai/gpt-5-2026-01-01");
  });

  it("refuses an ambiguous or missing automatic match", () => {
    const ambiguous = catalog(
      model("openai/gpt-5-2026-01-01"),
      model("openai/gpt-5-2026-02-02"),
    );
    expect(resolveCodexPrice(ambiguous, "gpt-5")).toBeNull();
    expect(resolveCodexPrice(ambiguous, "unknown")).toBeNull();
  });

  it("lets an explicit mapping win over automatic matching", () => {
    const entries = catalog(model("openai/gpt-5"), model("vendor/special"));
    expect(resolveCodexPrice(entries, "gpt-5", "vendor/special")?.modelId).toBe(
      "vendor/special",
    );
    expect(resolveCodexPrice(entries, "gpt-5", "vendor/absent")).toBeNull();
  });
});
