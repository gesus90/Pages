import { afterEach, describe, expect, it, vi } from "vitest";

import { listRunningWorkerUnits } from "@/backend/agents/cli/CliWorkerUnit";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { AcpLeaseChecks } from "./AcpLeaseChecks";
import { checksSetup } from "./AcpLeaseChecksTestFixture";
import { classifyLease } from "./AcpLeaseEvidence";
import { leaseOf, leaseRecord, planSession } from "./AcpLeaseTestFixture";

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
vi.mock("./AcpLeaseEvidence", async () => {
  const { ACP_RELEASE_REASONS } = await import("@/definition/AcpResource");
  return {
    classifyLease: vi.fn(),
    isReleaseReason: (reason: string): boolean =>
      ACP_RELEASE_REASONS.some((entry) => entry === reason),
  };
});

const SESSION = planSession();

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("AcpLeaseChecks lifecycle", () => {
  it("delegates the periodic check to its audit", async () => {
    vi.useFakeTimers();
    const checks = new AcpLeaseChecks(checksSetup().host);
    expect(checks.summary()?.outcome).toBe("pending");
    checks.start();
    expect(checks.summary()?.nextAt).not.toBeNull();
    await checks.stop();
    expect(checks.summary()?.nextAt).toBeNull();
  });

  it("records process creation of a starting lease once", async () => {
    const setup = checksSetup([
      leaseRecord("a", { state: "starting", lifecycle: "reserved" }),
    ]);
    const checks = new AcpLeaseChecks(setup.host);
    const lifecycle = checks.lifecycle("a");
    await lifecycle.beforeSpawn("unit-1");
    expect(setup.active.get("a")).toMatchObject({
      lifecycle: "spawning",
      workerUnit: "unit-1",
    });
    await lifecycle.beforeSpawn();
    expect(setup.store.save).toHaveBeenCalledTimes(1);
  });

  it("keeps the recorded unit or none", async () => {
    const setup = checksSetup([
      leaseRecord("a", { state: "starting", workerUnit: "unit-0" }),
      leaseRecord("b", { state: "starting" }),
    ]);
    const checks = new AcpLeaseChecks(setup.host);
    await checks.lifecycle("a").beforeSpawn();
    await checks.lifecycle("b").beforeSpawn();
    expect(setup.active.get("a")?.workerUnit).toBe("unit-0");
    expect(setup.active.get("b")?.workerUnit).toBeNull();
  });

  it("refuses to record a lease that is not starting", async () => {
    const setup = checksSetup([leaseRecord("a", { state: "running" })]);
    const checks = new AcpLeaseChecks(setup.host);
    await expect(checks.lifecycle("a").beforeSpawn()).rejects.toThrow(
      "ACP reservation is not starting",
    );
    await expect(checks.lifecycle("gone").beforeSpawn()).rejects.toThrow();
  });
});

describe("AcpLeaseChecks start evidence", () => {
  const starting = leaseRecord("a", {
    state: "starting",
    lifecycle: "reserved",
  });

  it("proves a tracked start that never spawned", () => {
    const setup = checksSetup([starting]);
    const checks = new AcpLeaseChecks(setup.host);
    checks.lifecycle("a").trackSpawn();
    expect(checks.isStartEnded("a", null)).toBe(true);
    expect(setup.active.get("a")?.lifecycle).toBe("not_spawned");
  });

  it("proves nothing for an untracked, spawned or unknown start", () => {
    const setup = checksSetup([
      starting,
      leaseRecord("b", { state: "starting", lifecycle: "spawning" }),
    ]);
    const checks = new AcpLeaseChecks(setup.host);
    expect(checks.markNotSpawned("a", null)).toBe(false);
    checks.lifecycle("a").trackSpawn();
    expect(checks.markNotSpawned("a", SESSION)).toBe(false);
    checks.lifecycle("b").trackSpawn();
    expect(checks.markNotSpawned("b", null)).toBe(false);
    checks.lifecycle("gone").trackSpawn();
    expect(checks.markNotSpawned("gone", null)).toBe(false);
    expect(checks.isStartEnded("b", null)).toBe(false);
  });

  it("accepts a start whose own closeout confirmed the end", () => {
    const checks = new AcpLeaseChecks(checksSetup([starting]).host);
    checks.lifecycle("a").confirmStartEnded();
    expect(checks.isStartEnded("a", null)).toBe(true);
    expect(checks.isStartEnded("a", SESSION)).toBe(false);
  });

  it("forgets the evidence when the start settles", async () => {
    const setup = checksSetup([starting]);
    const checks = new AcpLeaseChecks(setup.host);
    const settle = checks.opening("a");
    checks.lifecycle("a").trackSpawn();
    checks.lifecycle("a").confirmStartEnded();
    settle();
    expect(checks.isStartEnded("a", null)).toBe(false);
    setup.active.set("a", leaseRecord("a"));
    expect(await checks.releaseIfUnchanged(leaseRecord("a"))).toBe(false);
  });
});

