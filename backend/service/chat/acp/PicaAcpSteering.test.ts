import { beforeEach, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

const mocks = vi.hoisted(() => ({
  logCaughtError: vi.fn(),
}));

vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: <Result>(
    ...call: [string, () => Promise<Result>]
  ): Promise<Result> => call[1](),
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logCaughtError,
}));

import { PicaAcpSteering } from "./PicaAcpSteering";

import type { AcpSteerOutcome } from "@/backend/agents/acp/AcpChat";
import type { PicaAcpMessage } from "./PicaAcpSteering";

function messageOf(id: string): PicaAcpMessage {
  return { id, text: `text ${id}`, attachments: [] };
}

interface HostDouble {
  gate: Mock;
  status: Mock;
  isTurnRunning: Mock;
  deliver: Mock;
}

function hostOf(extras: Record<string, unknown> = {}): HostDouble {
  const base: HostDouble = {
    gate: vi.fn(<Result>(task: () => Promise<Result>) => task()),
    status: vi.fn(async (): Promise<void> => undefined),
    isTurnRunning: vi.fn(() => true),
    deliver: vi.fn(async (): Promise<AcpSteerOutcome> => "injected"),
    ...extras,
  };
  return base;
}

function statusesOf(host: HostDouble): string[] {
  return (host.status.mock.calls as Array<[string, string]>).map(
    ([id, status]) => `${id}:${status}`,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

it("refuses a message once the job is closed", async () => {
  const host = hostOf();
  const steering = new PicaAcpSteering(host);

  expect(steering.isAccepting()).toBe(true);
  await steering.stopIntake();

  expect(steering.isAccepting()).toBe(false);
  await expect(steering.accept(messageOf("a"))).resolves.toBeNull();
  expect(host.status).not.toHaveBeenCalled();
});

it("injects a steer into the running turn", async () => {
  const host = hostOf();
  const steering = new PicaAcpSteering(host);

  await expect(steering.accept(messageOf("a"))).resolves.toBe("pending");
  await steering.settle();

  expect(statusesOf(host)).toEqual(["a:pending", "a:delivered", "a:accepted"]);
  await expect(steering.next()).resolves.toBeNull();
  expect(steering.isAccepting()).toBe(false);
});

it("queues a steer for its own turn between turns", async () => {
  const host = hostOf({ isTurnRunning: vi.fn(() => false) });
  const steering = new PicaAcpSteering(host);

  await steering.accept(messageOf("a"));

  await expect(steering.next()).resolves.toEqual({
    origin: "pages",
    message: messageOf("a"),
  });
  expect(host.deliver).not.toHaveBeenCalled();
  expect(statusesOf(host)).toEqual(["a:pending", "a:followUp"]);
  steering.answered("a");
  await steering.close();
  expect(statusesOf(host)).toEqual(["a:pending", "a:followUp"]);
});

it("queues a deferred message even while a turn runs", async () => {
  const host = hostOf();
  const steering = new PicaAcpSteering(host);

  await steering.accept(messageOf("a"), true);

  await expect(steering.next()).resolves.toMatchObject({ origin: "pages" });
  expect(host.deliver).not.toHaveBeenCalled();
});

it("follows a turn the adapter started for a steer before the follow-ups", async () => {
  const outcomes: AcpSteerOutcome[] = ["promptRequired", "startedNewTurn"];
  const host = hostOf({
    deliver: vi.fn(async () => outcomes.shift() ?? "failed"),
  });
  const steering = new PicaAcpSteering(host);

  await steering.accept(messageOf("a"));
  await steering.accept(messageOf("b"));

  await expect(steering.next()).resolves.toEqual({
    origin: "adapter",
    message: messageOf("b"),
  });
  await expect(steering.next()).resolves.toEqual({
    origin: "pages",
    message: messageOf("a"),
  });
  await expect(steering.next()).resolves.toBeNull();
});

it("queues a steer the adapter reports as inactive", async () => {
  const host = hostOf({ deliver: vi.fn(async () => "inactive") });
  const steering = new PicaAcpSteering(host);

  await steering.accept(messageOf("a"));

  await expect(steering.next()).resolves.toMatchObject({ origin: "pages" });
});

it("marks a steer failed when the adapter reports a failure", async () => {
  const host = hostOf({ deliver: vi.fn(async () => "failed") });
  const steering = new PicaAcpSteering(host);

  await steering.accept(messageOf("a"));
  await steering.close();

  expect(statusesOf(host)).toEqual(["a:pending", "a:delivered", "a:failed"]);
});

it("marks a steer failed when delivery throws and logs a refused status", async () => {
  const failure = new Error("adapter");
  const statusFailure = new Error("database");
  const host = hostOf({
    deliver: vi.fn(async () => {
      throw failure;
    }),
  });
  host.status.mockImplementation(async (...call: [string, string]) => {
    if (call[1] === "failed") throw statusFailure;
  });
  const steering = new PicaAcpSteering(host);

  await steering.accept(messageOf("a"));
  await steering.settle();

  expect(mocks.logCaughtError).toHaveBeenCalledWith("PicaAcpSteering", failure);
  expect(mocks.logCaughtError).toHaveBeenCalledWith(
    "PicaAcpSteering",
    statusFailure,
  );
});

it("marks a steer failed when delivery throws and the status is stored", async () => {
  const host = hostOf({
    deliver: vi.fn(async () => {
      throw new Error("adapter");
    }),
  });
  const steering = new PicaAcpSteering(host);

  await steering.accept(messageOf("a"));
  await steering.settle();

  expect(statusesOf(host)).toContain("a:failed");
  expect(mocks.logCaughtError).toHaveBeenCalledTimes(1);
});

it("forgets a deferred message whose status was refused", async () => {
  const failure = new Error("database");
  const host = hostOf();
  host.status.mockImplementation(async (...call: [string, string]) => {
    if (call[1] === "followUp") throw failure;
  });
  const steering = new PicaAcpSteering(host);

  await steering.accept(messageOf("a"), true);
  await steering.close();

  expect(mocks.logCaughtError).toHaveBeenCalledWith("PicaAcpSteering", failure);
  expect(statusesOf(host)).not.toContain("a:failed");
});

it("settles again while a steer arrives during the queue pass", async () => {
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const host = hostOf();
  host.status.mockImplementation(async (...call: [string, string]) => {
    if (call[1] === "followUp") await hold;
  });
  const steering = new PicaAcpSteering(host);
  let isFirst = true;
  host.gate.mockImplementation(async <Result>(task: () => Promise<Result>) => {
    if (isFirst) {
      isFirst = false;
      await steering.accept(messageOf("late"), true);
      setTimeout(release, 0);
    }
    return task();
  });

  await expect(steering.next()).resolves.toMatchObject({
    origin: "pages",
    message: { id: "late" },
  });
});

it("fails every steer that did not end when the job closes", async () => {
  const host = hostOf({ deliver: vi.fn(async () => "startedNewTurn") });
  const steering = new PicaAcpSteering(host);

  await steering.accept(messageOf("a"));
  await steering.close();

  expect(statusesOf(host)).toEqual([
    "a:pending",
    "a:delivered",
    "a:followUp",
    "a:failed",
  ]);
  await expect(steering.accept(messageOf("b"))).resolves.toBeNull();
  await expect(steering.next()).resolves.toBeNull();
});
