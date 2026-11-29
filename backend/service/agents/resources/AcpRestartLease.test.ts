import { beforeEach, describe, expect, it, vi } from "vitest";

import { forceOwnedNamespace } from "@/backend/agents/cli/CliOwnedNamespace";
import { settleRecordedWorkerUnit } from "@/backend/agents/cli/CliWorkerUnit";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";

import {
  closingSession,
  leaseRecord,
  memoryStore,
} from "./AcpLeaseGroupBTestFixture";
import {
  endRestartLease,
  prepareRestartLeases,
  releaseRestartLeases,
} from "./AcpRestartLease";

import type { AcpResourceRecord } from "@/definition/AcpResource";
import type { WaitingRequest } from "./AcpAdmissionRequest";

vi.mock("@/backend/agents/cli/CliWorkerUnit", () => ({
  settleRecordedWorkerUnit: vi.fn(),
}));
vi.mock("@/backend/agents/cli/CliOwnedNamespace", () => ({
  forceOwnedNamespace: vi.fn(),
}));

type RestartLeasePreparation = Parameters<typeof prepareRestartLeases>[1];

const namespace = { pid: 1, uid: 2, start: 3, boot: "b" };

async function reasonOf(
  promise: Promise<unknown>,
): Promise<string | undefined> {
  try {
    await promise;
  } catch (error: unknown) {
    return error instanceof AgentPlanRecoveryError
      ? error.cleanupFailure?.reason
      : undefined;
  }
  return undefined;
}

describe("endRestartLease", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useRealTimers();
  });

  it("refuses while a worker unit still runs", async () => {
    vi.mocked(settleRecordedWorkerUnit).mockResolvedValue(1);
    expect(
      await reasonOf(
        endRestartLease(leaseRecord({ workerUnit: "u", stepId: null })),
      ),
    ).toBe("worker_unit_active");
  });

  it("forces a namespace and reports remaining processes", async () => {
    vi.mocked(settleRecordedWorkerUnit).mockResolvedValue(0);
    vi.mocked(forceOwnedNamespace).mockResolvedValueOnce(true);
    await endRestartLease(leaseRecord({ workerUnit: "u", namespace }));
    vi.mocked(forceOwnedNamespace).mockResolvedValueOnce(false);
    expect(await reasonOf(endRestartLease(leaseRecord({ namespace })))).toBe(
      "processes_remaining",
    );
  });

  it("accepts unit-bound and unspawned leases", async () => {
    vi.mocked(settleRecordedWorkerUnit).mockResolvedValue(0);
    await endRestartLease(leaseRecord({ workerUnit: "u" }));
    await endRestartLease(leaseRecord({ lifecycle: "not_spawned" }));
    expect(forceOwnedNamespace).not.toHaveBeenCalled();
  });

  it("quarantines recent or undated legacy leases", async () => {
    const recent = new Date(Date.now() - 60_000).toISOString();
    expect(
      await reasonOf(endRestartLease(leaseRecord({ since: recent }))),
    ).toBe("lease_too_recent");
    expect(await reasonOf(endRestartLease(leaseRecord({ since: "bad" })))).toBe(
      "lease_too_recent",
    );
    await endRestartLease(leaseRecord());
  });
});

describe("prepareRestartLeases", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(settleRecordedWorkerUnit).mockResolvedValue(0);
  });

  function request(runId: string, abort: () => void): WaitingRequest {
    return {
      owner: leaseRecord({ runId }),
      since: "s",
      signal: new AbortController().signal,
      resolve: vi.fn(),
      reject: vi.fn(),
      abort,
    };
  }

  it("aborts waiting requests and returns the proven leases", async () => {
    const abort = vi.fn();
    const other = vi.fn();
    const records = [
      leaseRecord({ instanceId: "a", workerUnit: "u" }),
      leaseRecord({ instanceId: "b", workerUnit: "u" }),
      leaseRecord({ instanceId: "c", runId: "run-2" }),
    ];
    const paused = new Set(["run-1"]);
    const proven = await prepareRestartLeases("run-1", {
      store: memoryStore(records),
      sessions: new Map([["a", closingSession(true)]]),
      waiting: [request("run-1", abort), request("run-2", other)],
      pausedRuns: paused,
    });
    expect([...proven]).toEqual(["a", "b"]);
    expect(abort).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
    expect(paused.size).toBe(0);
  });

  it("refuses an unconfirmed closeout without process evidence", async () => {
    const context = (record: AcpResourceRecord): RestartLeasePreparation => ({
      store: memoryStore([record]),
      sessions: new Map([[record.instanceId, closingSession(false)]]),
      waiting: [],
      pausedRuns: new Set<string>(),
    });
    await expect(
      prepareRestartLeases(
        "run-1",
        context(leaseRecord({ lifecycle: "not_spawned" })),
      ),
    ).rejects.toThrow("unconfirmed");
    await prepareRestartLeases(
      "run-1",
      context(leaseRecord({ workerUnit: "u" })),
    );
  });
});

describe("releaseRestartLeases", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(settleRecordedWorkerUnit).mockResolvedValue(0);
  });

  it("retires the run and forgets its leases", async () => {
    const record = leaseRecord({ workerUnit: "u" });
    const active = new Map([["lease-1", record]]);
    const sessions = new Map([["lease-1", closingSession(true)]]);
    const retire = vi.fn(async () => undefined);
    await releaseRestartLeases("run-1", new Set(["lease-1"]), retire, {
      store: memoryStore([
        record,
        leaseRecord({ instanceId: "x", runId: "o" }),
      ]),
      active,
      sessions,
    });
    expect(retire).toHaveBeenCalledOnce();
    expect(active.size + sessions.size).toBe(0);
  });

  it("refuses a lease that was not proven", async () => {
    const retire = vi.fn();
    await expect(
      releaseRestartLeases("run-1", new Set(), retire, {
        store: memoryStore([leaseRecord()]),
        active: new Map(),
        sessions: new Map(),
      }),
    ).rejects.toThrow("changed");
    expect(retire).not.toHaveBeenCalled();
  });
});