describe("AcpLeaseChecks describe", () => {
  it("shows a confirmed process for a live session or a proof", () => {
    const setup = checksSetup([leaseRecord("a")]);
    const checks = new AcpLeaseChecks(setup.host);
    setup.sessions.set("a", SESSION);
    expect(checks.describe(leaseRecord("a")).process).toBe("confirmed");
    setup.sessions.clear();
    for (const reason of ["process_alive", "unit_active"] as const) {
      const record = leaseRecord("a", { check: { reason, at: "t" } });
      expect(checks.describe(record).process).toBe("confirmed");
    }
  });

  it("shows no process before creation and unknown otherwise", () => {
    const setup = checksSetup([
      leaseRecord("a", { state: "starting", lifecycle: "reserved" }),
      leaseRecord("b", { state: "starting", lifecycle: "spawning" }),
    ]);
    const checks = new AcpLeaseChecks(setup.host);
    expect(checks.describe(leaseRecord("a")).process).toBe("none");
    expect(checks.describe(leaseRecord("b")).process).toBe("unknown");
    expect(checks.describe(leaseRecord("other")).process).toBe("unknown");
    expect(checks.describe(leaseRecord("other")).check).toBeNull();
  });

  it("prefers the check of the own lease and marks paused runs", () => {
    const own = leaseRecord("a", {
      runId: "run-1",
      check: { reason: "owner_managed", at: "own" },
    });
    const setup = checksSetup([own]);
    setup.pausedRuns.add("run-1");
    const described = new AcpLeaseChecks(setup.host).describe(
      leaseRecord("a", {
        runId: "run-1",
        check: { reason: "legacy_unproven", at: "stored" },
      }),
    );
    expect(described.check?.at).toBe("own");
    expect(described.isPaused).toBe(true);
    const fallback = new AcpLeaseChecks(checksSetup([]).host).describe(
      leaseRecord("b", { check: { reason: "legacy_unproven", at: "stored" } }),
    );
    expect(fallback.check?.at).toBe("stored");
    expect(fallback.isPaused).toBe(false);
  });
});

describe("AcpLeaseChecks releaseIfUnchanged", () => {
  it("releases the exact idle lease and wakes waiting requests", async () => {
    const setup = checksSetup();
    const checks = new AcpLeaseChecks(setup.host);
    const record = leaseOf(setup.active, "a");
    expect(await checks.releaseIfUnchanged(record)).toBe(true);
    expect(setup.active.size).toBe(0);
    expect(setup.wake).toHaveBeenCalledTimes(1);
  });

  it("leaves a changed, busy or vanished lease alone", async () => {
    const setup = checksSetup();
    const checks = new AcpLeaseChecks(setup.host);
    const record = leaseOf(setup.active, "a");
    expect(await checks.releaseIfUnchanged({ ...record })).toBe(false);
    setup.sessions.set("a", SESSION);
    expect(await checks.releaseIfUnchanged(record)).toBe(false);
    setup.sessions.clear();
    setup.releaseUncertain.mockResolvedValue("changed");
    expect(await checks.releaseIfUnchanged(record)).toBe(false);
    expect(setup.active.has("a")).toBe(true);
    expect(setup.wake).not.toHaveBeenCalled();
  });

  it("removes the lease when the store has no guarded release", async () => {
    const setup = checksSetup([
      leaseRecord("a"),
      leaseRecord("b"),
      leaseRecord("c"),
    ]);
    delete setup.store.releaseUncertain;
    const checks = new AcpLeaseChecks(setup.host);
    expect(await checks.releaseIfUnchanged(leaseOf(setup.active, "a"))).toBe(
      true,
    );
    expect(await checks.releaseIfUnchanged(leaseOf(setup.active, "b"))).toBe(
      true,
    );
    expect(await checks.releaseIfUnchanged(leaseOf(setup.active, "c"))).toBe(
      true,
    );
    expect(setup.store.remove).toHaveBeenCalledWith("a");
  });
});

