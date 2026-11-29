import { describe, expect, it } from "vitest";

import {
  codexPriceMappingsSchema,
  readCodexPriceMappings,
} from "./CodexPriceMappings";

const INVALID = { code: "codex_price_mapping_invalid" };

describe("readCodexPriceMappings", () => {
  it("preserves an absent update", () => {
    expect(readCodexPriceMappings(undefined)).toBeUndefined();
  });

  it("parses one mapping per line and ignores blank lines", () => {
    expect(
      readCodexPriceMappings(
        " gpt-a = openai/gpt-4 \n\n\ngpt-b=openai/gpt-5\n",
      ),
    ).toEqual({ "gpt-a": "openai/gpt-4", "gpt-b": "openai/gpt-5" });
  });

  it("accepts an object of mappings", () => {
    expect(readCodexPriceMappings({ model: "openai/gpt-4" })).toEqual({
      model: "openai/gpt-4",
    });
  });

  it("rejects text that is too long", () => {
    expect(() => readCodexPriceMappings("a".repeat(100_001))).toThrow(
      expect.objectContaining(INVALID),
    );
  });

  it("rejects a line without exactly one separator", () => {
    expect(() => readCodexPriceMappings("model")).toThrow(
      expect.objectContaining(INVALID),
    );
    expect(() => readCodexPriceMappings("a=b=c")).toThrow(
      expect.objectContaining(INVALID),
    );
  });

  it("rejects duplicate models", () => {
    expect(() => readCodexPriceMappings("a=b\na=c")).toThrow(
      expect.objectContaining(INVALID),
    );
  });

  it("rejects values that do not match the catalog identifier format", () => {
    expect(() => readCodexPriceMappings("a=b c")).toThrow(
      expect.objectContaining(INVALID),
    );
    expect(() => readCodexPriceMappings({ a: 1 })).toThrow(
      expect.objectContaining(INVALID),
    );
  });
});

describe("codexPriceMappingsSchema", () => {
  it("limits the number of mappings", () => {
    const entries = Array.from({ length: 501 }, (_, index) => [
      `model-${index}`,
      "target",
    ]);
    expect(
      codexPriceMappingsSchema.safeParse(Object.fromEntries(entries)).success,
    ).toBe(false);
    expect(
      codexPriceMappingsSchema.safeParse(
        Object.fromEntries(entries.slice(0, 500)),
      ).success,
    ).toBe(true);
  });
});
