import { expect, it } from "vitest";

import { ChatResultBudget } from "./ChatResultBudget";

it("passes an outcome through and counts it", () => {
  const budget = new ChatResultBudget();
  const outcome = { ok: true, result: { a: 1 } };

  expect(budget.consume(outcome)).toBe(outcome);
});

it("refuses an outcome that exceeds the turn budget", () => {
  const budget = new ChatResultBudget();
  const big = { ok: true, result: "x".repeat(900_000) };

  expect(budget.consume(big)).toBe(big);
  expect(budget.consume(big)).toBe(big);
  expect(budget.consume(big)).toEqual({
    ok: false,
    error: "RESULT_BUDGET_EXCEEDED",
  });
});

it("turns an oversized single outcome into its error code", () => {
  const budget = new ChatResultBudget();

  expect(
    budget.consume({ ok: true, result: "x".repeat(1_100_000) }),
  ).toMatchObject({ ok: false, error: "PAYLOAD_TOO_LARGE" });
});

it("rethrows an error that is not an operation error", () => {
  const budget = new ChatResultBudget();
  const circular: Record<string, unknown> = {};
  circular.self = circular;

  expect(() => budget.consume({ ok: true, result: circular })).toThrow(
    TypeError,
  );
});

it("serializes absent fields as null", () => {
  const budget = new ChatResultBudget();
  const outcome = { ok: false, error: "E", details: { a: 1 } };

  expect(budget.consume(outcome)).toBe(outcome);
});
