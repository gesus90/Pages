import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OpenRouterQuotaProbe } from "./OpenRouterQuotaProbe";

import type { AgentErrorCode } from "@/backend/error/AgentErrors";

type Outcome<Value> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly errorCode: AgentErrorCode };

interface Usage {
  usage: number | null;
  limit?: number | null;
  remaining: number | null;
  reset: "daily" | "weekly" | "monthly" | null;
}

const USAGE: Usage = { usage: 1, remaining: 2, reset: null };
const NOW = "2026-02-03T04:05:06.000Z";

function failure(errorCode: AgentErrorCode): Outcome<never> {
  return { ok: false, errorCode };
}

interface Harness {
  readonly probe: OpenRouterQuotaProbe;
  readonly readUsage: ReturnType<typeof vi.fn>;
  readonly readCredits: ReturnType<typeof vi.fn>;
  readonly decrypt: ReturnType<typeof vi.fn>;
}

function harness(secret: string | null = "enc"): Harness {
  const readUsage = vi.fn(() =>
    Promise.resolve<Outcome<Usage>>({ ok: true, value: USAGE }),
  );
  const readCredits = vi.fn(() =>
    Promise.resolve<Outcome<{ purchased: number; used: number }>>({
      ok: true,
      value: { purchased: 10, used: 4 },
    }),
  );
  const decrypt = vi.fn(
    (context: string, encrypted: string) => `key-${context}-${encrypted}`,
  );
  const probe = new OpenRouterQuotaProbe({
    connections: { findSecretEncrypted: () => Promise.resolve(secret) },
    cipher: { decrypt },
    provider: { readUsage, readCredits },
  });
  return { probe, readUsage, readCredits, decrypt };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("keyQuota and refreshKey", () => {
  it("reports an invalid key without a stored secret", async () => {
    const { probe, readUsage } = harness(null);
    await probe.refreshKey("c1");
    expect(readUsage).not.toHaveBeenCalled();
    expect(await probe.keyQuota("c1")).toEqual({
      status: "invalid_key",
      reading: null,
    });
  });

  it("reports a stored key until it was read, then the reading", async () => {
    const { probe } = harness();
    expect(await probe.keyQuota("c1")).toEqual({
      status: "stored",
      reading: null,
    });
    await probe.refreshKey("c1");
    expect(await probe.keyQuota("c1")).toEqual({
      status: "reported",
      reading: { ...USAGE, at: NOW },
      executionLocation: "local",
    });
  });

  it("marks a rejected or undecryptable key as invalid", async () => {
    for (const code of [
      "provider_auth_failed",
      "provider_permission_denied",
    ] as const) {
      const { probe, readUsage } = harness();
      readUsage.mockResolvedValueOnce(failure(code));
      await probe.refreshKey("c1");
      expect((await probe.keyQuota("c1")).status).toBe("invalid_key");
    }
    const empty = harness();
    empty.decrypt.mockReturnValueOnce("");
    await empty.probe.refreshKey("c1");
    expect((await empty.probe.keyQuota("c1")).status).toBe("invalid_key");
    const broken = harness();
    broken.decrypt.mockImplementationOnce(() => {
      throw new Error("bad");
    });
    await broken.probe.refreshKey("c1");
    expect((await broken.probe.keyQuota("c1")).status).toBe("invalid_key");
  });

  it("keeps the previous reading when a later read fails or throws", async () => {
    const { probe, readUsage } = harness();
    await probe.refreshKey("c1");
    readUsage.mockResolvedValueOnce(failure("provider_unavailable"));
    await probe.refreshKey("c1");
    const failed = await probe.keyQuota("c1");
    expect(failed.status).toBe("failed");
    expect(failed.reading).toEqual({ ...USAGE, at: NOW });
    expect(failed.executionLocation).toBe("local");
    readUsage.mockRejectedValueOnce(new Error("network"));
    await probe.refreshKey("c1");
    expect((await probe.keyQuota("c1")).status).toBe("failed");
  });

  it("names no place for a first failure", async () => {
    const { probe, readUsage } = harness();
    readUsage.mockRejectedValueOnce(new Error("network"));
    await probe.refreshKey("c1");
    expect(await probe.keyQuota("c1")).toEqual({
      status: "failed",
      reading: null,
    });
  });

  it("shares one request between concurrent refreshes", async () => {
    const { probe, readUsage } = harness();
    await Promise.all([probe.refreshKey("c1"), probe.refreshKey("c1")]);
    expect(readUsage).toHaveBeenCalledTimes(1);
  });

  it("evicts the oldest revision beyond the cache limit", async () => {
    const { probe } = harness();
    for (let index = 0; index <= 500; index += 1)
      await probe.refreshKey(`c${String(index)}`);
    expect((await probe.keyQuota("c0")).status).toBe("stored");
    expect((await probe.keyQuota("c500")).status).toBe("reported");
  });
});

describe("credit quota", () => {
  it("answers from the cache without contacting the provider", async () => {
    const { probe, readCredits } = harness();
    expect(probe.creditQuota("c1", null)).toEqual({
      status: "missing_key",
      reading: null,
    });
    expect(probe.creditQuota("c1", "enc")).toEqual({
      status: "stored",
      reading: null,
    });
    expect(readCredits).not.toHaveBeenCalled();
  });

  it("reports the remaining credit and never a negative one", async () => {
    const { probe, readCredits } = harness();
    await probe.refreshCredits("c1", "enc");
    expect(probe.creditQuota("c1", "enc")).toEqual({
      status: "reported",
      reading: { purchased: 10, used: 4, remaining: 6, at: NOW },
      executionLocation: "local",
    });
    readCredits.mockResolvedValueOnce({
      ok: true,
      value: { purchased: 1, used: 3 },
    });
    const overspent = await probe.readFreshCredits("c1", "enc");
    expect(overspent.reading?.remaining).toBe(0);
  });

  it("marks a rejected or unreadable management key", async () => {
    const rejected = harness();
    rejected.readCredits.mockResolvedValueOnce(failure("provider_auth_failed"));
    expect((await rejected.probe.refreshCredits("c1", "enc")).status).toBe(
      "invalid_key",
    );
    const empty = harness();
    empty.decrypt.mockReturnValueOnce("");
    expect((await empty.probe.refreshCredits("c1", "enc")).status).toBe(
      "invalid_key",
    );
  });

  it("reports unknown for a bad first response and hides it afterwards", async () => {
    const { probe, readCredits } = harness();
    readCredits.mockResolvedValueOnce(failure("provider_bad_response"));
    expect((await probe.refreshCredits("c1", "enc")).status).toBe("unknown");
    expect(probe.creditQuota("c1", "enc")).toEqual({
      status: "unknown",
      reading: null,
    });
  });

  it("keeps the previous reading on later failures", async () => {
    const { probe, readCredits } = harness();
    await probe.refreshCredits("c1", "enc");
    readCredits.mockResolvedValueOnce(failure("provider_bad_response"));
    const bad = await probe.readFreshCredits("c1", "enc");
    expect(bad.status).toBe("failed");
    expect(bad.reading?.used).toBe(4);
    readCredits.mockRejectedValueOnce(new Error("network"));
    expect((await probe.readFreshCredits("c1", "enc")).status).toBe("failed");
  });

  it("starts a new query after a read in progress", async () => {
    const { probe, readCredits } = harness();
    const first = probe.refreshCredits("c1", "enc");
    const second = probe.readFreshCredits("c1", "enc");
    await Promise.all([first, second]);
    expect(readCredits).toHaveBeenCalledTimes(2);
  });
});
