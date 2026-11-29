import { expect, it, vi } from "vitest";

import { ConversationObserverMonitor } from "./ConversationObserverMonitor";

import type { Mock } from "vitest";
import type { ConversationObserverRunRepository } from "@/backend/database/repositories/conversation/ConversationObserverRunRepository";

type Runs = ConversationObserverRunRepository;
type Latest = Awaited<ReturnType<Runs["latest"]>>;

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

interface Harness {
  readonly runs: {
    readonly latest: Mock<Runs["latest"]>;
    readonly health: Mock<Runs["health"]>;
  };
  readonly health: Mock<Runs["health"]>;
  readonly monitor: ConversationObserverMonitor;
}

function monitorOf(latest: Latest): Harness {
  const health = vi.fn<Runs["health"]>(async () =>
    doubleOf<Awaited<ReturnType<Runs["health"]>>>({ calls: 1 }),
  );
  const runs = { latest: vi.fn<Runs["latest"]>(async () => latest), health };
  return {
    runs,
    health,
    monitor: new ConversationObserverMonitor(
      runs,
      () => new Date("2026-01-02T00:00:00.000Z"),
    ),
  };
}

function runOf(state: string, errorCode: string | null = null): Latest[number] {
  return doubleOf<Latest[number]>({ state, errorCode, kind: "routing" });
}

it("reports no failure when the newest call succeeded", async () => {
  const { monitor, runs } = monitorOf([
    runOf("succeeded"),
    runOf("failed", "x"),
  ]);

  expect(await monitor.status("c1")).toEqual({
    consecutiveFailures: 0,
    lastFailure: null,
  });
  expect(runs.latest).toHaveBeenCalledWith("c1", 20);
});

it("counts the failures since the last success", async () => {
  const { monitor } = monitorOf([
    runOf("failed", "timeout"),
    runOf("refused", "pica_disabled"),
    runOf("succeeded"),
  ]);

  const status = await monitor.status("c1");

  expect(status.consecutiveFailures).toBe(2);
  expect(status.lastFailure).not.toBeNull();
});

it("counts every call when none succeeded", async () => {
  const { monitor } = monitorOf([runOf("failed", "a"), runOf("failed", "b")]);

  expect((await monitor.status("c1")).consecutiveFailures).toBe(2);
});

it("reports nothing without calls", async () => {
  const { monitor } = monitorOf([]);

  expect(await monitor.status("c1")).toEqual({
    consecutiveFailures: 0,
    lastFailure: null,
  });
});

it("reads the health of the last 24 hours", async () => {
  const { monitor, health } = monitorOf([]);

  await monitor.health();

  expect(health).toHaveBeenCalledWith("2026-01-01T00:00:00.000Z");
});

it("uses the clock by default", async () => {
  const health = vi.fn(async () =>
    doubleOf<Awaited<ReturnType<Runs["health"]>>>({}),
  );
  const monitor = new ConversationObserverMonitor({
    latest: vi.fn(async () => []),
    health,
  });

  await monitor.health();

  expect(health).toHaveBeenCalledTimes(1);
});
