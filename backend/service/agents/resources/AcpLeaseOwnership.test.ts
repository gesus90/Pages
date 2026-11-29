import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { leaseRecord, memoryStore } from "./AcpLeaseGroupBTestFixture";
import { reconcileAcpLeases } from "./AcpLeaseRecovery";
import {
  reconcileAcpRunLeases,
  registerAcpNamespace,
  settleAcpSessionLease,
} from "./AcpLeaseOwnership";

import type { AcpNamespaceOwner } from "@/definition/AcpResource";

vi.mock("./AcpLeaseRecovery", () => ({ reconcileAcpLeases: vi.fn() }));

const namespace: AcpNamespaceOwner = { pid: 1, uid: 2, start: 3, boot: "b" };

describe("registerAcpNamespace", () => {
  it("persists the namespace of a starting lease", async () => {
    const store = memoryStore();
    const active = new Map([["lease-1", leaseRecord({ state: "starting" })]]);
    await registerAcpNamespace(store, active, "lease-1", namespace);
    expect(active.get("lease-1")).toMatchObject({
      namespace,
      lifecycle: "process",
    });
    expect(store.save).toHaveBeenCalledOnce();
  });

  it("accepts the same namespace again without writing", async () => {
    const store = memoryStore();
    const active = new Map([["lease-1", leaseRecord({ namespace })]]);
    await registerAcpNamespace(store, active, "lease-1", { ...namespace });
    expect(store.save).not.toHaveBeenCalled();
  });

  it("refuses unknown, closing and failed leases", async () => {
    const store = memoryStore();
    await expect(
      registerAcpNamespace(store, new Map(), "lease-1", namespace),
    ).rejects.toThrow("not starting");
    for (const state of ["closing", "cleanup_failed"] as const)
      await expect(
        registerAcpNamespace(
          store,
          new Map([["lease-1", leaseRecord({ state })]]),
          "lease-1",
          namespace,
        ),
      ).rejects.toThrow("not starting");
  });

  it("refuses a changed namespace identity", async () => {
    const active = new Map([["lease-1", leaseRecord({ namespace })]]);
    await expect(
      registerAcpNamespace(memoryStore(), active, "lease-1", {
        ...namespace,
        pid: 9,
      }),
    ).rejects.toThrow("identity changed");
  });
});

describe("settleAcpSessionLease", () => {
  it("counts a missing lease as settled", async () => {
    expect(await settleAcpSessionLease(undefined, null, vi.fn())).toBe(true);
  });

  it("cleans up after recoverable control errors or chat leases", async () => {
    const cleanup = vi.fn(async () => ({ remaining: 0 }));
    const recoverable = new AgentError("plan_local_control_failed");
    const unverified = new AgentError("plan_local_owner_unverified");
    expect(
      await settleAcpSessionLease(leaseRecord(), recoverable, cleanup),
    ).toBe(true);
    expect(
      await settleAcpSessionLease(leaseRecord(), unverified, cleanup),
    ).toBe(true);
    expect(
      await settleAcpSessionLease(leaseRecord({ runId: null }), "x", cleanup),
    ).toBe(true);
    expect(cleanup).toHaveBeenCalledTimes(3);
  });

  it("keeps a plan lease on other errors and reports remaining processes", async () => {
    const cleanup = vi.fn(async () => ({ remaining: 1 }));
    expect(
      await settleAcpSessionLease(leaseRecord(), new Error("x"), cleanup),
    ).toBe(false);
    expect(
      await settleAcpSessionLease(
        leaseRecord(),
        new AgentError("plan_closeout_failed"),
        cleanup,
      ),
    ).toBe(false);
    expect(cleanup).not.toHaveBeenCalled();
    expect(
      await settleAcpSessionLease(
        leaseRecord(),
        new AgentError("plan_local_control_failed"),
        cleanup,
      ),
    ).toBe(false);
  });
});

describe("reconcileAcpRunLeases", () => {
  it("reconciles failed leases of the run without sessions", async () => {
    const wanted = leaseRecord({ instanceId: "a", state: "cleanup_failed" });
    const records = [
      wanted,
      leaseRecord({ instanceId: "b", state: "running" }),
      leaseRecord({ instanceId: "c", state: "cleanup_failed" }),
      leaseRecord({ instanceId: "d", state: "cleanup_failed", runId: "x" }),
    ];
    const actions = { cleanup: vi.fn(), finish: vi.fn() };
    await reconcileAcpRunLeases(
      "run-1",
      new Map(records.map((record) => [record.instanceId, record])),
      new Map([["c", {}]]),
      actions,
    );
    expect(reconcileAcpLeases).toHaveBeenCalledWith([wanted], actions);
  });
});

beforeEach(() => {
  vi.clearAllMocks();
});
