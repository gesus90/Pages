import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentCatalogRepository } from "@/backend/database/repositories/agent/AgentCatalogRepository";
import { logDiagnostic } from "@/backend/logging/Logger";

import { AgentCatalogRefresh } from "./AgentCatalogRefresh";
import { AgentCatalogScheduler } from "./AgentCatalogScheduler";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));
vi.mock("@/backend/logging/LoggedOperation", () => ({
  loggedJob: async (
    ...[, , work]: readonly [string, string, () => Promise<unknown>]
  ) => work(),
}));

function fakeOf<T extends object>(
  type: { readonly prototype: T },
  members: Partial<T>,
): T {
  return Object.assign(Object.create(type.prototype), members);
}

const nextDue = vi.fn<AgentCatalogRepository["nextDue"]>();
const run = vi.fn<AgentCatalogRefresh["run"]>();
const shutdown = vi.fn<AgentCatalogRefresh["shutdown"]>();

function scheduler(): AgentCatalogScheduler {
  return new AgentCatalogScheduler(
    fakeOf(AgentCatalogRepository, { nextDue }),
    fakeOf(AgentCatalogRefresh, { run, shutdown }),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  nextDue.mockResolvedValue("c1");
  run.mockResolvedValue({
    models: [],
    intervalHours: 24,
    nextRefreshAt: null,
    attemptedAt: null,
    refreshedAt: null,
    errorCode: null,
  });
  shutdown.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("polling", () => {
  it("runs a due refresh once a minute and starts only once", async () => {
    const worker = scheduler();
    worker.start();
    worker.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("c1");
    await worker.shutdown();
  });

  it("restarts after a shutdown", async () => {
    const worker = scheduler();
    worker.start();
    await worker.shutdown();
    worker.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(1);
    await worker.shutdown();
  });
});

describe("running once", () => {
  it("does nothing when no connection is due", async () => {
    nextDue.mockResolvedValue(null);
    await scheduler().runOnce();
    expect(run).not.toHaveBeenCalled();
  });

  it("skips a run while another one is pending", async () => {
    let release: () => void = () => {};
    nextDue.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => {
            resolve(null);
          };
        }),
    );
    const worker = scheduler();
    const first = worker.runOnce();
    await worker.runOnce();
    expect(nextDue).toHaveBeenCalledTimes(1);
    release();
    await first;
  });

  it("does not refresh once the worker stopped during the lookup", async () => {
    const worker = scheduler();
    nextDue.mockImplementation(async () => {
      void worker.shutdown();
      return "c1";
    });
    await worker.runOnce();
    expect(run).not.toHaveBeenCalled();
    await worker.runOnce();
    expect(nextDue).toHaveBeenCalledTimes(1);
  });

  it("logs a failed refresh without its details", async () => {
    run.mockRejectedValue(new Error("secret provider detail"));
    await scheduler().runOnce();
    expect(logDiagnostic).toHaveBeenCalledWith(
      "AgentCatalogScheduler",
      "warn",
      "Pages model catalog refresh could not complete.",
    );
  });
});

describe("shutdown", () => {
  it("drains the executor and the running batch", async () => {
    let release: () => void = () => {};
    nextDue.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => {
            resolve(null);
          };
        }),
    );
    const worker = scheduler();
    const running = worker.runOnce();
    const stopping = worker.shutdown();
    release();
    await Promise.all([running, stopping]);
    expect(shutdown).toHaveBeenCalledTimes(1);
  });
});
