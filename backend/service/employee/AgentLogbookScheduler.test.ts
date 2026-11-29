import { afterEach, expect, it, vi } from "vitest";

import { AgentLogbookScheduler } from "./AgentLogbookScheduler";

import type { PendingLogbookSession } from "@/backend/database/repositories/employee/AgentLogbookSessionRepository";
import type { AgentLogbookSchedulerDependencies } from "./AgentLogbookScheduler";

const mocks = vi.hoisted(() => ({ logged: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));

afterEach(() => {
  vi.useRealTimers();
});

const NOW = new Date("2026-01-01T12:00:00.000Z");

function session(
  overrides: Partial<PendingLogbookSession> = {},
): PendingLogbookSession {
  return {
    sessionId: "s1",
    agentId: "a1",
    kind: "person",
    chatId: "c",
    chatName: "n",
    lastActivityAt: "2026-01-01T11:00:00.000Z",
    through: 0,
    quietMinutes: 2,
    ...overrides,
  } as unknown as PendingLogbookSession;
}

function setup(
  pending: PendingLogbookSession[],
  options: { now?: () => Date; isWorking?: boolean } = {},
): {
  scheduler: AgentLogbookScheduler;
  summarize: ReturnType<typeof vi.fn>;
  pendingFn: ReturnType<typeof vi.fn>;
} {
  const summarize = vi.fn().mockResolvedValue({ status: "done", saved: 0 });
  const pendingFn = vi.fn().mockResolvedValue(pending);
  const scheduler = new AgentLogbookScheduler({
    store: { logbookSessions: () => ({ pending: pendingFn }) },
    summarizer: { summarize },
    isWorking: () => options.isWorking ?? false,
    ...(options.now ? { now: options.now } : {}),
  } as unknown as AgentLogbookSchedulerDependencies);
  return { scheduler, summarize, pendingFn };
}

it("summarizes due chats only", async () => {
  const { scheduler, summarize } = setup(
    [
      session(),
      session({ sessionId: "bad", lastActivityAt: "nonsense" }),
      session({ sessionId: "fresh", lastActivityAt: NOW.toISOString() }),
    ],
    { now: () => NOW },
  );

  await scheduler.runDue();

  expect(summarize).toHaveBeenCalledTimes(1);
  expect(summarize).toHaveBeenCalledWith(session());
});

it("waits while the agent is working", async () => {
  const { scheduler, summarize } = setup([session()], { isWorking: true });

  await scheduler.runDue();

  expect(summarize).not.toHaveBeenCalled();
});

it("retries after ten minutes when the answer was unusable", async () => {
  let current = NOW.getTime();
  const { scheduler, summarize } = setup([session()], {
    now: () => new Date(current),
  });
  summarize.mockResolvedValueOnce({ status: "retry" });

  await scheduler.runDue();
  await scheduler.runDue();
  expect(summarize).toHaveBeenCalledTimes(1);

  current += 10 * 60_000;
  await scheduler.runDue();
  expect(summarize).toHaveBeenCalledTimes(2);
  await scheduler.runDue();
  expect(summarize).toHaveBeenCalledTimes(3);
});

it("logs a failed summary and retries it later", async () => {
  const { scheduler, summarize } = setup([session()]);
  summarize.mockRejectedValueOnce(new Error("x"));

  await scheduler.runDue();
  await scheduler.runDue();

  expect(mocks.logged).toHaveBeenCalledWith(
    "AgentLogbookScheduler",
    expect.any(Error),
  );
  expect(summarize).toHaveBeenCalledTimes(1);
});

it("logs a failed look", async () => {
  const { scheduler, pendingFn } = setup([]);
  pendingFn.mockRejectedValueOnce(new Error("db"));

  await scheduler.runDue();

  expect(mocks.logged).toHaveBeenCalledWith(
    "AgentLogbookScheduler",
    expect.any(Error),
  );
});

it("does not start a look twice at once", async () => {
  const { scheduler, pendingFn } = setup([]);

  await Promise.all([scheduler.runDue(), scheduler.runDue()]);

  expect(pendingFn).toHaveBeenCalledTimes(1);
});

it("looks on a timer until it is shut down", async () => {
  vi.useFakeTimers();
  const { scheduler, pendingFn } = setup([]);

  scheduler.start();
  scheduler.start();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(pendingFn).toHaveBeenCalledTimes(1);

  await scheduler.shutdown();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(pendingFn).toHaveBeenCalledTimes(1);
  await scheduler.shutdown();
});
