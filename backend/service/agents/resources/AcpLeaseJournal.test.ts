import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import {
  finishAcpLease,
  saveAcpActive,
  transitionAcpLease,
} from "./AcpLeaseJournal";
import {
  closingSession,
  leaseRecord,
  memoryStore,
} from "./AcpLeaseGroupBTestFixture";

import type { AcpLeaseJournalContext } from "./AcpLeaseJournal";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function journalContext(): AcpLeaseJournalContext {
  return {
    store: memoryStore(),
    active: new Map(),
    sessions: new Map(),
    persist: (task) => task(),
    storageFailed: vi.fn(),
    markStorageProblem: vi.fn(),
    wake: vi.fn(),
  };
}

describe("AcpLeaseJournal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("saves an active lease and reports a failed write", async () => {
    const context = journalContext();
    const record = leaseRecord();
    await saveAcpActive(record, context);
    expect(context.active.get("lease-1")).toBe(record);
    const failure = new Error("disk");
    vi.mocked(context.store.save).mockRejectedValueOnce(failure);
    await saveAcpActive(record, context);
    expect(context.storageFailed).toHaveBeenCalledWith(record, failure);
  });

  it("transitions a known lease with or without a step", async () => {
    const context = journalContext();
    await transitionAcpLease("lease-1", "idle", undefined, context);
    expect(context.store.save).not.toHaveBeenCalled();
    context.active.set("lease-1", leaseRecord());
    await transitionAcpLease("lease-1", "idle", undefined, context);
    await transitionAcpLease("lease-1", "closing", "step-2", context);
    expect(context.active.get("lease-1")).toMatchObject({
      state: "closing",
      stepId: "step-2",
    });
    expect(vi.mocked(context.store.save).mock.calls[0]?.[0]).toMatchObject({
      state: "idle",
      stepId: "step-1",
    });
  });

  it("treats a missing lease as released and wakes the queue", async () => {
    const context = journalContext();
    expect(await finishAcpLease("lease-1", true, context)).toBe(true);
    expect(context.wake).toHaveBeenCalledOnce();
  });

  it("removes a confirmed lease", async () => {
    const context = journalContext();
    context.active.set("lease-1", leaseRecord());
    context.sessions.set("lease-1", closingSession(true));
    expect(await finishAcpLease("lease-1", true, context)).toBe(true);
    expect(context.active.size).toBe(0);
    expect(context.sessions.size).toBe(0);
  });

  it("marks an unconfirmed lease as cleanup_failed", async () => {
    const context = journalContext();
    context.active.set("lease-1", leaseRecord());
    expect(await finishAcpLease("lease-1", false, context)).toBe(false);
    expect(context.active.get("lease-1")?.state).toBe("cleanup_failed");
  });

  it("keeps the lease when its removal fails", async () => {
    const context = journalContext();
    context.active.set("lease-1", leaseRecord());
    vi.mocked(context.store.remove).mockRejectedValueOnce(new Error("db"));
    expect(await finishAcpLease("lease-1", true, context)).toBe(false);
    expect(logCaughtError).toHaveBeenCalled();
    expect(context.markStorageProblem).toHaveBeenCalledOnce();
    expect(context.active.get("lease-1")?.state).toBe("cleanup_failed");
  });
});
