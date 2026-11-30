import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

import { PLAN_SCRIPT_BYTES } from "@/definition/AgentPlanScript";

import { AgentPlanScriptCapture } from "./AgentPlanScriptCapture";

import type { ChildProcess } from "node:child_process";
import type { AgentPlanScriptRun } from "@/definition/AgentPlanScript";

interface FakeChild {
  readonly child: ChildProcess;
  readonly emitter: EventEmitter;
  readonly stdout: EventEmitter;
  readonly stderr: EventEmitter;
  readonly stdin: EventEmitter;
}

function fakeChild(): FakeChild {
  const emitter = new EventEmitter();
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const stdin = new EventEmitter();
  Object.assign(emitter, { stdout, stderr, stdin });
  return {
    child: emitter as unknown as ChildProcess,
    emitter,
    stdout,
    stderr,
    stdin,
  };
}

const record = { instanceId: "script" } as unknown as AgentPlanScriptRun;

function exit(
  fake: FakeChild,
  code: number | null,
  signal: string | null,
): void {
  fake.emitter.emit("exit", code, signal);
  fake.emitter.emit("close");
}

afterEach(() => {
  vi.useRealTimers();
});

describe("AgentPlanScriptCapture results", () => {
  it("returns the text of a clean exit", async () => {
    const fake = fakeChild();
    const capture = new AgentPlanScriptCapture(fake.child);
    fake.stdout.emit("data", Buffer.from("out"));
    fake.stderr.emit("data", Buffer.from("a\u0001b"));
    exit(fake, 0, null);
    await capture.wait();

    expect(capture.isExited).toBe(true);
    expect(await capture.confirmClosed()).toBe(true);
    expect(capture.result(record, true)).toMatchObject({
      instanceId: "script",
      stdout: "out",
      stderr: "a b",
      exitCode: 0,
      signal: null,
      failure: null,
      closeout: "confirmed",
    });
  });

  it("reports a failed exit and a signal", () => {
    const failed = fakeChild();
    const failedCapture = new AgentPlanScriptCapture(failed.child);
    exit(failed, 2, null);
    const signalled = fakeChild();
    const signalCapture = new AgentPlanScriptCapture(signalled.child);
    exit(signalled, null, "SIGKILL");

    expect(failedCapture.result(record, true).failure).toBe("exit");
    expect(signalCapture.result(record, true)).toMatchObject({
      failure: "signal",
      signal: "SIGKILL",
    });
  });

  it("reports unconfirmed cleanup", () => {
    const fake = fakeChild();
    const capture = new AgentPlanScriptCapture(fake.child);
    exit(fake, 0, null);

    expect(capture.result(record, false)).toMatchObject({
      failure: "cleanup",
      closeout: "failed",
    });
  });

  it("rejects malformed UTF-8 on either stream", () => {
    const fake = fakeChild();
    const capture = new AgentPlanScriptCapture(fake.child);
    fake.stdout.emit("data", Buffer.from([0xff]));
    const other = fakeChild();
    const otherCapture = new AgentPlanScriptCapture(other.child);
    other.stderr.emit("data", Buffer.from([0xff]));

    expect(capture.result(record, true)).toMatchObject({
      stdout: null,
      failure: "encoding",
    });
    expect(otherCapture.result(record, true)).toMatchObject({
      stdout: "",
      stderr: "",
      failure: "encoding",
    });
  });

  it("withholds output that holds credentials", () => {
    const fake = fakeChild();
    const capture = new AgentPlanScriptCapture(fake.child);
    fake.stdout.emit("data", Buffer.from("password=hunter2"));

    expect(capture.result(record, true)).toMatchObject({
      stdout: null,
      failure: "credentials",
    });
  });
});

describe("AgentPlanScriptCapture interruptions", () => {
  it("keeps the first interruption and wakes the waiter", async () => {
    const fake = fakeChild();
    const capture = new AgentPlanScriptCapture(fake.child);

    capture.interrupt("timeout");
    capture.interrupt("cancelled");
    await capture.wait();

    expect(capture.result(record, true).failure).toBe("timeout");
  });

  it("interrupts at a spawn error", async () => {
    const fake = fakeChild();
    const capture = new AgentPlanScriptCapture(fake.child);
    fake.emitter.emit("error", new Error("spawn"));
    await capture.wait();

    expect(capture.isExited).toBe(true);
    expect(capture.result(record, true).failure).toBe("spawn");
  });

  it("interrupts when a stream passes its limit", () => {
    const out = fakeChild();
    const outCapture = new AgentPlanScriptCapture(out.child);
    out.stdout.emit("data", Buffer.alloc(PLAN_SCRIPT_BYTES.stdout + 1));
    const err = fakeChild();
    const errCapture = new AgentPlanScriptCapture(err.child);
    err.stderr.emit("data", Buffer.alloc(PLAN_SCRIPT_BYTES.stderr));
    err.stderr.emit("data", Buffer.alloc(1));

    expect(outCapture.result(record, true).failure).toBe("output_limit");
    expect(errCapture.result(record, true).failure).toBe("output_limit");
  });

  it("interrupts at stream errors but not at a closed stdin", () => {
    const fake = fakeChild();
    const capture = new AgentPlanScriptCapture(fake.child);
    fake.stdin.emit(
      "error",
      Object.assign(new Error("pipe"), { code: "EPIPE" }),
    );
    exit(fake, 0, null);
    expect(capture.result(record, true).failure).toBeNull();

    const stdin = fakeChild();
    const stdinCapture = new AgentPlanScriptCapture(stdin.child);
    stdin.stdin.emit("error", Object.assign(new Error("io"), { code: "EIO" }));
    expect(stdinCapture.result(record, true).failure).toBe("io");

    const stdout = fakeChild();
    const stdoutCapture = new AgentPlanScriptCapture(stdout.child);
    stdout.stdout.emit("error", new Error("io"));
    expect(stdoutCapture.result(record, true).failure).toBe("io");

    const stderr = fakeChild();
    const stderrCapture = new AgentPlanScriptCapture(stderr.child);
    stderr.stderr.emit("error", new Error("io"));
    expect(stderrCapture.result(record, true).failure).toBe("io");
  });

  it("works for a child without streams", () => {
    const emitter = new EventEmitter();
    const capture = new AgentPlanScriptCapture(
      emitter as unknown as ChildProcess,
    );
    emitter.emit("exit", 0, null);

    expect(capture.result(record, true)).toMatchObject({
      stdout: "",
      failure: null,
    });
  });
});

describe("AgentPlanScriptCapture closure", () => {
  it("gives up waiting for the close after the deadline", async () => {
    vi.useFakeTimers();
    const fake = fakeChild();
    const capture = new AgentPlanScriptCapture(fake.child);
    const confirmed = capture.confirmClosed();
    await vi.advanceTimersByTimeAsync(3500);

    expect(await confirmed).toBe(false);
  });

  it("does not confirm a close without a reported exit", async () => {
    const fake = fakeChild();
    const capture = new AgentPlanScriptCapture(fake.child);
    fake.emitter.emit("close");

    expect(await capture.confirmClosed()).toBe(false);
  });
});