describe("AcpLeaseChecks reconcile", () => {
  it("returns without reading anything when no lease is uncertain", async () => {
    const setup = checksSetup([leaseRecord("a", { state: "running" })]);
    expect(await new AcpLeaseChecks(setup.host).reconcile()).toBe(0);
    expect(setup.store.list).not.toHaveBeenCalled();
    expect(listRunningWorkerUnits).not.toHaveBeenCalled();
  });

  it("forgets idle leases the store no longer holds", async () => {
    const setup = checksSetup([
      leaseRecord("gone"),
      leaseRecord("kept"),
      leaseRecord("live", { state: "running" }),
    ]);
    setup.stored.splice(0, 1);
    vi.mocked(classifyLease).mockResolvedValue("process_alive");
    vi.mocked(listRunningWorkerUnits).mockResolvedValue(new Set());
    expect(await new AcpLeaseChecks(setup.host).reconcile()).toBe(1);
    expect([...setup.active.keys()]).toEqual(["kept", "live"]);
    expect(setup.wake).toHaveBeenCalledTimes(1);
  });

  it("does not wake anyone when every idle lease is still stored", async () => {
    const setup = checksSetup();
    vi.mocked(classifyLease).mockResolvedValue("process_alive");
    vi.mocked(listRunningWorkerUnits).mockResolvedValue(new Set());
    await new AcpLeaseChecks(setup.host).reconcile();
    expect(setup.wake).not.toHaveBeenCalled();
  });

  it("releases proven leases and counts the others", async () => {
    const setup = checksSetup([
      leaseRecord("dead", { runId: "run-1" }),
      leaseRecord("alive", { runId: "run-1" }),
      leaseRecord("broken", { runId: "run-1" }),
      leaseRecord("raced", { runId: "run-1" }),
      leaseRecord("other", { runId: "run-2" }),
    ]);
    setup.unverified.add("alive");
    vi.mocked(listRunningWorkerUnits).mockResolvedValue(new Set(["u"]));
    vi.mocked(classifyLease).mockImplementation((record) => {
      if (record.instanceId === "broken") return Promise.reject(new Error("x"));
      if (record.instanceId === "raced") setup.sessions.set("raced", SESSION);
      return Promise.resolve(
        record.instanceId === "alive" ? "process_alive" : "unit_ended",
      );
    });
    const checks = new AcpLeaseChecks(setup.host);
    expect(await checks.reconcile("run-1")).toBe(3);
    expect(setup.active.has("dead")).toBe(false);
    expect(setup.active.has("other")).toBe(true);
    expect(classifyLease).toHaveBeenCalledWith(
      expect.objectContaining({ instanceId: "alive" }),
      { isUnverifiedLocal: true, units: new Set(["u"]) },
    );
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "agent.acp_lease.released" }),
    );
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });

  it("keeps a lease whose guarded release found a change", async () => {
    const setup = checksSetup();
    vi.mocked(listRunningWorkerUnits).mockResolvedValue(new Set());
    vi.mocked(classifyLease).mockResolvedValue("unit_ended");
    setup.releaseUncertain.mockResolvedValue("changed");
    expect(await new AcpLeaseChecks(setup.host).reconcile()).toBe(1);
    expect(setup.active.has("a")).toBe(true);
  });

  it("checks without units when the service manager cannot be read", async () => {
    const setup = checksSetup();
    vi.mocked(listRunningWorkerUnits).mockRejectedValue(new Error("no bus"));
    vi.mocked(classifyLease).mockResolvedValue("legacy_unproven");
    expect(await new AcpLeaseChecks(setup.host).reconcile()).toBe(1);
    expect(classifyLease).toHaveBeenCalledWith(expect.anything(), {
      isUnverifiedLocal: false,
      units: null,
    });
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });
});

async function runPeriodicCheck(checks: AcpLeaseChecks): Promise<void> {
  checks.start();
  await vi.advanceTimersByTimeAsync(60_000);
}

