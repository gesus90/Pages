import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";

import { RunnerHistoryRecovery } from "./RunnerHistoryRecovery";

import type { RunnerHistoryRecoveryRepository } from "@/backend/database/repositories/runner/RunnerHistoryRecoveryRepository";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));

interface RepositoryDouble {
  readonly pendingConnections: ReturnType<typeof vi.fn>;
  readonly restore: ReturnType<typeof vi.fn>;
  readonly hasPending: ReturnType<typeof vi.fn>;
}

function repositoryDouble(): RepositoryDouble {
  return {
    pendingConnections: vi.fn().mockResolvedValue([]),
    restore: vi.fn().mockResolvedValue(0),
    hasPending: vi.fn().mockResolvedValue(false),
  };
}

function recoveryFor(
  double: RepositoryDouble,
  options?: { readonly shouldRecover?: boolean },
): RunnerHistoryRecovery {
  return new RunnerHistoryRecovery(
    double as unknown as RunnerHistoryRecoveryRepository,
    options,
  );
}

describe("RunnerHistoryRecovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(logEvent).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not resume when recovery is disabled", async () => {
    const double = repositoryDouble();

    recoveryFor(double, { shouldRecover: false });
    await vi.advanceTimersByTimeAsync(0);

    expect(double.pendingConnections).not.toHaveBeenCalled();
  });

  it("resumes every pending connection at construction", async () => {
    const double = repositoryDouble();
    double.pendingConnections.mockResolvedValue(["a", "b"]);

    recoveryFor(double);
    await vi.advanceTimersByTimeAsync(0);

    expect(double.restore).toHaveBeenCalledWith("a");
    expect(double.restore).toHaveBeenCalledWith("b");
  });

  it("logs when the pending connections cannot be read", async () => {
    const double = repositoryDouble();
    double.pendingConnections.mockRejectedValue(new Error("down"));

    recoveryFor(double);
    await vi.advanceTimersByTimeAsync(0);

    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "runner.history.recovery_start_failed",
      }),
    );
  });

  it("shares a running import of the same connection", async () => {
    const double = repositoryDouble();
    const recovery = recoveryFor(double, { shouldRecover: false });

    await Promise.all([recovery.restore("a"), recovery.restore("a")]);

    expect(double.restore).toHaveBeenCalledTimes(1);
  });

  it("schedules no retry when nothing is pending", async () => {
    const double = repositoryDouble();
    const recovery = recoveryFor(double, { shouldRecover: false });

    await recovery.restore("a");
    await vi.advanceTimersByTimeAsync(60_000);

    expect(double.restore).toHaveBeenCalledTimes(1);
  });

  it("retries quickly after progress and slowly without progress", async () => {
    const double = repositoryDouble();
    double.hasPending.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    double.restore.mockResolvedValueOnce(3).mockResolvedValueOnce(0);
    const recovery = recoveryFor(double, { shouldRecover: false });

    await recovery.restore("a");
    await vi.advanceTimersByTimeAsync(249);
    expect(double.restore).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(double.restore).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(double.restore).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(double.restore).toHaveBeenCalledTimes(3);
  });

  it("logs and retries after a failure", async () => {
    const double = repositoryDouble();
    double.restore.mockRejectedValueOnce(new Error("down"));
    const recovery = recoveryFor(double, { shouldRecover: false });

    await recovery.restore("a");

    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "runner.history.recovery_retry",
        metadata: { connectionId: "a" },
      }),
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(double.restore).toHaveBeenCalledTimes(2);
  });

  it("replaces a scheduled retry by an explicit restore", async () => {
    const double = repositoryDouble();
    double.hasPending.mockResolvedValueOnce(true);
    const recovery = recoveryFor(double, { shouldRecover: false });

    await recovery.restore("a");
    await recovery.restore("a");
    await vi.advanceTimersByTimeAsync(60_000);

    expect(double.restore).toHaveBeenCalledTimes(2);
  });
});
