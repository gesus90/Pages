import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { AgentPlanOneShotScheduler } from "./AgentPlanOneShotScheduler";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: vi.fn(
    async (...[, work]: [string, () => Promise<unknown>]) => work(),
  ),
}));

function serviceOf(): {
  scheduleAfterSuccess: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
  deleteDue: ReturnType<typeof vi.fn>;
} {
  return {
    scheduleAfterSuccess: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined),
    deleteDue: vi.fn().mockResolvedValue(["plan-1"]),
  };
}

beforeEach(() => {
  vi.mocked(logCaughtError).mockClear();
});

describe("AgentPlanOneShotScheduler", () => {
  it("starts the check once and stops it", async () => {
    const service = serviceOf();
    const end = vi.fn();
    const timer = vi.fn<(check: () => void, intervalMs: number) => () => void>(
      () => end,
    );
    const scheduler = new AgentPlanOneShotScheduler({
      service: service as never,
      timer,
      intervalMs: 5,
    });
    scheduler.start();
    scheduler.start();
    expect(timer).toHaveBeenCalledTimes(1);
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 5);
    await vi.waitFor(() => expect(service.deleteDue).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const check = timer.mock.calls[0]?.[0];
    expect(check).toBeDefined();
    check?.();
    await vi.waitFor(() => expect(service.deleteDue).toHaveBeenCalledTimes(2));
    scheduler.stop();
    expect(end).toHaveBeenCalledTimes(1);
    scheduler.stop();
  });

  it("schedules after a newly succeeded run only", async () => {
    const service = serviceOf();
    const scheduler = new AgentPlanOneShotScheduler({
      service: service as never,
    });
    const make = (status: string): never =>
      stubOf({ planId: "plan-1", status });
    scheduler.runChanged(make("running"), make("succeeded"));
    scheduler.runChanged(make("succeeded"), make("succeeded"));
    scheduler.runChanged(make("running"), make("failed"));
    await vi.waitFor(() =>
      expect(service.scheduleAfterSuccess).toHaveBeenCalledTimes(1),
    );
    expect(service.scheduleAfterSuccess).toHaveBeenCalledWith("plan-1");
  });

  it("cancels the deadline when a run starts and logs failures", async () => {
    const service = serviceOf();
    const error = new Error("down");
    service.cancel.mockRejectedValue(error);
    const scheduler = new AgentPlanOneShotScheduler({
      service: service as never,
    });
    scheduler.runStarted(stubOf({ planId: "plan-1" }));
    await vi.waitFor(() =>
      expect(logCaughtError).toHaveBeenCalledWith(
        "AgentPlanOneShotScheduler",
        error,
      ),
    );
  });

  it("checks one at a time and survives errors", async () => {
    const service = serviceOf();
    let release: (value: string[]) => void = () => undefined;
    service.deleteDue.mockReturnValueOnce(
      new Promise<string[]>((resolve) => {
        release = resolve;
      }),
    );
    const scheduler = new AgentPlanOneShotScheduler({
      service: service as never,
    });
    const first = scheduler.check();
    expect(await scheduler.check()).toEqual([]);
    release(["a"]);
    expect(await first).toEqual(["a"]);
    const error = new Error("db");
    service.deleteDue.mockRejectedValueOnce(error);
    expect(await scheduler.check()).toEqual([]);
    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentPlanOneShotScheduler",
      error,
    );
    expect(await scheduler.check()).toEqual(["plan-1"]);
  });
});

describe("AgentPlanOneShotScheduler with the real timer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("checks at the interval until stopped", async () => {
    const service = serviceOf();
    const scheduler = new AgentPlanOneShotScheduler({
      service: service as never,
      intervalMs: 100,
    });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(250);
    const calls = service.deleteDue.mock.calls.length;
    expect(calls).toBeGreaterThanOrEqual(3);
    scheduler.stop();
    await vi.advanceTimersByTimeAsync(500);
    expect(service.deleteDue.mock.calls.length).toBe(calls);
  });

  it("uses the default interval", async () => {
    const service = serviceOf();
    const scheduler = new AgentPlanOneShotScheduler({
      service: service as never,
    });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(service.deleteDue.mock.calls.length).toBe(2);
    scheduler.stop();
  });
});
