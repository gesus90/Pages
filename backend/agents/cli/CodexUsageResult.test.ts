import { expect, it } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import {
  isCodexResetCreditAnswer,
  isCodexUsageAnswer,
  readCodexResetCredit,
  readCodexUsage,
} from "./CodexUsageResult";

function answer(result: unknown): string {
  return JSON.stringify({ id: 2, result });
}

function failure(message: unknown): string {
  return JSON.stringify({ id: 2, error: { message } });
}

it("recognizes only a response to the usage request", () => {
  expect(isCodexUsageAnswer(answer({}))).toBe(true);
  expect(isCodexUsageAnswer(failure("x"))).toBe(true);
  expect(isCodexUsageAnswer("not json")).toBe(false);
  expect(isCodexUsageAnswer(JSON.stringify({ id: 2 }))).toBe(false);
  expect(isCodexUsageAnswer(JSON.stringify({ id: 1, result: {} }))).toBe(false);
  expect(
    isCodexUsageAnswer(JSON.stringify({ id: 2, method: "x", result: {} })),
  ).toBe(false);
});

it("fails without an answer", () => {
  expect(() => readCodexUsage("noise\n\n")).toThrow(
    new AgentError("cli_unexpected_output"),
  );
});

it("turns the message of an error into a code without leaking the text", () => {
  expect(() => readCodexUsage(failure("Authentication required"))).toThrow(
    new AgentError("cli_not_logged_in"),
  );
  expect(() => readCodexUsage(failure("HTTP 401"))).toThrow(
    new AgentError("cli_auth_failed"),
  );
  expect(() => readCodexUsage(failure("other"))).toThrow(
    new AgentError("cli_check_failed"),
  );
  expect(() => readCodexUsage(failure(5))).toThrow(
    new AgentError("cli_check_failed"),
  );
});

it("prefers the general snapshot of the per-limit view", () => {
  const reading = readCodexUsage(
    answer({
      rateLimits: { limitId: "other" },
      rateLimitsByLimitId: {
        codex: {
          planType: "Plus",
          rateLimitReachedType: "primary",
          primary: {
            usedPercent: 42.4,
            windowDurationMins: 300,
            resetsAt: 1_900_000_000,
          },
          secondary: {
            usedPercent: 250,
            windowDurationMins: 1.5,
            resetsAt: "never",
          },
          other: {},
        },
      },
    }),
  );
  expect(reading).toEqual({
    plan: "plus",
    isLimitReached: true,
    windows: [
      {
        kind: "primary",
        usedPercent: 42,
        durationMinutes: 300,
        resetsAt: "2030-03-17T17:46:40.000Z",
      },
      {
        kind: "secondary",
        usedPercent: 100,
        durationMinutes: null,
        resetsAt: null,
      },
    ],
  });
});

it("falls back to a compatible single bucket of the general quota", () => {
  const named = readCodexUsage(
    answer({ rateLimits: { limitId: "codex", planType: "pro" } }),
  );
  expect(named).toEqual({ plan: "pro", windows: [], isLimitReached: false });
  expect(
    readCodexUsage(answer({ rateLimits: { limitId: null } })).plan,
  ).toBeNull();
  expect(readCodexUsage(answer({ rateLimits: {} })).windows).toEqual([]);
});

it("ignores snapshots of other limits and a limit-less answer", () => {
  const empty = { plan: null, windows: [], isLimitReached: false };
  expect(readCodexUsage(answer({ rateLimits: { limitId: "model" } }))).toEqual(
    empty,
  );
  expect(readCodexUsage(answer({ rateLimits: "x" }))).toEqual(empty);
  expect(
    readCodexUsage(answer({ rateLimits: {}, rateLimitsByLimitId: {} })),
  ).toEqual(empty);
  expect(
    readCodexUsage(
      answer({ rateLimitsByLimitId: [], rateLimits: { limitId: "codex" } }),
    ).plan,
  ).toBeNull();
});

it("marks a reached limit from the account statement or the snapshot", () => {
  expect(
    readCodexUsage(answer({ ordinaryUsageAllowed: false })).isLimitReached,
  ).toBe(true);
  expect(
    readCodexUsage(answer({ rateLimits: { rateLimitReachedType: "" } }))
      .isLimitReached,
  ).toBe(false);
  expect(
    readCodexUsage(answer({ rateLimits: { rateLimitReachedType: 1 } }))
      .isLimitReached,
  ).toBe(false);
});

it("drops windows without a finite used share", () => {
  const reading = readCodexUsage(
    answer({
      rateLimits: {
        primary: { usedPercent: "x" },
        secondary: { usedPercent: Infinity },
      },
    }),
  );
  expect(reading.windows).toEqual([]);
});

function resetAnswer(result: unknown): string {
  return JSON.stringify({ id: 3, result });
}

function resetFailure(message: unknown): string {
  return JSON.stringify({ id: 3, error: { message } });
}

it("recognizes only a response to the reset credit request", () => {
  expect(isCodexResetCreditAnswer(resetAnswer({}))).toBe(true);
  expect(isCodexResetCreditAnswer(answer({}))).toBe(false);
});

it("reads the outcome of a reset credit redemption", () => {
  expect(
    readCodexResetCredit(`noise\n${resetAnswer({ outcome: "reset" })}`),
  ).toBe("reset");
});

it("fails a redemption without an answer or a known outcome", () => {
  expect(() => readCodexResetCredit("noise")).toThrow(
    new AgentError("cli_unexpected_output"),
  );
  expect(() => readCodexResetCredit(resetAnswer({ outcome: "bogus" }))).toThrow(
    new AgentError("cli_unexpected_output"),
  );
});

it("turns the error of a redemption into a code", () => {
  expect(() => readCodexResetCredit(resetFailure("not logged in"))).toThrow(
    new AgentError("cli_not_logged_in"),
  );
  expect(() => readCodexResetCredit(resetFailure("other"))).toThrow(
    new AgentError("cli_check_failed"),
  );
});

it("reads the count and the soonest expiry of the reset credits", () => {
  const reading = readCodexUsage(
    answer({
      rateLimitResetCredits: {
        availableCount: 20_000,
        credits: [
          { status: "available", expiresAt: 1_900_000_100 },
          { status: "available", expiresAt: 1_900_000_000 },
          { status: "available", expiresAt: "never" },
          { status: "used", expiresAt: 1_800_000_000 },
        ],
      },
    }),
  );
  expect(reading).toEqual({
    plan: null,
    windows: [],
    isLimitReached: false,
    resetCredits: {
      availableCount: 10_000,
      expiresAt: "2030-03-17T17:46:40.000Z",
    },
  });
});

it("keeps the reset credits next to a general snapshot", () => {
  const reading = readCodexUsage(
    answer({
      rateLimits: { limitId: "codex", planType: "pro" },
      rateLimitResetCredits: { availableCount: 0, credits: "none" },
    }),
  );
  expect(reading.resetCredits).toEqual({ availableCount: 0, expiresAt: null });
  expect(reading.plan).toBe("pro");
  expect(
    readCodexUsage(
      answer({
        rateLimitResetCredits: {
          availableCount: 1,
          credits: [{ status: "available", expiresAt: "never" }],
        },
      }),
    ).resetCredits,
  ).toEqual({ availableCount: 1, expiresAt: null });
});

it("reports no reset credits for an invalid count", () => {
  for (const summary of [
    "x",
    {},
    { availableCount: "2" },
    { availableCount: 1.5 },
    { availableCount: -1 },
  ])
    expect(
      readCodexUsage(answer({ rateLimitResetCredits: summary })),
    ).not.toHaveProperty("resetCredits");
});
