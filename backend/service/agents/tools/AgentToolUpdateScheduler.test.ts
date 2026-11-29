import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError, logDiagnostic } from "@/backend/logging/Logger";

import {
  AGENT_TOOL_UPDATE_INTERVAL_MS,
  AgentToolUpdateScheduler,
} from "./AgentToolUpdateScheduler";

import type { AgentToolUpdateSearch } from "./AgentToolUpdateSearch";
import type { AgentToolUpdateSchedulerOptions } from "./AgentToolUpdateScheduler";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

const NOW = Date.parse("2026-03-01T12:00:00.000Z");

interface Doubles {
  readonly scheduler: AgentToolUpdateScheduler;
  readonly restore: ReturnType<typeof vi.fn>;
  readonly searchedAt: ReturnType<typeof vi.fn>;
  readonly isDue: ReturnType<typeof vi.fn>;
  readonly searchIfDue: ReturnType<
    typeof vi.fn<AgentToolUpdateSearch["searchIfDue"]>
  >;
}

function build(options?: AgentToolUpdateSchedulerOptions): Doubles {
  const restore = vi.fn().mockResolvedValue(undefined);
  const searchedAt = vi.fn().mockReturnValue(null);
  const isDue = vi.fn().mockReturnValue(true);
  const searchIfDue = vi
    .fn<AgentToolUpdateSearch["searchIfDue"]>()
    .mockResolvedValue(true);
  const scheduler = new AgentToolUpdateScheduler(
    { restore, searchedAt, isDue, searchIfDue },
    options,
  );
  return { scheduler, restore, searchedAt, isDue, searchIfDue };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AgentToolUpdateScheduler runIfDue", () => {
  it("restores, searches and reports a fresh search", async () => {
    const { scheduler, searchIfDue } = build({ intervalMs: 500 });
    expect(await scheduler.runIfDue()).toBe(true);
    expect(searchIfDue).toHaveBeenCalledWith(expect.any(AbortSignal), 500);
  });

  it("uses the daily interval by default", async () => {
    const { scheduler, searchIfDue } = build();
    await scheduler.runIfDue();
    expect(searchIfDue).toHaveBeenCalledWith(
      expect.any(AbortSignal),
      AGENT_TOOL_UPDATE_INTERVAL_MS,
    );
  });

  it("shares one running check between callers", async () => {
    const { scheduler, searchIfDue } = build();
    const [first, second] = await Promise.all([
      scheduler.runIfDue(),
      scheduler.runIfDue(),
    ]);
    expect([first, second]).toEqual([true, true]);
    expect(searchIfDue).toHaveBeenCalledOnce();
  });

  it("does not search after an abort", async () => {
    const { scheduler, searchIfDue, restore } = build();
    let finish: () => void = () => undefined;
    restore.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const run = scheduler.runIfDue();
    const stopped = scheduler.shutdown();
    finish();
    expect(await run).toBe(false);
    await stopped;
    expect(searchIfDue).not.toHaveBeenCalled();
  });

  it("leaves a replaced pending run alone when one ends", async () => {
    const { scheduler, searchIfDue } = build();
    const other = Promise.resolve(false);
    searchIfDue.mockImplementation(() => {
      Reflect.set(scheduler, "pendingRun", other);
      return Promise.resolve(true);
    });
    expect(await scheduler.runIfDue()).toBe(true);
    expect(Reflect.get(scheduler, "pendingRun")).toBe(other);
  });

  it("logs a failed search and reports no search", async () => {
    const { scheduler, searchIfDue } = build();
    const error = new Error("down");
    searchIfDue.mockRejectedValue(error);
    expect(await scheduler.runIfDue()).toBe(false);
    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentToolUpdateScheduler",
      error,
    );
    expect(logDiagnostic).toHaveBeenCalled();
  });
});

describe("AgentToolUpdateScheduler schedule", () => {
  it("retries soon while a search is due and keeps ticking", async () => {
    const { scheduler, searchIfDue } = build({ busyRetryMs: 5_000 });
    scheduler.start();
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(searchIfDue).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(searchIfDue).toHaveBeenCalledTimes(2);
    await scheduler.shutdown();
  });

  it("retries soon when no search time is known", async () => {
    const { scheduler, searchIfDue, isDue } = build({ busyRetryMs: 5_000 });
    isDue.mockReturnValue(false);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(searchIfDue).toHaveBeenCalledTimes(2);
    await scheduler.shutdown();
  });

  it("retries soon for an unreadable or elapsed search time", async () => {
    const { scheduler, searchIfDue, isDue, searchedAt } = build({
      busyRetryMs: 5_000,
      now: () => NOW,
    });
    isDue.mockReturnValue(false);
    searchedAt.mockReturnValueOnce("garbage");
    scheduler.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(searchIfDue).toHaveBeenCalledTimes(2);
    searchedAt.mockReturnValue(new Date(NOW - 10 * 86_400_000).toISOString());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(searchIfDue).toHaveBeenCalledTimes(3);
    await scheduler.shutdown();
  });

  it("waits for the remaining interval, capped and not below a second", async () => {
    const { scheduler, searchIfDue, isDue, searchedAt } = build({
      intervalMs: 10_000,
      maxDelayMs: 4_000,
      now: () => NOW,
    });
    isDue.mockReturnValue(false);
    searchedAt.mockReturnValue(new Date(NOW).toISOString());
    scheduler.start();
    await vi.advanceTimersByTimeAsync(3_999);
    expect(searchIfDue).toHaveBeenCalledOnce();
    searchedAt.mockReturnValue(new Date(NOW - 9_999).toISOString());
    await vi.advanceTimersByTimeAsync(1);
    expect(searchIfDue).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(999);
    expect(searchIfDue).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(searchIfDue).toHaveBeenCalledTimes(3);
    await scheduler.shutdown();
  });

  it("uses the system clock when none is given", async () => {
    const { scheduler, isDue, searchedAt, searchIfDue } = build({
      intervalMs: 3_000,
    });
    isDue.mockReturnValue(false);
    searchedAt.mockReturnValue(new Date(NOW).toISOString());
    scheduler.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(searchIfDue).toHaveBeenCalledTimes(2);
    await scheduler.shutdown();
  });

  it("stops ticking after a shutdown during the first check", async () => {
    const { scheduler, searchIfDue } = build();
    scheduler.start();
    const stopped = scheduler.shutdown();
    await stopped;
    await vi.advanceTimersByTimeAsync(AGENT_TOOL_UPDATE_INTERVAL_MS);
    expect(searchIfDue).not.toHaveBeenCalled();
  });

  it("clears a pending timer on shutdown", async () => {
    const { scheduler, searchIfDue } = build();
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    await scheduler.shutdown();
    await vi.advanceTimersByTimeAsync(AGENT_TOOL_UPDATE_INTERVAL_MS);
    expect(searchIfDue).toHaveBeenCalledOnce();
  });

  it("replaces a timer armed by a restarted schedule", async () => {
    const { scheduler, restore, searchIfDue } = build({ busyRetryMs: 5_000 });
    let finish: () => void = () => undefined;
    restore.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    scheduler.start();
    void scheduler.shutdown();
    scheduler.start();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(searchIfDue.mock.calls.length).toBeGreaterThan(0);
    await scheduler.shutdown();
  });
});
