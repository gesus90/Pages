import { beforeEach, describe, expect, it, vi } from "vitest";

import { settleManagedLocalOwner } from "@/backend/agents/local/LocalOwnerControl";

import { leaseRecord } from "./AcpLeaseGroupBTestFixture";
import { closeLease } from "./AcpLeaseProcesses";
import {
  cleanupAcpLease,
  reconcileAcpLeases,
  recoverAcpLease,
} from "./AcpLeaseRecovery";

import type { Mock } from "vitest";
import type {
  AcpResourceRecord,
  AcpResourceState,
} from "@/definition/AcpResource";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/agents/local/LocalOwnerControl", () => ({
  settleManagedLocalOwner: vi.fn(),
}));
vi.mock("./AcpLeaseProcesses", () => ({ closeLease: vi.fn() }));

interface RecoveryActions {
  transition: Mock<(id: string, state: AcpResourceState) => Promise<void>>;
  cleanup: Mock<
    (
      record: AcpResourceRecord,
      since: string | null,
    ) => Promise<{ readonly remaining: number }>
  >;
  finish: Mock<(id: string, confirmed: boolean) => Promise<boolean>>;
}

function recoveryActions(remaining = 0): RecoveryActions {
  return {
    transition: vi.fn(async () => undefined),
    cleanup: vi.fn(async () => ({ remaining })),
    finish: vi.fn(async () => true),
  };
}

const none = new Set<string>();

describe("recoverAcpLease", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("restores a preserved closing lease and leaves a running one", async () => {
    const actions = recoveryActions();
    const context = {
      preserved: new Set(["lease-1"]),
      retained: none,
      adopted: none,
    };
    await recoverAcpLease(leaseRecord({ state: "closing" }), context, actions);
    expect(actions.transition).toHaveBeenCalledWith("lease-1", "running");
    await recoverAcpLease(
      leaseRecord({ state: "cleanup_failed" }),
      context,
      actions,
    );
    await recoverAcpLease(leaseRecord(), context, actions);
    expect(actions.transition).toHaveBeenCalledTimes(2);
  });

  it("marks a retained lease as failed", async () => {
    const actions = recoveryActions();
    await recoverAcpLease(
      leaseRecord(),
      { preserved: none, retained: new Set(["lease-1"]), adopted: none },
      actions,
    );
    expect(actions.transition).toHaveBeenCalledWith(
      "lease-1",
      "cleanup_failed",
    );
  });

  it("cleans up with the recorded start unless the lease was adopted", async () => {
    const actions = recoveryActions();
    await recoverAcpLease(
      leaseRecord(),
      { preserved: none, retained: none, adopted: none },
      actions,
    );
    expect(actions.cleanup).toHaveBeenLastCalledWith(
      leaseRecord(),
      leaseRecord().since,
    );
    await recoverAcpLease(
      leaseRecord(),
      { preserved: none, retained: none, adopted: new Set(["lease-1"]) },
      actions,
    );
    expect(actions.cleanup).toHaveBeenLastCalledWith(leaseRecord(), null);
    expect(actions.finish).toHaveBeenLastCalledWith("lease-1", true);
  });

  it("fails the lease when cleanup throws", async () => {
    const actions = recoveryActions();
    actions.cleanup.mockRejectedValueOnce(new Error("x"));
    await recoverAcpLease(
      leaseRecord(),
      { preserved: none, retained: none, adopted: none },
      actions,
    );
    expect(actions.transition).toHaveBeenCalledWith(
      "lease-1",
      "cleanup_failed",
    );
  });
});

describe("cleanupAcpLease", () => {
  const cleanup = vi.fn();

  it("closes a verified lease and forgets its unverified mark", async () => {
    vi.mocked(closeLease).mockResolvedValue({ remaining: 0 });
    vi.mocked(settleManagedLocalOwner).mockResolvedValue(true);
    const unverified = new Set(["lease-1"]);
    const options = { unverified, cleanup, settleUnits: undefined };
    expect(await cleanupAcpLease(leaseRecord(), "s", options)).toEqual({
      remaining: 0,
    });
    expect(unverified.size).toBe(0);
    await cleanupAcpLease(leaseRecord(), "s", options);
    expect(closeLease).toHaveBeenCalledTimes(2);
  });

  it("refuses cleanup while the owner stays unverified", async () => {
    vi.mocked(settleManagedLocalOwner).mockResolvedValue(null);
    await expect(
      cleanupAcpLease(leaseRecord(), null, {
        unverified: new Set(["lease-1"]),
        cleanup,
        settleUnits: undefined,
      }),
    ).rejects.toThrow("unverified");
  });
});

describe("reconcileAcpLeases", () => {
  it("counts leases that stay held", async () => {
    const actions = {
      cleanup: vi
        .fn()
        .mockResolvedValueOnce({ remaining: 0 })
        .mockResolvedValueOnce({ remaining: 2 })
        .mockRejectedValueOnce(new Error("x")),
      finish: vi.fn(async (...args: [string, boolean]) => args[1]),
    };
    const records = [1, 2, 3].map((n) => leaseRecord({ instanceId: `l${n}` }));
    expect(await reconcileAcpLeases(records, actions)).toBe(2);
    expect(actions.finish).toHaveBeenCalledWith("l3", false);
  });
});
