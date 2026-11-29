import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  hasEndedOwnedNamespace,
  settleOwnedNamespace,
} from "@/backend/agents/cli/CliOwnedNamespace";
import {
  endTaggedProcesses,
  readScopeSince,
} from "@/backend/agents/cli/CliProcessScan";
import {
  hasRunningWorkerUnit,
  settleRecordedWorkerUnit,
  settleWorkerUnits,
} from "@/backend/agents/cli/CliWorkerUnit";
import { settleManagedLocalOwner } from "@/backend/agents/local/LocalOwnerControl";
import { AcpCleanupUnconfirmedError } from "@/backend/error/AcpCleanupUnconfirmedError";
import { AgentError } from "@/backend/error/AgentErrors";

import {
  AgentToolPreflightError,
  AgentToolReadinessError,
} from "../tools/AgentToolReadinessError";
import { closingSession, leaseRecord } from "./AcpLeaseGroupBTestFixture";
import {
  closeLease,
  confirmFailedStart,
  endLeaseProcesses,
  hasEndedLeaseProcesses,
} from "./AcpLeaseProcesses";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/agents/cli/CliOwnedNamespace", () => ({
  hasEndedOwnedNamespace: vi.fn(),
  settleOwnedNamespace: vi.fn(),
}));
vi.mock("@/backend/agents/cli/CliProcessScan", () => ({
  endTaggedProcesses: vi.fn(),
  readScopeSince: vi.fn(),
}));
vi.mock("@/backend/agents/cli/CliWorkerUnit", () => ({
  hasRunningWorkerUnit: vi.fn(),
  settleRecordedWorkerUnit: vi.fn(),
  settleWorkerUnits: vi.fn(),
}));
vi.mock("@/backend/agents/local/LocalOwnerControl", () => ({
  settleManagedLocalOwner: vi.fn(),
}));

const namespace = { pid: 1, uid: 2, start: 3, boot: "b" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(settleManagedLocalOwner).mockResolvedValue(null);
});

describe("endLeaseProcesses", () => {
  it("scopes the scan by the recorded start when known", async () => {
    vi.mocked(endTaggedProcesses).mockResolvedValue({ found: 0, remaining: 0 });
    vi.mocked(readScopeSince).mockResolvedValue({ earliestStart: 5 });
    await endLeaseProcesses("i", null);
    expect(endTaggedProcesses).toHaveBeenLastCalledWith("i", null);
    await endLeaseProcesses("i", "2026-01-01");
    expect(endTaggedProcesses).toHaveBeenLastCalledWith("i", {
      earliestStart: 5,
    });
  });
});

