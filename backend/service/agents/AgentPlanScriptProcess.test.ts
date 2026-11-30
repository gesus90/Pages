import { Writable } from "node:stream";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { executeScriptProcess } from "./AgentPlanScriptProcess";

import type { ScriptProcessRequest } from "./AgentPlanScriptProcess";

const spawn = vi.hoisted(() =>
  vi.fn<(...args: [string, string[], { env: object }]) => unknown>(),
);
const prepareSharedAgentEnvironment = vi.hoisted(() => vi.fn());
const sshConfigOverlayArguments = vi.hoisted(() => vi.fn());
const captureOwnedNamespace = vi.hoisted(() => vi.fn());
const registerScriptPause = vi.hoisted(() => vi.fn());
const isScriptRunPaused = vi.hoisted(() => vi.fn());
const capture = vi.hoisted(() => ({
  interrupt: vi.fn(),
  wait: vi.fn(),
  confirmClosed: vi.fn(),
  result: vi.fn<(record: object, isConfirmed: boolean) => object>(),
  isExited: false,
}));
const deadline = vi.hoisted(() => ({
  close: vi.fn(),
  onExpire: undefined as undefined | (() => void),
}));

vi.mock("node:child_process", () => ({ spawn }));
vi.mock("@/backend/agents/cli/CliPausableDeadline", () => ({
  CliPausableDeadline: class {
    public readonly close = deadline.close;
    public constructor(...args: [number, () => void]) {
      deadline.onExpire = args[1];
    }
  },
}));
vi.mock("@/backend/agents/cli/AgentSharedEnvironment", () => ({
  prepareSharedAgentEnvironment,
}));
vi.mock("@/backend/agents/PlanRunTemporaryDirectory", () => ({
  planTemporaryMountDirectory: (scope: string) => `/tmp-mount/${scope}`,
}));
vi.mock("@/backend/agents/cli/CliOwnedNamespace", () => ({
  captureOwnedNamespace,
}));
vi.mock("@/backend/agents/cli/CliSshConfigOverlay", () => ({
  sshConfigOverlayArguments,
}));
vi.mock("./AgentPlanScriptPause", () => ({
  registerScriptPause,
  isScriptRunPaused,
}));
vi.mock("./AgentPlanScriptCapture", () => ({
  AgentPlanScriptCapture: class {
    public readonly interrupt = capture.interrupt;
    public readonly wait = capture.wait;
    public readonly confirmClosed = capture.confirmClosed;
    public readonly result = capture.result;
    public get isExited(): boolean {
      return capture.isExited;
    }
  },
}));
vi.mock("./AgentPlanScriptResources", () => ({
  scriptEnvironment: (input: object) => ({ BASE: "1", ...input }),
}));

interface FakeChild {
  pid: number | undefined;
  kill: ReturnType<typeof vi.fn>;
  stdin: { end: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> };
  stdout: { destroy: ReturnType<typeof vi.fn> };
  stderr: { destroy: ReturnType<typeof vi.fn> };
  stdio: unknown[];
}

function writableRelease(): Writable & { ended: string[] } {
  const ended: string[] = [];
  const release = new Writable({
    write: (...args: [unknown, unknown, () => void]) => args[2](),
  });
  const original = release.end.bind(release);
  release.end = ((chunk: string) => {
    ended.push(chunk);
    return original();
  }) as never;
  return Object.assign(release, { ended });
}

function childOf(extra: Partial<FakeChild> = {}): FakeChild {
  return {
    pid: 42,
    kill: vi.fn(),
    stdin: { end: vi.fn(), destroy: vi.fn() },
    stdout: { destroy: vi.fn() },
    stderr: { destroy: vi.fn() },
    stdio: [null, null, null, writableRelease()],
    ...extra,
  };
}

const RECORD: object = { directory: "/work", instanceId: "i" };

function requestOf(
  extra: Partial<ScriptProcessRequest> = {},
): ScriptProcessRequest {
  return {
    runId: "run",
    stepId: "step",
    record: RECORD as never,
    program: "/usr/bin/node",
    resources: "/res",
    sharedEnvironment: "/shared",
    input: "{}",
    timeoutSeconds: 3,
    signal: new AbortController().signal,
    claimStart: vi.fn(),
    save: vi.fn(() => Promise.resolve()),
    ...extra,
  };
}

let child: FakeChild;

beforeEach(() => {
  child = childOf();
  spawn.mockReset().mockReturnValue(child);
  prepareSharedAgentEnvironment.mockReset().mockResolvedValue(undefined);
  sshConfigOverlayArguments.mockReset().mockResolvedValue(["--ssh"]);
  captureOwnedNamespace.mockReset().mockResolvedValue({ ns: 1 });
  registerScriptPause.mockReset().mockResolvedValue(vi.fn());
  isScriptRunPaused.mockReset().mockReturnValue(false);
  for (const mock of [capture.interrupt, capture.wait, deadline.close])
    mock.mockReset();
  capture.wait.mockResolvedValue(undefined);
  capture.confirmClosed.mockReset().mockResolvedValue(true);
  capture.result.mockReset().mockImplementation((record, isConfirmed) => ({
    record,
    ok: isConfirmed,
  }));
  capture.isExited = false;
});

