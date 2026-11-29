import { describe, expect, it } from "vitest";

import { codexPromptTokens } from "./CodexPromptTokens";

describe("codexPromptTokens", () => {
  it("derives the inclusive input from total and output", () => {
    expect(
      codexPromptTokens({
        inputTokens: 1,
        outputTokens: 20,
        totalTokens: 100,
        cachedReadTokens: 30,
        cachedWriteTokens: 4,
        thoughtTokens: 5,
      }),
    ).toEqual({
      isReset: false,
      tokens: {
        inputTokens: 80,
        outputTokens: 20,
        cacheReadTokens: 30,
        cacheWriteTokens: 4,
        reasoningTokens: 5,
        totalTokens: 100,
        inputIncludesCache: true,
        isPartial: false,
      },
    });
  });

  it("reports everything unknown and partial without usage", () => {
    expect(codexPromptTokens(null).tokens).toEqual({
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      reasoningTokens: null,
      totalTokens: null,
      inputIncludesCache: true,
      isPartial: true,
    });
  });

  it("does not derive input when the total is below the output", () => {
    const { tokens } = codexPromptTokens({
      inputTokens: 0,
      outputTokens: 10,
      totalTokens: 5,
    });
    expect(tokens.inputTokens).toBeNull();
    expect(tokens.isPartial).toBe(true);
  });

  it("does not derive input without a total", () => {
    const { tokens } = codexPromptTokens({
      inputTokens: 0,
      outputTokens: 10,
      totalTokens: 0,
    });
    expect(tokens.inputTokens).toBeNull();
  });

  it("treats negative, fractional and non-integer counts as unknown", () => {
    const { tokens } = codexPromptTokens({
      inputTokens: 0,
      outputTokens: -1,
      totalTokens: 1.5,
      cachedReadTokens: Number.MAX_SAFE_INTEGER + 1,
    });
    expect(tokens.outputTokens).toBeNull();
    expect(tokens.totalTokens).toBeNull();
    expect(tokens.cacheReadTokens).toBeNull();
  });

  it("marks a missing output as partial", () => {
    const { tokens } = codexPromptTokens({
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 7,
    });
    expect(tokens.inputTokens).toBe(7);
    expect(tokens.isPartial).toBe(false);
  });
});