describe("AcpLeaseChecks periodic check", () => {
  it("releases a proven idle lease and skips busy ones", async () => {
    vi.useFakeTimers();
    const setup = checksSetup([
      leaseRecord("dead"),
      leaseRecord("session"),
      leaseRecord("opening"),
      leaseRecord("running", { state: "running" }),
    ]);
    setup.sessions.set("session", SESSION);
    setup.unverified.add("dead");
    vi.mocked(listRunningWorkerUnits).mockResolvedValue(new Set());
    vi.mocked(classifyLease).mockResolvedValue("unit_ended");
    const checks = new AcpLeaseChecks(setup.host);
    checks.opening("opening");
    await runPeriodicCheck(checks);
    expect(classifyLease).toHaveBeenCalledTimes(1);
    expect(classifyLease).toHaveBeenCalledWith(
      expect.objectContaining({ instanceId: "dead" }),
      expect.objectContaining({ isUnverifiedLocal: true }),
    );
    expect(setup.active.has("dead")).toBe(false);
    expect(setup.wake).toHaveBeenCalledTimes(1);
    await checks.stop();
  });

  it("removes through the store without a guarded release", async () => {
    vi.useFakeTimers();
    const setup = checksSetup([leaseRecord("a"), leaseRecord("b")]);
    delete setup.store.releaseUncertain;
    vi.mocked(listRunningWorkerUnits).mockResolvedValue(new Set());
    vi.mocked(classifyLease).mockResolvedValue("unit_ended");
    const checks = new AcpLeaseChecks(setup.host);
    await runPeriodicCheck(checks);
    expect(setup.store.remove).toHaveBeenCalledWith("a");
    await checks.stop();
  });

  it("leaves a lease alone that changed or vanished meanwhile", async () => {
    vi.useFakeTimers();
    const setup = checksSetup([leaseRecord("a"), leaseRecord("b")]);
    vi.mocked(listRunningWorkerUnits).mockResolvedValue(new Set());
    vi.mocked(classifyLease).mockImplementation((record) => {
      if (record.instanceId === "a") setup.active.delete("a");
      return Promise.resolve("unit_ended");
    });
    setup.releaseUncertain.mockResolvedValue("changed");
    const checks = new AcpLeaseChecks(setup.host);
    await runPeriodicCheck(checks);
    expect(setup.active.has("b")).toBe(true);
    expect(checks.summary()).toMatchObject({ released: 0, checked: 2 });
    await checks.stop();
  });

  it("stores why a lease stays and tolerates a missing check store", async () => {
    vi.useFakeTimers();
    const setup = checksSetup([leaseRecord("a"), leaseRecord("b")]);
    vi.mocked(listRunningWorkerUnits).mockResolvedValue(new Set());
    vi.mocked(classifyLease).mockImplementation((record) => {
      if (record.instanceId === "b") setup.sessions.set("b", SESSION);
      return Promise.resolve("process_alive");
    });
    const checks = new AcpLeaseChecks(setup.host);
    await runPeriodicCheck(checks);
    expect(setup.recordCheck).toHaveBeenCalledTimes(1);
    expect(setup.active.get("a")?.check?.reason).toBe("process_alive");
    expect(setup.active.get("b")?.check).toBeUndefined();
    await checks.stop();
    const bare = checksSetup();
    delete bare.store.recordCheck;
    const bareChecks = new AcpLeaseChecks(bare.host);
    await runPeriodicCheck(bareChecks);
    expect(bare.active.get("a")?.check?.reason).toBe("process_alive");
    await bareChecks.stop();
  });

  it("skips a retention for a lease that vanished", async () => {
    vi.useFakeTimers();
    const setup = checksSetup();
    vi.mocked(listRunningWorkerUnits).mockResolvedValue(new Set());
    vi.mocked(classifyLease).mockImplementation(() => {
      setup.active.delete("a");
      return Promise.resolve("process_alive");
    });
    const checks = new AcpLeaseChecks(setup.host);
    await runPeriodicCheck(checks);
    expect(setup.recordCheck).not.toHaveBeenCalled();
    await checks.stop();
  });
});

describe("AcpLeaseChecks cleanup", () => {
  it("holds opening leases and reports the unverified ones", async () => {
    const setup = checksSetup([leaseRecord("a"), leaseRecord("b")]);
    setup.unverified.add("b");
    vi.mocked(listRunningWorkerUnits).mockResolvedValue(new Set());
    vi.mocked(classifyLease).mockResolvedValue("process_alive");
    const checks = new AcpLeaseChecks(setup.host);
    checks.opening("a");
    const report = await checks.cleanup.preview();
    expect(
      Object.fromEntries(report.entries.map((e) => [e.instanceId, e.reason])),
    ).toEqual({ a: "start_in_progress", b: "process_alive" });
    expect(classifyLease).toHaveBeenCalledWith(
      expect.objectContaining({ instanceId: "b" }),
      expect.objectContaining({ isUnverifiedLocal: true }),
    );
  });
});