describe("executeScriptProcess", () => {
  it("starts the supervisor, releases it and returns the confirmed result", async () => {
    const request = requestOf({ environment: { EXTRA: "x" } });
    const result = (await executeScriptProcess(request)) as unknown as {
      record: { processId: number; namespace: object };
      ok: boolean;
    };
    expect(request.claimStart).toHaveBeenCalled();
    expect(request.save).toHaveBeenCalled();
    expect(result.ok).toBe(true);
    expect(result.record).toMatchObject({
      processId: 42,
      namespace: { ns: 1 },
    });
    const [command, args, options] = spawn.mock.calls[0];
    expect(command).toBe("/usr/bin/bwrap");
    expect(args).toContain("--ssh");
    expect(args[args.indexOf("/tmp") - 1]).toBe("/res");
    expect(options.env).toMatchObject({ BASE: "1", EXTRA: "x" });
    expect((child.stdio[3] as { ended: string[] }).ended).toEqual(["go\n"]);
    expect(child.stdin.end).toHaveBeenCalledWith("{}", "utf8");
    expect(registerScriptPause).toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    expect(child.stdout.destroy).toHaveBeenCalled();
    expect(deadline.close).toHaveBeenCalled();
  });

  it("mounts the temporary scope of the run when it has one", async () => {
    const scoped: object = { ...RECORD, temporaryScope: "scope" };
    const request = requestOf({
      record: scoped as never,
    });
    await executeScriptProcess(request);
    expect(spawn.mock.calls[0][1]).toContain("/tmp-mount/scope");
  });

  it("does not register a pause without a run", async () => {
    await executeScriptProcess(requestOf({ runId: undefined }));
    expect(registerScriptPause).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("stops before spawning when the run was cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      executeScriptProcess(requestOf({ signal: controller.signal })),
    ).rejects.toBeDefined();
    expect(spawn).not.toHaveBeenCalled();
    const second = new AbortController();
    prepareSharedAgentEnvironment.mockImplementation(() => {
      second.abort();
      return Promise.resolve();
    });
    await expect(
      executeScriptProcess(requestOf({ signal: second.signal })),
    ).rejects.toBeDefined();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("restores the umask when spawning fails", async () => {
    const before = process.umask();
    spawn.mockImplementation(() => {
      throw new Error("spawn");
    });
    await expect(executeScriptProcess(requestOf())).rejects.toThrow("spawn");
    expect(process.umask()).toBe(before);
  });
});

describe("executeScriptProcess interruptions", () => {
  it("interrupts when the signal aborts while running and when the deadline expires", async () => {
    const controller = new AbortController();
    capture.wait.mockImplementation(() => {
      controller.abort();
      deadline.onExpire?.();
      return Promise.resolve();
    });
    await executeScriptProcess(requestOf({ signal: controller.signal }));
    expect(capture.interrupt).toHaveBeenCalledWith("cancelled");
    expect(capture.interrupt).toHaveBeenCalledWith("timeout");
  });

  it("interrupts at once for a signal that aborted during startup", async () => {
    const controller = new AbortController();
    claimAbort(controller);
    await executeScriptProcess(requestOf({ signal: controller.signal }));
    expect(capture.interrupt).toHaveBeenCalledWith("cancelled");
  });

  it("interrupts when the release pipe fails", async () => {
    const release = writableRelease();
    child.stdio[3] = release;
    await executeScriptProcess(requestOf());
    release.emit("error", new Error("pipe"));
    expect(capture.interrupt).toHaveBeenCalledWith("io");
  });

  it.each([
    ["a missing process id", () => (child.pid = undefined), false],
    [
      "a failed namespace capture",
      () => captureOwnedNamespace.mockRejectedValue(new Error("x")),
      false,
    ],
    ["a missing release pipe", () => (child.stdio[3] = { on: vi.fn() }), true],
  ])("interrupts with io for %s", async (...[, arrange, isConfirmed]) => {
    arrange();
    const result = (await executeScriptProcess(requestOf())) as unknown as {
      ok: boolean;
    };
    expect(capture.interrupt).toHaveBeenCalledWith("io");
    expect(result.ok).toBe(isConfirmed);
  });
});

describe("executeScriptProcess cleanup", () => {
  it("kills a paused run with SIGKILL and skips the kill of an exited child", async () => {
    isScriptRunPaused.mockReturnValue(true);
    await executeScriptProcess(requestOf());
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    child.kill.mockClear();
    capture.isExited = true;
    await executeScriptProcess(requestOf());
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("escalates to SIGKILL when the child does not close in time", async () => {
    vi.useFakeTimers();
    try {
      capture.confirmClosed.mockImplementation(
        () =>
          new Promise<boolean>((resolve) => {
            setTimeout(() => resolve(true), 2500);
          }),
      );
      const pending = executeScriptProcess(requestOf());
      await vi.advanceTimersByTimeAsync(3000);
      await pending;
      expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not escalate when the child exited meanwhile", async () => {
    vi.useFakeTimers();
    try {
      capture.isExited = true;
      capture.confirmClosed.mockImplementation(
        () =>
          new Promise<boolean>((resolve) => {
            setTimeout(() => resolve(true), 2500);
          }),
      );
      const pending = executeScriptProcess(requestOf());
      await vi.advanceTimersByTimeAsync(3000);
      await pending;
      expect(child.kill).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports an unconfirmed closeout when confirming fails", async () => {
    capture.confirmClosed.mockRejectedValue(new Error("x"));
    const result = (await executeScriptProcess(requestOf())) as unknown as {
      ok: boolean;
    };
    expect(result.ok).toBe(false);
    expect(child.stderr.destroy).toHaveBeenCalled();
  });

  it("tolerates a child without pipes while cleaning up", async () => {
    child.stdin = undefined as never;
    child.stdout = undefined as never;
    child.stderr = undefined as never;
    child.stdio = [];
    await expect(executeScriptProcess(requestOf())).resolves.toBeDefined();
  });
});

function claimAbort(controller: AbortController): void {
  prepareSharedAgentEnvironment.mockResolvedValue(undefined);
  sshConfigOverlayArguments.mockImplementation(() => {
    controller.abort();
    return Promise.resolve([]);
  });
}
