import { expect, it } from "vitest";

import {
  PICA_SESSION_IDLE_MILLISECONDS,
  PicaAcpSessionGates,
} from "./PicaAcpSessionGates";

function clockedGates(): {
  readonly gates: PicaAcpSessionGates;
  readonly advance: (milliseconds: number) => void;
} {
  let current = 1_000_000;
  return {
    advance: (milliseconds) => {
      current += milliseconds;
    },
    gates: new PicaAcpSessionGates({ now: () => current }),
  };
}

it("runs tasks of one conversation in order on one gate", async () => {
  const { gates } = clockedGates();
  const order: string[] = [];
  const first = gates.run(
    "s1",
    async () => {
      await Promise.resolve();
      order.push("first");
      return 1;
    },
    () => false,
  );
  const second = gates.run(
    "s1",
    async () => {
      order.push("second");
      return 2;
    },
    () => false,
  );
  await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
  expect(order).toEqual(["first", "second"]);
  expect(gates.size).toBe(1);
});

function deferred(): {
  readonly promise: Promise<void>;
  readonly finish: () => void;
} {
  let finish: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { finish, promise };
}

it("releases a gate only when no task is pending", async () => {
  const { gates } = clockedGates();
  gates.release("unknown");
  const task = deferred();
  const running = gates.run(
    "s1",
    () => task.promise,
    () => false,
  );
  gates.release("s1");
  expect(gates.size).toBe(1);
  task.finish();
  await running;
  gates.release("s1");
  expect(gates.size).toBe(0);
});

it("sweeps idle gates but keeps busy, pending and recent ones", async () => {
  const { advance, gates } = clockedGates();
  const idle = (): boolean => false;
  await gates.run("idle", async () => 1, idle);
  await gates.run("busy", async () => 1, idle);
  await gates.run("recent", async () => 1, idle);
  const task = deferred();
  const pending = gates.run("pending", () => task.promise, idle);
  advance(PICA_SESSION_IDLE_MILLISECONDS);
  await gates.run(
    "recent",
    async () => 1,
    (sessionId) => sessionId === "busy",
  );
  expect(gates.size).toBe(3);
  gates.sweep(() => false);
  expect(gates.size).toBe(3);
  advance(60_000);
  gates.sweep(() => false);
  expect(gates.size).toBe(2);
  task.finish();
  await pending;
});

it("uses the default clock and idle time", async () => {
  const gates = new PicaAcpSessionGates();
  await gates.run(
    "s1",
    async () => 1,
    () => false,
  );
  expect(gates.size).toBe(1);
});

it("accepts a custom idle time", async () => {
  let current = 100_000;
  const gates = new PicaAcpSessionGates({
    idleMilliseconds: 10,
    now: () => current,
  });
  await gates.run(
    "s1",
    async () => 1,
    () => false,
  );
  current += 70_000;
  gates.sweep(() => false);
  expect(gates.size).toBe(0);
});
