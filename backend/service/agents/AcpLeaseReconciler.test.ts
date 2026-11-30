import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AcpLeaseReconciler } from "./AcpLeaseReconciler";
import { closeLease } from "./resources/AcpLeaseProcesses";

import type { AcpLeaseReconcilerHost } from "./AcpLeaseReconciler";
import type {
  AcpResourceOwner,
  AcpResourceRecord,
  AcpResourceState,
} from "@/definition/AcpResource";

vi.mock("./resources/AcpLeaseProcesses", () => ({ closeLease: vi.fn() }));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const closeLeaseMock = vi.mocked(closeLease);

function record(
  instanceId: string,
  state: AcpResourceState,
  runId: string | null = null,
): AcpResourceRecord {
  return {
    instanceId,
    state,
    runId,
    since: "2026-01-01T00:00:00.000Z",
  } as unknown as AcpResourceRecord;
}

interface Fixture {
  readonly host: AcpLeaseReconcilerHost;
  readonly save: ReturnType<typeof vi.fn>;
  readonly transition: ReturnType<typeof vi.fn>;
  readonly finish: Mock<AcpLeaseReconcilerHost["finish"]>;
  readonly active: Map<string, AcpResourceRecord>;
  readonly sessions: Map<string, never>;
  readonly unverified: Set<string>;
}

function fixture(): Fixture {
  const save = vi.fn(async () => {});
  const transition = vi.fn(async () => {});
  const finish = vi.fn<AcpLeaseReconcilerHost["finish"]>(async () => true);
  const active = new Map<string, AcpResourceRecord>();
  const sessions = new Map<string, never>();
  const unverified = new Set<string>();
  const host = {
    store: { save },
    active,
    sessions,
    unverifiedLocal: () => unverified,
    cleanup: {},
    settleUnits: undefined,
    persist: async <Result>(task: () => Promise<Result>) => task(),
    transition,
    finish,
  } as unknown as AcpLeaseReconcilerHost;
  return { host, save, transition, finish, active, sessions, unverified };
}

beforeEach(() => {
  closeLeaseMock.mockReset();
  closeLeaseMock.mockResolvedValue({ remaining: 0 });
});

describe("recoverStartup", () => {
  it("adopts legacy owners, keeps known leases and recovers each state", async () => {
    const { host, save, transition, finish, active } = fixture();
    const known = record("known", "running");
    const preservedClosing = record("preserved-closing", "closing");
    const preservedRunning = record("preserved-running", "running");
    const retained = record("retained", "running");
    const failing = record("failing", "running");
    closeLeaseMock.mockImplementation(async (lease) => {
      if (lease.instanceId === "failing") throw new Error("boom");
      return { remaining: lease.instanceId === "known" ? 1 : 0 };
    });
    const reconciler = new AcpLeaseReconciler(host);
    const owners = [
      { instanceId: "known" },
      { instanceId: "legacy" },
    ] as unknown as AcpResourceOwner[];
    await reconciler.recoverStartup(
      [known, preservedClosing, preservedRunning, retained, failing],
      owners,
      {
        preserved: new Set(["preserved-closing", "preserved-running"]),
        retained: new Set(["retained"]),
      },
    );
    expect(save).toHaveBeenCalledTimes(1);
    expect(active.get("legacy")?.state).toBe("starting");
    expect(closeLeaseMock).toHaveBeenCalledWith(
      active.get("legacy"),
      null,
      expect.anything(),
      undefined,
    );
    expect(transition).toHaveBeenCalledWith("preserved-closing", "running");
    expect(transition).not.toHaveBeenCalledWith("preserved-running", "running");
    expect(transition).toHaveBeenCalledWith("retained", "cleanup_failed");
    expect(transition).toHaveBeenCalledWith("failing", "cleanup_failed");
    expect(finish).toHaveBeenCalledWith("known", false);
    expect(finish).toHaveBeenCalledWith("legacy", true);
  });
});

describe("reconcile", () => {
  it("counts leases that stay uncertain and filters by run", async () => {
    const { host, finish, active, sessions } = fixture();
    active.set("a", record("a", "cleanup_failed", "run-1"));
    active.set("b", record("b", "cleanup_failed", "run-1"));
    active.set("c", record("c", "cleanup_failed", "run-2"));
    active.set("d", record("d", "running", "run-1"));
    active.set("e", record("e", "cleanup_failed", "run-1"));
    sessions.set("e", undefined as never);
    closeLeaseMock.mockImplementation(async (lease) => {
      if (lease.instanceId === "b") throw new Error("boom");
      return { remaining: 0 };
    });
    finish.mockImplementation(async (id) => id !== "a");
    const reconciler = new AcpLeaseReconciler(host);
    expect(await reconciler.reconcile("run-1")).toBe(1);
    expect(finish).toHaveBeenCalledWith("b", false);
    expect(finish).not.toHaveBeenCalledWith("c", expect.anything());
    expect(await reconciler.reconcile()).toBe(1);
  });
});

describe("cleanupRecord and settleChatLease", () => {
  it("refuses an unverified local owner", async () => {
    const { host, unverified } = fixture();
    unverified.add("x");
    await expect(
      new AcpLeaseReconciler(host).cleanupRecord(record("x", "running"), null),
    ).rejects.toThrow("unverified");
  });

  it("proves chat leases only for chat owners", async () => {
    const { host, active } = fixture();
    active.set("chat", record("chat", "cleanup_failed"));
    active.set("run", record("run", "cleanup_failed", "run-1"));
    const reconciler = new AcpLeaseReconciler(host);
    expect(await reconciler.settleChatLease("missing")).toBe(true);
    expect(await reconciler.settleChatLease("run")).toBe(false);
    expect(await reconciler.settleChatLease("chat")).toBe(true);
  });
});
