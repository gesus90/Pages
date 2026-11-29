import { EventEmitter } from "node:events";

import { afterEach, expect, it, vi } from "vitest";

import { AgentShellJobs } from "./AgentShellJobs";

import type { AgentShellLaunch } from "./AgentShellLauncher";

const { spawn, wait } = vi.hoisted(() => ({
  spawn: vi.fn(),
  wait: vi.fn(),
}));

vi.mock("node:child_process", () => ({ spawn }));
vi.mock("node:timers/promises", () => ({ setTimeout: wait }));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

class FakeChild extends EventEmitter {
  public readonly stdout: EventEmitter | null = new EventEmitter();
  public readonly stderr: EventEmitter | null = new EventEmitter();
  public exitCode: number | null = null;
  public readonly kill = vi.fn(() => {
    this.end(null);
    return true;
  });

  public readonly pid: number | undefined;

  public constructor(pid: number | null = 4242) {
    super();
    this.pid = pid ?? undefined;
  }

  /** Ends the process like the operating system does. */
  public end(code: number | null): void {
    this.exitCode = code;
    this.emit("close", code);
  }
}

class StreamlessChild extends FakeChild {
  public override readonly stdout = null;
  public override readonly stderr = null;
}

const launch: AgentShellLaunch = {
  file: "/bin/sh",
  args: ["-c", "echo"],
  cwd: "/work",
  env: { PATH: "/usr/bin" },
};
const neverAborted = new AbortController().signal;

function start(child: FakeChild): FakeChild {
  spawn.mockReturnValueOnce(child);
  return child;
}

function goneError(code: string): Error {
  return Object.assign(new Error("kill"), { code });
}

/** Lets process.kill of the child's group end it, like the real signal does. */
function killEnds(child: FakeChild): void {
  vi.spyOn(process, "kill").mockImplementation(() => {
    child.end(null);
    return true;
  });
}

afterEach(() => {
  vi.useRealTimers();
});

it("runs a foreground command and joins stdout and stderr", async () => {
  const child = start(new FakeChild());
  const jobs = new AgentShellJobs();
  const pending = jobs.runForeground(launch, 1000, neverAborted);
  child.stdout?.emit("data", Buffer.from("out "));
  child.stderr?.emit("data", Buffer.from("err"));
  child.end(3);
  const result = await pending;
  expect(spawn).toHaveBeenCalledWith(
    "/bin/sh",
    ["-c", "echo"],
    expect.objectContaining({ cwd: "/work", detached: true }),
  );
  expect(result).toMatchObject({
    state: "exited",
    exitCode: 3,
    output: "out err",
    isTruncated: false,
  });
});

it("keeps only the newest output and reports the truncation", async () => {
  const child = start(new FakeChild());
  const pending = new AgentShellJobs().runForeground(
    launch,
    1000,
    neverAborted,
  );
  child.stdout?.emit("data", Buffer.from("a".repeat(150_000)));
  child.stdout?.emit("data", Buffer.from("b".repeat(100_000)));
  child.end(0);
  const result = await pending;
  expect(result.output).toHaveLength(200_000);
  expect(result.output.endsWith("b")).toBe(true);
  expect(result.isTruncated).toBe(true);
});

it("ends a command that exceeds its time limit", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const child = start(new FakeChild());
  const kill = vi.spyOn(process, "kill");
  killEnds(child);
  const pending = new AgentShellJobs().runForeground(
    launch,
    1000,
    neverAborted,
  );
  vi.advanceTimersByTime(1000);
  await expect(pending).resolves.toMatchObject({ state: "timedOut" });
  expect(kill).toHaveBeenCalledWith(-4242, "SIGKILL");
});

it("kills a foreground command when the turn is cancelled", async () => {
  const child = start(new FakeChild());
  killEnds(child);
  const controller = new AbortController();
  const pending = new AgentShellJobs().runForeground(
    launch,
    1000,
    controller.signal,
  );
  controller.abort();
  await expect(pending).resolves.toMatchObject({ state: "killed" });
});

it("falls back to the child when the group cannot be signalled", async () => {
  const child = start(new FakeChild());
  vi.spyOn(process, "kill").mockImplementation(() => {
    throw goneError("EPERM");
  });
  const controller = new AbortController();
  const pending = new AgentShellJobs().runForeground(
    launch,
    1000,
    controller.signal,
  );
  controller.abort();
  await pending;
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
});

it("does not signal a process that already exited or has no pid", async () => {
  const kill = vi.spyOn(process, "kill");
  const exited = start(new FakeChild());
  exited.exitCode = 0;
  const jobs = new AgentShellJobs();
  const controller = new AbortController();
  const first = jobs.runForeground(launch, 1000, controller.signal);
  controller.abort();
  exited.emit("close", 0);
  await first;
  const pidless = start(new FakeChild(null));
  const second = jobs.runForeground(launch, 1000, controller.signal);
  pidless.emit("close", 0);
  await second;
  expect(kill).not.toHaveBeenCalled();
});

