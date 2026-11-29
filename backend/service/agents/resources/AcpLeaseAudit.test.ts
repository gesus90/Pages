import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { listRunningWorkerUnits } from "@/backend/agents/cli/CliWorkerUnit";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { ACP_LEASE_CHECK_INTERVAL_MS, AcpLeaseAudit } from "./AcpLeaseAudit";
import { classifyLease } from "./AcpLeaseEvidence";
import { leaseRecord, TEST_SCOPE } from "./AcpLeaseTestFixture";

import type { AcpLeaseAuditTarget } from "./AcpLeaseAudit";
import type { AcpResourceRecord } from "@/definition/AcpResource";

vi.mock("@/backend/agents/cli/CliWorkerUnit", () => ({
  listRunningWorkerUnits: vi.fn(),
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("./AcpLeaseEvidence", async () => {
  const { ACP_RELEASE_REASONS } = await import("@/definition/AcpResource");
  return {
    classifyLease: vi.fn(),
    isReleaseReason: (reason: string): boolean =>
      ACP_RELEASE_REASONS.some((entry) => entry === reason),
  };
});

const FIRST_DELAY = 60_000;
const RETRY_DELAY = 5 * 60_000;

function targetOf(
  records: () => readonly AcpResourceRecord[],
): AcpLeaseAuditTarget & {
  release: ReturnType<typeof vi.fn<(id: string) => Promise<boolean>>>;
  retain: ReturnType<typeof vi.fn<AcpLeaseAuditTarget["retain"]>>;
} {
  return {
    candidates: records,
    isUnverifiedLocal: () => false,
    release: vi.fn(() => Promise.resolve(true)),
    retain: vi.fn(() => Promise.resolve()),
  };
}

async function runFirstCycle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(FIRST_DELAY);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(listRunningWorkerUnits).mockResolvedValue(new Set());
  vi.mocked(classifyLease).mockResolvedValue("process_alive");
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("AcpLeaseAudit cycles", () => {
  it("reports a pending summary before the first cycle", () => {
    const audit = new AcpLeaseAudit(
      targetOf(() => []),
      TEST_SCOPE,
    );
    expect(audit.summary()).toEqual({
      scope: TEST_SCOPE,
      intervalMinutes: 15,
      lastAt: null,
      nextAt: null,
      outcome: "pending",
      checked: 0,
      released: 0,
      unconfirmed: 0,
      failed: 0,
    });
  });

  it("schedules once, runs empty cycles quietly and repeats them", async () => {
    const audit = new AcpLeaseAudit(
      targetOf(() => []),
      TEST_SCOPE,
    );
    audit.start();
    const nextAt = audit.summary().nextAt;
    audit.start();
    expect(audit.summary().nextAt).toBe(nextAt);
    await runFirstCycle();
    expect(audit.summary().outcome).toBe("checked");
    expect(audit.summary().lastAt).not.toBeNull();
    expect(audit.summary().nextAt).not.toBeNull();
    expect(logEvent).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(ACP_LEASE_CHECK_INTERVAL_MS);
    expect(logEvent).toHaveBeenCalledTimes(1);
    expect(listRunningWorkerUnits).not.toHaveBeenCalled();
    await audit.stop();
  });

  it("releases proven leases and keeps the others with a reason", async () => {
    const records = [leaseRecord("a"), leaseRecord("b"), leaseRecord("c")];
    const target = targetOf(() => records);
    target.release.mockImplementation((id) => Promise.resolve(id === "a"));
    vi.mocked(classifyLease).mockImplementation((record) =>
      Promise.resolve(
        record.instanceId === "c" ? "process_alive" : "unit_ended",
      ),
    );
    const audit = new AcpLeaseAudit(target, TEST_SCOPE);
    audit.start();
    await runFirstCycle();
    expect(audit.summary()).toMatchObject({
      outcome: "released",
      checked: 3,
      released: 1,
      unconfirmed: 3,
      failed: 0,
    });
    expect(target.retain).toHaveBeenCalledTimes(1);
    expect(target.retain).toHaveBeenCalledWith("c", "process_alive");
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ level: "info" }),
    );
    await audit.stop();
  });

  it("reports unconfirmed leases and logs an unchanged cycle once", async () => {
    const audit = new AcpLeaseAudit(
      targetOf(() => [leaseRecord("a")]),
      TEST_SCOPE,
    );
    audit.start();
    await runFirstCycle();
    expect(audit.summary().outcome).toBe("unconfirmed");
    await vi.advanceTimersByTimeAsync(ACP_LEASE_CHECK_INTERVAL_MS);
    expect(logEvent).toHaveBeenCalledTimes(1);
    await audit.stop();
  });
});

