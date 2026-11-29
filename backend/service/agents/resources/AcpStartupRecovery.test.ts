import { beforeEach, describe, expect, it, vi } from "vitest";

import { recoverAcpLease } from "./AcpLeaseRecovery";
import {
  closingSession,
  leaseRecord,
  memoryStore,
} from "./AcpLeaseGroupBTestFixture";
import { recoverStartupLeases, removeResumeLeases } from "./AcpStartupRecovery";

import type { AcpResourceRecord } from "@/definition/AcpResource";

vi.mock("./AcpLeaseRecovery", () => ({ recoverAcpLease: vi.fn() }));

describe("recoverStartupLeases", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("adopts unknown owners and recovers every lease", async () => {
    const known = leaseRecord({ instanceId: "known" });
    const store = memoryStore();
    const host = {
      active: new Map<string, AcpResourceRecord>(),
      store,
      persist: <Result>(task: () => Promise<Result>) => task(),
      transition: vi.fn(),
      cleanup: vi.fn(),
      finish: vi.fn(),
    };
    const owners = [known, leaseRecord({ instanceId: "owner" })];
    const context = {
      preserved: new Set<string>(),
      retained: new Set<string>(),
    };
    await recoverStartupLeases([known], owners, context, host);
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(host.active.get("owner")?.state).toBe("starting");
    expect(recoverAcpLease).toHaveBeenCalledTimes(2);
    expect(vi.mocked(recoverAcpLease).mock.calls[0]?.[1].adopted).toEqual(
      new Set(["owner"]),
    );
  });
});

describe("removeResumeLeases", () => {
  it("removes stored and active leases of the run only", async () => {
    const stored = leaseRecord({ instanceId: "stored" });
    const live = leaseRecord({ instanceId: "live" });
    const other = leaseRecord({ instanceId: "other", runId: "run-2" });
    const store = memoryStore([stored, other]);
    const active = new Map([
      ["live", live],
      ["other", other],
    ]);
    const sessions = new Map([["live", closingSession(true)]]);
    await removeResumeLeases("run-1", store, active, sessions);
    expect(vi.mocked(store.remove).mock.calls).toEqual([["stored"], ["live"]]);
    expect([...active.keys()]).toEqual(["other"]);
    expect(sessions.size).toBe(0);
  });
});
