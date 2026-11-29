import { afterEach, describe, expect, it, vi } from "vitest";

import { listRunningWorkerUnits } from "@/backend/agents/cli/CliWorkerUnit";
import { readJournaledWorkerUnitEnds } from "@/backend/agents/cli/CliWorkerUnitJournal";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { AcpLeaseCleanup } from "./AcpLeaseCleanup";
import { cleanupSetup } from "./AcpLeaseCleanupTestFixture";
import { leaseRecord, planSession } from "./AcpLeaseTestFixture";

import type { AcpLeaseCheckReason } from "@/definition/AcpResource";

vi.mock("@/backend/agents/cli/CliWorkerUnit", () => ({
  listRunningWorkerUnits: vi.fn(),
}));
vi.mock("@/backend/agents/cli/CliWorkerUnitJournal", () => ({
  readJournaledWorkerUnitEnds: vi.fn(),
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));

const SESSION = planSession();

function cleanupOf(setup: ReturnType<typeof cleanupSetup>): AcpLeaseCleanup {
  return new AcpLeaseCleanup(setup.host, setup.evidence);
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("AcpLeaseCleanup preview", () => {
  it("uses the host evidence by default", async () => {
    vi.mocked(listRunningWorkerUnits).mockResolvedValue(new Set());
    vi.mocked(readJournaledWorkerUnitEnds).mockResolvedValue(
      new Map([["a", true]]),
    );
    const setup = cleanupSetup();
    const report = await new AcpLeaseCleanup(setup.host).preview();
    expect(listRunningWorkerUnits).toHaveBeenCalledTimes(1);
    expect(readJournaledWorkerUnitEnds).toHaveBeenCalledWith({
      since: "2026-01-01T00:00:00.000Z",
      instanceId: "a",
    });
    expect(report.mode).toBe("preview");
  });

  it("keeps leases that are held without any process check", async () => {
    const records = [
      leaseRecord("other"),
      leaseRecord("opening"),
      leaseRecord("starting", { state: "starting" }),
      leaseRecord("session"),
      leaseRecord("running", { state: "running" }),
      leaseRecord("paused", { runId: "run-1" }),
    ];
    const setup = cleanupSetup(records);
    setup.active.delete("other");
    setup.opening.add("opening");
    setup.sessions.set("session", SESSION);
    setup.pausedRuns.add("run-1");
    const report = await cleanupOf(setup).preview();
    const reasons = Object.fromEntries(
      report.entries.map((entry) => [entry.instanceId, entry.reason]),
    );
    expect(reasons).toEqual({
      other: "other_service",
      opening: "start_in_progress",
      starting: "start_in_progress",
      session: "session_open",
      running: "session_open",
      paused: "run_paused",
    });
    expect(setup.evidence.classify).not.toHaveBeenCalled();
    expect(report.counts.kept_unproven).toBe(1);
    expect(report.counts.kept_active).toBe(5);
  });

  it("treats a lease of another service as kept", async () => {
    const setup = cleanupSetup();
    const report = await new AcpLeaseCleanup(
      { ...setup.host, owns: () => false },
      setup.evidence,
    ).preview();
    expect(report.entries[0]?.reason).toBe("other_service");
  });

  it("classifies leases by their evidence", async () => {
    const reasons = new Map<string, AcpLeaseCheckReason>([
      ["alive", "process_alive"],
      ["unknown", "legacy_unproven"],
    ]);
    const setup = cleanupSetup([
      leaseRecord("dead"),
      leaseRecord("alive"),
      leaseRecord("unknown"),
      leaseRecord("broken"),
    ]);
    setup.evidence.classify.mockImplementation((record) => {
      if (record.instanceId === "broken") return Promise.reject(new Error("x"));
      return Promise.resolve(reasons.get(record.instanceId) ?? "unit_ended");
    });
    const report = await cleanupOf(setup).preview();
    expect(report.counts).toEqual({
      releasable: 1,
      released: 0,
      kept_active: 1,
      kept_unproven: 1,
      check_failed: 1,
    });
    expect(report.entries.map((entry) => entry.instanceId)).toEqual([
      "dead",
      "alive",
      "unknown",
      "broken",
    ]);
    expect(logCaughtError).toHaveBeenCalledTimes(1);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "warn",
        event: "agent.acp_lease_cleanup.preview",
      }),
    );
  });
});

describe("AcpLeaseCleanup preview evidence", () => {
  it("orders leases of one category by their start", async () => {
    const setup = cleanupSetup([
      leaseRecord("late", { since: "2026-03-01T00:00:00.000Z" }),
      leaseRecord("early", { since: "2026-02-01T00:00:00.000Z" }),
      leaseRecord("first", { since: "2026-01-01T00:00:00.000Z" }),
    ]);
    const report = await cleanupOf(setup).preview();
    expect(report.entries.map((entry) => entry.instanceId)).toEqual([
      "first",
      "early",
      "late",
    ]);
    expect(setup.evidence.journal).toHaveBeenCalledWith({
      since: "2026-01-01T00:00:00.000Z",
    });
  });

  it("feeds the journal into the classification", async () => {
    const setup = cleanupSetup();
    setup.evidence.journal.mockResolvedValue(new Map([["a", true]]));
    let proved: boolean | undefined;
    setup.evidence.classify.mockImplementation(async (...[, context]) => {
      proved = await context.journal?.("a");
      return "unit_ended";
    });
    await cleanupOf(setup).preview();
    expect(proved).toBe(true);
  });

  it("continues without units or without a journal", async () => {
    const setup = cleanupSetup();
    setup.evidence.units.mockRejectedValue(new Error("no bus"));
    await cleanupOf(setup).preview();
    expect(setup.evidence.journal).not.toHaveBeenCalled();
    expect(setup.evidence.classify).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ units: null }),
    );
    setup.evidence.units.mockResolvedValue(new Set());
    setup.evidence.journal.mockRejectedValue(new Error("no journal"));
    await cleanupOf(setup).preview();
    expect(setup.evidence.classify.mock.lastCall?.[1].journal).toBeUndefined();
    expect(logCaughtError).toHaveBeenCalledTimes(2);
  });

  it("skips the journal without leases", async () => {
    const report = await cleanupOf(cleanupSetup([])).preview();
    expect(report.entries).toEqual([]);
  });

  it("gives up on units that hang", async () => {
    vi.useFakeTimers();
    const setup = cleanupSetup();
    setup.evidence.units.mockReturnValue(new Promise(() => undefined));
    const pending = cleanupOf(setup).preview();
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });
});

