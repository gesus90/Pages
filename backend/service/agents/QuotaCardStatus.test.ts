import { describe, expect, it } from "vitest";

import { quotaCardStatus, quotaWindowsAt } from "./QuotaCardStatus";

import type { QuotaProbeOutcome } from "./ProviderQuotaProbe";

const AT = "2026-01-01T00:00:00.000Z";
const NOW = new Date("2026-02-01T00:00:00.000Z");
const READ: QuotaProbeOutcome = { status: "read" };
const BUSY: QuotaProbeOutcome = { status: "busy" };
const FAILED: QuotaProbeOutcome = {
  status: "failed",
  errorCode: "cli_check_failed",
};

describe("quotaCardStatus", () => {
  it("reports stored figures without a query", () => {
    expect(quotaCardStatus(null, { at: AT, hasWindows: true })).toEqual({
      kind: "stored",
      at: AT,
    });
  });

  it("reports a skipped query with the last success", () => {
    expect(quotaCardStatus(BUSY, { at: AT, hasWindows: true })).toEqual({
      kind: "skipped",
      lastSuccessAt: AT,
    });
  });

  it("reports a signed out connection", () => {
    expect(
      quotaCardStatus(
        { status: "signed_out" },
        { at: null, hasWindows: false },
      ),
    ).toEqual({ kind: "signed_out" });
  });

  it("reports a failed query or a missing answer as failed", () => {
    expect(quotaCardStatus(FAILED, { at: AT, hasWindows: true })).toEqual({
      kind: "failed",
      lastSuccessAt: AT,
    });
    expect(quotaCardStatus(READ, { at: null, hasWindows: false })).toEqual({
      kind: "failed",
      lastSuccessAt: null,
    });
  });

  it("distinguishes answers with and without windows", () => {
    expect(quotaCardStatus(READ, { at: AT, hasWindows: true })).toEqual({
      kind: "reported",
      at: AT,
    });
    expect(quotaCardStatus(READ, { at: AT, hasWindows: false })).toEqual({
      kind: "no_windows",
      at: AT,
    });
  });
});

describe("quotaWindowsAt", () => {
  it("keeps the last measurement time after a missed query", () => {
    expect(quotaWindowsAt(BUSY, AT, NOW)).toEqual(new Date(AT));
    expect(quotaWindowsAt(FAILED, AT, NOW)).toEqual(new Date(AT));
  });

  it("uses the current time otherwise", () => {
    expect(quotaWindowsAt(BUSY, null, NOW)).toBe(NOW);
    expect(quotaWindowsAt(READ, AT, NOW)).toBe(NOW);
    expect(quotaWindowsAt(null, AT, NOW)).toBe(NOW);
  });
});
