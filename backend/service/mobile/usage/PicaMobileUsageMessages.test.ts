import { describe, expect, it } from "vitest";

import {
  PICA_MOBILE_MAXIMUM_USAGE_ACCOUNTS,
  PICA_MOBILE_MAXIMUM_USAGE_FRAME_LENGTH,
} from "@/definition/PicaMobileUsage";

import {
  encodePicaMobileUsage,
  isPicaMobileUsageMessage,
  parsePicaMobileUsagePayload,
} from "./PicaMobileUsageMessages";

import type {
  PicaMobileUsageAccount,
  PicaMobileUsagePayload,
} from "@/definition/PicaMobileUsage";

function account(index: number, name = "n"): PicaMobileUsageAccount {
  return {
    connectionId: `c${String(index)}`,
    provider: "claude_code",
    name,
    plan: null,
    limit: null,
    groups: [],
  };
}

function accountCount(frame: string | null): number {
  const parsed = JSON.parse(frame ?? "{}") as PicaMobileUsagePayloadFrame;
  return parsed.payload.accounts.length;
}

interface PicaMobileUsagePayloadFrame {
  readonly payload: PicaMobileUsagePayload;
}

describe("PicaMobileUsageMessages requests", () => {
  it("recognizes the two usage types", () => {
    expect(isPicaMobileUsageMessage({ type: "usage_get" })).toBe(true);
    expect(isPicaMobileUsageMessage({ type: "usage_refresh" })).toBe(true);
    expect(isPicaMobileUsageMessage({ type: "ticket_get" })).toBe(false);
  });

  it("leaves another extension to its own parser", () => {
    expect(parsePicaMobileUsagePayload("ticket_get", "r", {})).toBeNull();
  });

  it("accepts valid requests with their identifier", () => {
    expect(parsePicaMobileUsagePayload("usage_get", "r1", {})).toEqual({
      ok: true,
      message: { type: "usage_get", payload: {}, requestId: "r1" },
    });
    expect(
      parsePicaMobileUsagePayload("usage_refresh", "r2", { connectionId: "c" }),
    ).toEqual({
      ok: true,
      message: {
        type: "usage_refresh",
        payload: { connectionId: "c" },
        requestId: "r2",
      },
    });
  });

  it("rejects an invalid payload", () => {
    expect(parsePicaMobileUsagePayload("usage_refresh", "r3", {})).toEqual({
      ok: false,
      rejection: {
        code: "invalid_message",
        message: 'The payload of "usage_refresh" is invalid.',
        requestId: "r3",
      },
    });
  });
});

describe("encodePicaMobileUsage", () => {
  const readAt = "2026-06-01T12:00:00.000Z";

  it("encodes a snapshot that fits unchanged", () => {
    const frame = encodePicaMobileUsage("r", {
      readAt,
      accounts: [account(1)],
    });

    expect(JSON.parse(frame ?? "")).toEqual({
      version: 1,
      type: "usage",
      requestId: "r",
      payload: { readAt, accounts: [account(1)] },
    });
  });

  it("cuts the accounts at their maximum", () => {
    const accounts = Array.from(
      { length: PICA_MOBILE_MAXIMUM_USAGE_ACCOUNTS + 1 },
      (_, index) => account(index),
    );

    expect(accountCount(encodePicaMobileUsage("r", { readAt, accounts }))).toBe(
      PICA_MOBILE_MAXIMUM_USAGE_ACCOUNTS,
    );
  });

  it("keeps the longest prefix of cards that fits the frame", () => {
    const accounts = Array.from({ length: 300 }, (_, index) =>
      account(index, "x".repeat(1_000)),
    );
    const frame = encodePicaMobileUsage("r", { readAt, accounts });
    const count = accountCount(frame);
    const next = encodePicaMobileUsage("r", {
      readAt,
      accounts: accounts.slice(0, count + 1),
    });

    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(300);
    expect(frame?.length).toBeLessThanOrEqual(
      PICA_MOBILE_MAXIMUM_USAGE_FRAME_LENGTH,
    );
    // One more card does not fit, so the cut falls back to the same prefix.
    expect(accountCount(next)).toBe(count);
  });

  it("sends no cards when not even the first one fits", () => {
    const accounts = [
      account(1, "x".repeat(PICA_MOBILE_MAXIMUM_USAGE_FRAME_LENGTH)),
    ];

    expect(accountCount(encodePicaMobileUsage("r", { readAt, accounts }))).toBe(
      0,
    );
  });

  it("returns null for an oversized single-card reply", () => {
    const accounts = [
      account(1, "x".repeat(PICA_MOBILE_MAXIMUM_USAGE_FRAME_LENGTH)),
    ];

    expect(
      encodePicaMobileUsage("r", { readAt, connectionId: "c1", accounts }),
    ).toBeNull();
  });
});