describe("AcpLeaseCleanup cleanup", () => {
  it("releases only confirmed leases and wakes waiting requests", async () => {
    const setup = cleanupSetup([leaseRecord("a"), leaseRecord("b")]);
    const report = await cleanupOf(setup).cleanup(new Set(["a"]));
    expect(report.mode).toBe("cleanup");
    expect(report.counts).toMatchObject({ released: 1, releasable: 1 });
    expect(setup.active.has("a")).toBe(false);
    expect(setup.active.has("b")).toBe(true);
    expect(setup.wake).toHaveBeenCalledTimes(1);
  });

  it("keeps a lease whose guarded release found a change", async () => {
    const setup = cleanupSetup();
    setup.releaseUncertain.mockResolvedValue("changed");
    const report = await cleanupOf(setup).cleanup(new Set(["a"]));
    expect(report.entries[0]).toMatchObject({
      category: "kept_active",
      reason: "lease_changed",
    });
    expect(setup.wake).not.toHaveBeenCalled();
  });

  it("keeps a lease that vanished or was taken over meanwhile", async () => {
    const setup = cleanupSetup([leaseRecord("a"), leaseRecord("b")]);
    setup.evidence.classify.mockImplementation((record) => {
      if (record.instanceId === "a") setup.active.delete("a");
      else setup.sessions.set("b", SESSION);
      return Promise.resolve("unit_ended");
    });
    const report = await cleanupOf(setup).cleanup(new Set(["a", "b"]));
    expect(report.counts.kept_active).toBe(2);
    expect(setup.releaseUncertain).not.toHaveBeenCalled();
  });

  it("records why a confirmed lease stays when the evidence changed", async () => {
    const setup = cleanupSetup();
    setup.evidence.classify
      .mockResolvedValueOnce("unit_ended")
      .mockResolvedValue("unit_active");
    const report = await cleanupOf(setup).cleanup(new Set(["a"]));
    expect(report.entries[0]).toMatchObject({
      category: "kept_active",
      reason: "unit_active",
    });
    expect(setup.recordCheck).toHaveBeenCalledWith(
      "a",
      expect.objectContaining({ reason: "unit_active" }),
    );
    expect(setup.active.get("a")?.check?.reason).toBe("unit_active");
  });
});

describe("AcpLeaseCleanup cleanup checks", () => {
  it("tolerates a store without or with a failing check record", async () => {
    const without = cleanupSetup();
    delete (without.store as { recordCheck?: unknown }).recordCheck;
    without.evidence.classify
      .mockResolvedValueOnce("unit_ended")
      .mockResolvedValue("unit_active");
    await cleanupOf(without).cleanup(new Set(["a"]));
    expect(without.active.get("a")?.check?.reason).toBe("unit_active");
    const failing = cleanupSetup();
    failing.recordCheck.mockRejectedValue(new Error("db"));
    failing.evidence.classify
      .mockResolvedValueOnce("unit_ended")
      .mockResolvedValue("unit_active");
    await cleanupOf(failing).cleanup(new Set(["a"]));
    expect(logCaughtError).toHaveBeenCalledTimes(1);
    expect(failing.active.get("a")?.check).toBeUndefined();
  });

  it("does not report a release the stored state still holds", async () => {
    const stuck = cleanupSetup();
    stuck.releaseUncertain.mockResolvedValue("released");
    vi.mocked(stuck.store.list).mockResolvedValue([leaseRecord("a")]);
    const stuckReport = await cleanupOf(stuck).cleanup(new Set(["a"]));
    expect(stuckReport.entries[0]).toMatchObject({
      category: "kept_active",
      reason: "lease_changed",
    });
  });

  it("reports check_failed when the stored state cannot be read back", async () => {
    const setup = cleanupSetup([leaseRecord("a"), leaseRecord("b")]);
    vi.mocked(setup.store.list)
      .mockResolvedValueOnce([leaseRecord("a"), leaseRecord("b")])
      .mockRejectedValueOnce(new Error("db"));
    const report = await cleanupOf(setup).cleanup(new Set(["a"]));
    expect(report.counts).toMatchObject({ check_failed: 1, releasable: 1 });
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });

  it("does not read the store back when nothing was released", async () => {
    const setup = cleanupSetup();
    await cleanupOf(setup).cleanup(new Set());
    expect(setup.store.list).toHaveBeenCalledTimes(1);
    expect(setup.wake).not.toHaveBeenCalled();
  });

  it("removes the lease without a guarded release", async () => {
    const setup = cleanupSetup([leaseRecord("a"), leaseRecord("b")]);
    delete (setup.store as { releaseUncertain?: unknown }).releaseUncertain;
    const report = await cleanupOf(setup).cleanup(new Set(["a", "b"]));
    expect(setup.store.remove).toHaveBeenCalledWith("a");
    expect(report.counts.released).toBe(2);
  });
});