describe("closeLease", () => {
  const cleanup = vi.fn(async () => ({ remaining: 7 }));

  it("lets a managed owner decide", async () => {
    vi.mocked(settleManagedLocalOwner).mockResolvedValueOnce(true);
    expect(await closeLease(leaseRecord(), null, cleanup)).toEqual({
      remaining: 0,
    });
    vi.mocked(settleManagedLocalOwner).mockResolvedValueOnce(false);
    expect(await closeLease(leaseRecord(), null, cleanup)).toEqual({
      remaining: 1,
    });
  });

  it("rethrows unrelated owner errors", async () => {
    vi.mocked(settleManagedLocalOwner).mockRejectedValue(new Error("x"));
    await expect(closeLease(leaseRecord(), null, cleanup)).rejects.toThrow("x");
    vi.mocked(settleManagedLocalOwner).mockRejectedValue(
      new AgentError("plan_closeout_failed"),
    );
    await expect(closeLease(leaseRecord(), null, cleanup)).rejects.toThrow();
  });

  it("falls back to evidence after a recoverable control error", async () => {
    vi.mocked(settleManagedLocalOwner).mockRejectedValue(
      new AgentError("plan_local_control_failed"),
    );
    expect(await closeLease(leaseRecord(), null, cleanup)).toEqual({
      remaining: 1,
    });
    vi.mocked(hasEndedOwnedNamespace).mockResolvedValue(true);
    vi.mocked(hasRunningWorkerUnit).mockResolvedValue(false);
    expect(await closeLease(leaseRecord({ namespace }), null, cleanup)).toEqual(
      {
        remaining: 0,
      },
    );
  });

  it("settles a recorded namespace", async () => {
    vi.mocked(settleOwnedNamespace).mockResolvedValueOnce(true);
    expect(await closeLease(leaseRecord({ namespace }), null, cleanup)).toEqual(
      {
        remaining: 0,
      },
    );
    vi.mocked(settleOwnedNamespace).mockResolvedValueOnce(false);
    expect(await closeLease(leaseRecord({ namespace }), null, cleanup)).toEqual(
      {
        remaining: 1,
      },
    );
  });

  it("releases a lease that never spawned", async () => {
    expect(
      await closeLease(
        leaseRecord({ lifecycle: "not_spawned" }),
        null,
        cleanup,
      ),
    ).toEqual({ remaining: 0 });
  });

  it("settles the units of a unit-bound lease", async () => {
    const bound = leaseRecord({ lifecycle: "process", workerUnit: "u" });
    const settleUnits = vi.fn(async () => 2);
    expect(await closeLease(bound, null, cleanup, settleUnits)).toEqual({
      remaining: 2,
    });
    vi.mocked(settleRecordedWorkerUnit).mockResolvedValueOnce(3);
    expect(await closeLease(bound, null, cleanup)).toEqual({ remaining: 3 });
    vi.mocked(settleRecordedWorkerUnit).mockResolvedValueOnce(0);
    vi.mocked(settleWorkerUnits).mockResolvedValueOnce(4);
    expect(await closeLease(bound, null, cleanup)).toEqual({ remaining: 4 });
  });

  it("uses the legacy closeout otherwise", async () => {
    expect(await closeLease(leaseRecord(), "s", cleanup)).toEqual({
      remaining: 7,
    });
    expect(cleanup).toHaveBeenCalledWith("lease-1", "s");
  });
});

describe("hasEndedLeaseProcesses", () => {
  it("needs an ended namespace and no running unit", async () => {
    expect(await hasEndedLeaseProcesses("i", undefined)).toBe(false);
    vi.mocked(hasEndedOwnedNamespace).mockResolvedValueOnce(false);
    expect(await hasEndedLeaseProcesses("i", namespace)).toBe(false);
    vi.mocked(hasEndedOwnedNamespace).mockResolvedValue(true);
    vi.mocked(hasRunningWorkerUnit).mockResolvedValueOnce(true);
    expect(await hasEndedLeaseProcesses("i", namespace)).toBe(false);
    vi.mocked(hasRunningWorkerUnit).mockResolvedValueOnce(false);
    expect(await hasEndedLeaseProcesses("i", namespace)).toBe(true);
  });
});

describe("confirmFailedStart", () => {
  const close = vi.fn(async () => ({ remaining: 0 }));
  const preflight = new AgentToolPreflightError(
    new AgentToolReadinessError("workspace", "failed", "not_installed"),
  );

  it("releases a start that provably spawned nothing", async () => {
    expect(
      await confirmFailedStart({
        error: null,
        native: null,
        isProven: true,
        close,
      }),
    ).toBe(true);
    expect(
      await confirmFailedStart({
        error: preflight,
        native: null,
        isProven: false,
        close,
      }),
    ).toBe(true);
  });

  it("follows the native session closeout", async () => {
    for (const isConfirmed of [true, false])
      expect(
        await confirmFailedStart({
          error: null,
          native: closingSession(isConfirmed),
          isProven: true,
          close,
        }),
      ).toBe(isConfirmed);
  });

  it("keeps the reservation after an unconfirmed cleanup error", async () => {
    expect(
      await confirmFailedStart({
        error: new AcpCleanupUnconfirmedError(),
        native: null,
        isProven: false,
        close,
      }),
    ).toBe(false);
  });

  it("closes by identity and treats a failure as unconfirmed", async () => {
    expect(
      await confirmFailedStart({
        error: null,
        native: null,
        isProven: false,
        close,
      }),
    ).toBe(true);
    expect(
      await confirmFailedStart({
        error: null,
        native: null,
        isProven: false,
        close: async () => ({ remaining: 1 }),
      }),
    ).toBe(false);
    expect(
      await confirmFailedStart({
        error: null,
        native: null,
        isProven: false,
        close: async () => {
          throw new Error("x");
        },
      }),
    ).toBe(false);
  });
});