it("records a spawn error as output and finishes once", async () => {
  const child = start(new StreamlessChild());
  const pending = new AgentShellJobs().runForeground(
    launch,
    1000,
    neverAborted,
  );
  child.emit("error", new Error("ENOENT"));
  child.end(null);
  await expect(pending).resolves.toMatchObject({
    exitCode: null,
    output: "ENOENT\n",
  });
});

it("reports a background run with offsets", async () => {
  const child = start(new FakeChild());
  const jobs = new AgentShellJobs();
  const id = jobs.startBackground(launch);
  expect(id).not.toBeNull();
  child.stdout?.emit("data", Buffer.from("hello"));
  expect(jobs.status(id ?? "")).toMatchObject({
    state: "running",
    output: "hello",
    offset: 5,
    hasDroppedOutput: false,
  });
  expect(jobs.status(id ?? "", 2)).toMatchObject({ output: "llo" });
  expect(jobs.status(id ?? "", 99)).toMatchObject({ output: "", offset: 5 });
  child.stdout?.emit("data", Buffer.from("x".repeat(200_000)));
  expect(jobs.status(id ?? "", 0)).toMatchObject({
    hasDroppedOutput: true,
    offset: 200_005,
  });
  expect(jobs.status("unknown")).toBeNull();
  child.end(0);
});

it("limits the running background runs to four", () => {
  const jobs = new AgentShellJobs();
  const children = [1, 2, 3, 4].map((pid) => start(new FakeChild(pid)));
  for (let index = 0; index < 4; index += 1)
    expect(jobs.startBackground(launch)).not.toBeNull();
  expect(jobs.startBackground(launch)).toBeNull();
  children[0]?.end(0);
  start(new FakeChild(9));
  expect(jobs.startBackground(launch)).not.toBeNull();
});

it("stops a running background run and an unknown one", async () => {
  const child = start(new FakeChild());
  const jobs = new AgentShellJobs();
  const id = jobs.startBackground(launch) ?? "";
  const kill = vi.spyOn(process, "kill").mockImplementationOnce(() => {
    child.end(null);
    return true;
  });
  kill.mockImplementationOnce(() => {
    throw goneError("ESRCH");
  });
  await expect(jobs.stop(id)).resolves.toBe(true);
  expect(jobs.status(id)).toMatchObject({ state: "killed" });
  await expect(jobs.stop("unknown")).resolves.toBe(false);
});

it("stops a finished run without signalling its state again", async () => {
  const child = start(new FakeChild());
  const jobs = new AgentShellJobs();
  const id = jobs.startBackground(launch) ?? "";
  child.end(0);
  vi.spyOn(process, "kill").mockImplementation(() => {
    throw goneError("ESRCH");
  });
  await expect(jobs.stop(id)).resolves.toBe(true);
  expect(jobs.status(id)).toMatchObject({ state: "exited" });
});

it("stops a run without a pid", async () => {
  const child = start(new FakeChild(null));
  const jobs = new AgentShellJobs();
  const id = jobs.startBackground(launch) ?? "";
  const stopping = jobs.stop(id);
  child.emit("close", 0);
  await expect(stopping).resolves.toBe(true);
});

it("fails when the process group does not vanish", async () => {
  let now = 1000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  wait.mockImplementation(async () => {
    now += 3000;
  });
  const child = start(new FakeChild());
  const jobs = new AgentShellJobs();
  const id = jobs.startBackground(launch) ?? "";
  vi.spyOn(process, "kill").mockImplementation(() => {
    child.end(null);
    return true;
  });
  await expect(jobs.stop(id)).rejects.toThrow("did not end");
  expect(wait).toHaveBeenCalledTimes(2);
});

it("rethrows an unexpected error while ending the group", async () => {
  const child = start(new FakeChild());
  const jobs = new AgentShellJobs();
  const id = jobs.startBackground(launch) ?? "";
  child.end(0);
  const kill = vi.spyOn(process, "kill");
  kill.mockImplementationOnce(() => {
    throw new Error("no code");
  });
  await expect(jobs.stop(id)).rejects.toThrow("no code");
  kill.mockImplementationOnce(() => {
    throw doubleOf<Error>("plain");
  });
  await expect(jobs.stop(id)).rejects.toBe("plain");
});

it("closes every run and forgets them", async () => {
  const jobs = new AgentShellJobs();
  const first = start(new FakeChild(1));
  const second = start(new FakeChild(2));
  const firstId = jobs.startBackground(launch) ?? "";
  jobs.startBackground(launch);
  first.end(0);
  second.end(0);
  vi.spyOn(process, "kill").mockImplementation(() => {
    throw goneError("ESRCH");
  });
  await jobs.close();
  expect(jobs.status(firstId)).toBeNull();
});
