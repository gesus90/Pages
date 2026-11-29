import { expect, it, vi } from "vitest";

vi.mock("./PlanNotationLexer", () => ({
  readPlanNotationTokens: (): readonly never[] => [],
}));

it("refuses a token list without an end marker as syntax", async () => {
  const { readPlanNotationDocument } = await import("./PlanNotationParser");
  expect(() => readPlanNotationDocument("")).toThrow(
    expect.objectContaining({
      issues: [expect.objectContaining({ code: "syntax", line: 1, column: 1 })],
    }),
  );
});
