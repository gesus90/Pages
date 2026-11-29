import { beforeEach, expect, it, vi } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";

import { AgentSessionSlots } from "./AgentSessionSlots";

const mocks = vi.hoisted(() => ({ logged: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));

function slots(perAgent: number, total: number): AgentSessionSlots {
  return new AgentSessionSlots(async () => ({ perAgent, total }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

it("grants places at once while there is room", async () => {
  const pool = slots(2, 3);

  const first = await pool.acquire("a");
  await pool.acquire("a");

  expect(first.hasWaited).toBe(false);
  expect(pool.running).toBe(2);
  expect(pool.waiting).toBe(0);
  expect(pool.canStart("a")).toBe(false);
  expect(pool.canStart("b")).toBe(true);
});

it("queues above the limit and grants on release", async () => {
  const pool = slots(1, 5);
  const first = await pool.acquire("a");
  const onQueued = vi.fn();

  const pending = pool.acquire("a", { onQueued });
  await Promise.resolve();
  await Promise.resolve();

  expect(onQueued).toHaveBeenCalledOnce();
  expect(pool.waiting).toBe(1);
  expect(pool.canStart("a")).toBe(false);
  first.release();
  first.release();
  const second = await pending;
  expect(second.hasWaited).toBe(true);
  expect(pool.running).toBe(1);
  second.release();
  expect(pool.running).toBe(0);
});

it("lets another agent pass a blocked waiter and keeps order per agent", async () => {
  const pool = slots(1, 2);
  await pool.acquire("a");
  const holdB = await pool.acquire("b");
  const order: string[] = [];
  void pool.acquire("a").then(() => order.push("a1"));
  void pool.acquire("a").then(() => order.push("a2"));
  const waitB = pool.acquire("b").then(() => order.push("b"));
  await vi.waitFor(() => expect(pool.waiting).toBe(3));

  holdB.release();
  await waitB;

  expect(order).toEqual(["b"]);
  expect(pool.waiting).toBe(2);
});

it("stops a wait through the signal and drains the rest", async () => {
  const pool = slots(1, 5);
  await pool.acquire("a");
  const controller = new AbortController();
  const stopped = pool.acquire("a", { signal: controller.signal });
  const stoppedResult = stopped.catch((error: unknown) => error);
  await vi.waitFor(() => expect(pool.waiting).toBe(1));

  controller.abort();

  expect(await stoppedResult).toBeInstanceOf(AgentEmployeeError);
  expect(pool.waiting).toBe(0);
});

it("refuses a request whose signal is already aborted", async () => {
  const controller = new AbortController();
  controller.abort();

  await expect(
    slots(1, 1).acquire("a", { signal: controller.signal }),
  ).rejects.toBeInstanceOf(AgentEmployeeError);
});

it("removes the abort listener once a waiter is granted", async () => {
  const pool = slots(1, 5);
  const first = await pool.acquire("a");
  const controller = new AbortController();
  const pending = pool.acquire("a", { signal: controller.signal });
  await vi.waitFor(() => expect(pool.waiting).toBe(1));

  first.release();
  await pending;
  controller.abort();

  expect(pool.waiting).toBe(0);
});

it("applies raised limits to waiting sessions", async () => {
  const pool = slots(1, 1);
  await pool.acquire("a");
  const pending = pool.acquire("b");
  await vi.waitFor(() => expect(pool.waiting).toBe(1));

  pool.apply({ perAgent: 1, total: 2 });

  expect((await pending).hasWaited).toBe(true);
});

it("skips a waiter whose agent is at its limit when draining", async () => {
  const pool = slots(1, 3);
  await pool.acquire("a");
  const pending = pool.acquire("a");
  await vi.waitFor(() => expect(pool.waiting).toBe(1));

  pool.apply({ perAgent: 1, total: 5 });

  expect(pool.waiting).toBe(1);
  void pending;
});

it("keeps the last limits when reading them fails", async () => {
  const failure = new Error("db");
  const pool = new AgentSessionSlots(async () => {
    throw failure;
  });

  const slot = await pool.acquire("a");

  expect(slot.hasWaited).toBe(false);
  expect(mocks.logged).toHaveBeenCalledWith("AgentSessionSlots", failure);
});

it("keeps counting an agent with several places", async () => {
  const pool = slots(3, 5);
  const first = await pool.acquire("a");
  await pool.acquire("a");

  first.release();

  expect(pool.running).toBe(1);
  expect(pool.canStart("a")).toBe(true);
});

it("ignores a late abort of a waiter that left the queue", async () => {
  const pool = slots(1, 5);
  const first = await pool.acquire("a");
  let abort = (): void => undefined;
  const fake = {
    aborted: false,
    addEventListener: (_: string, listener: () => void) => {
      abort = listener;
    },
    removeEventListener: () => undefined,
  };
  const signal = fake as unknown as AbortSignal;
  const pending = pool.acquire("a", { signal });
  await vi.waitFor(() => expect(pool.waiting).toBe(1));
  first.release();
  await pending;

  abort();

  expect(pool.waiting).toBe(0);
});

it("stops granting once the total limit is reached", async () => {
  const pool = slots(5, 1);
  const first = await pool.acquire("a");
  const grants: string[] = [];
  void pool.acquire("b").then(() => grants.push("b"));
  void pool.acquire("c").then(() => grants.push("c"));
  await vi.waitFor(() => expect(pool.waiting).toBe(2));

  first.release();
  await vi.waitFor(() => expect(grants).toEqual(["b"]));

  expect(pool.waiting).toBe(1);
});