describe("AcpLeaseAudit failures", () => {
  it("keeps a failing lease, logs one error per cycle and retries sooner", async () => {
    const target = targetOf(() => [leaseRecord("a"), leaseRecord("b")]);
    vi.mocked(classifyLease).mockRejectedValue(new Error("boom"));
    const audit = new AcpLeaseAudit(target, TEST_SCOPE);
    audit.start();
    await runFirstCycle();
    expect(audit.summary()).toMatchObject({ outcome: "failed", failed: 2 });
    expect(target.retain).toHaveBeenCalledWith("a", "check_failed");
    expect(logCaughtError).toHaveBeenCalledTimes(1);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ level: "warn" }),
    );
    vi.mocked(classifyLease).mockResolvedValue("process_alive");
    await vi.advanceTimersByTimeAsync(RETRY_DELAY);
    expect(audit.summary().outcome).toBe("unconfirmed");
    await audit.stop();
  });

  it("logs a failing retain and a failing release as check_failed", async () => {
    const target = targetOf(() => [leaseRecord("a")]);
    target.retain.mockRejectedValue(new Error("retain"));
    const audit = new AcpLeaseAudit(target, TEST_SCOPE);
    audit.start();
    await runFirstCycle();
    expect(logCaughtError).toHaveBeenCalledTimes(1);
    expect(audit.summary().outcome).toBe("unconfirmed");
    target.release.mockRejectedValue(new Error("release"));
    vi.mocked(classifyLease).mockResolvedValue("unit_ended");
    await vi.advanceTimersByTimeAsync(ACP_LEASE_CHECK_INTERVAL_MS);
    expect(audit.summary().outcome).toBe("failed");
    await audit.stop();
  });

  it("turns a failing lease listing into one failed cycle", async () => {
    const records = [leaseRecord("a")];
    let calls = 0;
    const target = targetOf(() => {
      calls += 1;
      if (calls === 1) throw new Error("listing");
      return records;
    });
    const audit = new AcpLeaseAudit(target, TEST_SCOPE);
    audit.start();
    await runFirstCycle();
    expect(audit.summary()).toMatchObject({
      outcome: "failed",
      unconfirmed: 1,
      failed: 1,
    });
    await audit.stop();
  });

  it("checks at most one hundred leases per cycle", async () => {
    const records = Array.from({ length: 101 }, (_, index) =>
      leaseRecord(`lease-${index}`),
    );
    const audit = new AcpLeaseAudit(
      targetOf(() => records),
      TEST_SCOPE,
    );
    audit.start();
    await runFirstCycle();
    expect(audit.summary()).toMatchObject({ checked: 100, unconfirmed: 101 });
    await audit.stop();
  });
});

describe("AcpLeaseAudit boundaries", () => {
  it("logs an unreadable service manager once until it was readable again", async () => {
    const target = targetOf(() => [leaseRecord("a")]);
    vi.mocked(listRunningWorkerUnits).mockRejectedValue(new Error("no bus"));
    const audit = new AcpLeaseAudit(target, TEST_SCOPE);
    audit.start();
    await runFirstCycle();
    await vi.advanceTimersByTimeAsync(ACP_LEASE_CHECK_INTERVAL_MS);
    expect(logCaughtError).toHaveBeenCalledTimes(1);
    expect(classifyLease).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ units: null }),
    );
    vi.mocked(listRunningWorkerUnits).mockResolvedValue(new Set());
    await vi.advanceTimersByTimeAsync(ACP_LEASE_CHECK_INTERVAL_MS);
    vi.mocked(listRunningWorkerUnits).mockRejectedValue(new Error("no bus"));
    await vi.advanceTimersByTimeAsync(ACP_LEASE_CHECK_INTERVAL_MS);
    expect(logCaughtError).toHaveBeenCalledTimes(2);
    await audit.stop();
  });

  it("gives up on a lease check that hangs", async () => {
    const target = targetOf(() => [leaseRecord("a")]);
    vi.mocked(classifyLease).mockReturnValue(new Promise(() => undefined));
    const audit = new AcpLeaseAudit(target, TEST_SCOPE);
    audit.start();
    await vi.advanceTimersByTimeAsync(FIRST_DELAY + 15_000);
    expect(audit.summary().outcome).toBe("failed");
    await audit.stop();
  });

  it("stops between leases and does not schedule again", async () => {
    const records = [leaseRecord("a"), leaseRecord("b")];
    const target = targetOf(() => records);
    const audit = new AcpLeaseAudit(target, TEST_SCOPE);
    vi.mocked(classifyLease).mockImplementation(() => {
      void audit.stop();
      return Promise.resolve("process_alive");
    });
    audit.start();
    await runFirstCycle();
    expect(classifyLease).toHaveBeenCalledTimes(1);
    expect(audit.summary().nextAt).toBeNull();
    audit.start();
    expect(audit.summary().nextAt).toBeNull();
    await audit.stop();
  });

  it("clears the schedule when stopped before the first cycle", async () => {
    const audit = new AcpLeaseAudit(
      targetOf(() => []),
      TEST_SCOPE,
    );
    audit.start();
    await audit.stop();
    expect(audit.summary().nextAt).toBeNull();
    await vi.advanceTimersByTimeAsync(FIRST_DELAY);
    expect(audit.summary().outcome).toBe("pending");
  });
});
