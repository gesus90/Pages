import { afterEach, expect, it, vi } from "vitest";

import { ChatRequestRegistry } from "./ChatRequestRegistry";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: vi.fn(
    async (origin: string, work: () => Promise<unknown>) => {
      void origin;
      return work();
    },
  ),
}));

afterEach(() => {
  vi.useRealTimers();
});

function waitForAbort(signal: AbortSignal): Promise<never> {
  return new Promise((resolve, reject) => {
    void resolve;
    if (signal.aborted) reject(new Error("aborted"));
    signal.addEventListener("abort", () => reject(new Error("aborted")));
  });
}

it("returns the result and frees the request", async () => {
  const registry = new ChatRequestRegistry();

  expect(await registry.run("u1", "r1", async () => "done")).toBe("done");
  expect(await registry.run("u1", "r1", async () => "again")).toBe("again");
});

it("rethrows an error of the work", async () => {
  const registry = new ChatRequestRegistry();

  await expect(
    registry.run("u1", "r1", async () => {
      throw new Error("boom");
    }),
  ).rejects.toThrow("boom");
});

it("refuses a second request of the same person and the same id", async () => {
  const registry = new ChatRequestRegistry();
  const first = registry.run("u1", "r1", (signal) => waitForAbort(signal));

  expect(() => registry.requireAdmission("u1", "r2")).toThrow("requestBusy");
  expect(() => registry.requireAdmission("u2", "r1")).toThrow("requestBusy");
  expect(() => registry.requireAdmission("u1", "r2", "session")).not.toThrow();
  expect(() => registry.requireAdmission("u2", "r2")).not.toThrow();
  registry.cancel("u1", "r1");
  await expect(first).rejects.toThrow("cancelled");
});

it("refuses person requests beyond the capacity", async () => {
  const registry = new ChatRequestRegistry({ timeoutMs: 1000, capacity: 1 });
  const first = registry.run("u1", "r1", (signal) => waitForAbort(signal));

  expect(() => registry.requireAdmission("u2", "r2")).toThrow("requestBusy");
  expect(() => registry.requireAdmission("u1", "r2", "session")).not.toThrow();
  await registry.shutdown();
  await expect(first).rejects.toThrow("cancelled");
});

it("lets sessions of one account run side by side", async () => {
  const registry = new ChatRequestRegistry({ timeoutMs: 1000, capacity: 1 });
  const first = registry.run("a", "s1", async () => 1, "session");
  const second = registry.run("a", "s2", async () => 2, "session");

  expect(await Promise.all([first, second])).toEqual([1, 2]);
});

it("ignores a cancellation of another user or an unknown request", async () => {
  const registry = new ChatRequestRegistry();
  const running = registry.run("u1", "r1", async () => {
    await Promise.resolve();
    return "ok";
  });

  registry.cancel("u2", "r1");
  registry.cancel("u1", "unknown");

  expect(await running).toBe("ok");
});

it("reports a cancelled request even when the work succeeds", async () => {
  const registry = new ChatRequestRegistry();
  const running = registry.run("u1", "r1", async () => "late");

  registry.cancel("u1", "r1");

  await expect(running).rejects.toThrow("cancelled");
});

it("aborts a request after its deadline", async () => {
  vi.useFakeTimers();
  const registry = new ChatRequestRegistry({ timeoutMs: 50, capacity: 1 });
  const running = registry.run("u1", "r1", (signal) => waitForAbort(signal));
  const outcome = expect(running).rejects.toThrow("timeout");

  await vi.advanceTimersByTimeAsync(60);
  await outcome;
});

it("starts background work through the database context", async () => {
  const registry = new ChatRequestRegistry();

  expect(await registry.start("u1", "r1", async () => "job")).toBe("job");
  await registry.shutdown();
  expect(() => registry.start("u1", "r2", async () => "no")).toThrow(
    "requestBusy",
  );
});

it("cancels person work only and accepts requests afterwards", async () => {
  const registry = new ChatRequestRegistry();
  const person = registry.run("u1", "p", (signal) => waitForAbort(signal));
  const session = registry.run(
    "u2",
    "s",
    async () => {
      await Promise.resolve();
      return "kept";
    },
    "session",
  );

  const cancelling = registry.cancelAll();
  expect(() => registry.requireAdmission("u3", "x")).toThrow("requestBusy");
  await cancelling;

  await expect(person).rejects.toThrow("cancelled");
  expect(await session).toBe("kept");
  expect(await registry.run("u1", "p2", async () => "again")).toBe("again");
});
