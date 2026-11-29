import { setTimeout as delay } from "node:timers/promises";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";

import {
  AGENT_TOOL_CHECK_LIMIT,
  AGENT_TOOL_CHECK_RETRY_MS,
  AGENT_TOOL_READY_TTL_MS,
  AgentToolHealthGate,
} from "./AgentToolHealthGate";
import { agentToolDefinition } from "./AgentToolRegistry";

import type {
  AgentToolHealth,
  AgentToolHealthChecks,
  AgentToolLocation,
} from "./AgentToolContracts";

vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn() }));
vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));

const CODEX = agentToolDefinition("codex");
const NODE = agentToolDefinition("node");
const ADAPTER = agentToolDefinition("codex_acp");

const READY: AgentToolHealth = {
  status: "ready",
  diagnostic: "ready",
  version: "1.0.0",
};
const TRANSIENT: AgentToolHealth = {
  status: "failed",
  diagnostic: "execution_failed",
  version: null,
};
const LASTING: AgentToolHealth = {
  status: "missing_dependency",
  diagnostic: "not_installed",
  version: null,
};

function where(file: string): AgentToolLocation {
  return { file, source: "managed", release: null, version: null };
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup(options: { limit?: number } = {}): {
  gate: AgentToolHealthGate;
  check: ReturnType<typeof vi.fn<AgentToolHealthChecks["check"]>>;
  clock: { value: number };
} {
  const check = vi
    .fn<AgentToolHealthChecks["check"]>()
    .mockResolvedValue(READY);
  const clock = { value: 0 };
  const gate = new AgentToolHealthGate(
    { check },
    { ...options, now: () => clock.value },
  );
  return { gate, check, clock };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(delay).mockResolvedValue(undefined);
});

describe("AgentToolHealthGate caching", () => {
  it("exports the default limits", () => {
    expect(AGENT_TOOL_READY_TTL_MS).toBe(60_000);
    expect(AGENT_TOOL_CHECK_LIMIT).toBe(4);
    expect(AGENT_TOOL_CHECK_RETRY_MS).toBe(500);
  });

  it("answers from a fresh success and checks again after the lifetime", async () => {
    const { gate, check, clock } = setup();
    const signal = new AbortController().signal;
    await gate.check(CODEX, where("/a"), signal);
    await gate.check(CODEX, where("/a"), signal);
    expect(check).toHaveBeenCalledTimes(1);
    clock.value = AGENT_TOOL_READY_TTL_MS;
    await gate.check(CODEX, where("/a"), signal);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("keys by file and CLI generation", async () => {
    const { gate, check } = setup();
    const signal = new AbortController().signal;
    await gate.check(ADAPTER, where("/a"), signal);
    await gate.check(ADAPTER, where("/a"), signal, where("/cli"));
    await gate.check(ADAPTER, where("/b"), signal);
    expect(check).toHaveBeenCalledTimes(3);
  });

  it("uses the default clock and limits without options", async () => {
    const check = vi
      .fn<AgentToolHealthChecks["check"]>()
      .mockResolvedValue(READY);
    const gate = new AgentToolHealthGate({ check });
    const signal = new AbortController().signal;
    await gate.check(CODEX, where("/a"), signal);
    await gate.check(CODEX, where("/a"), signal);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("shares a running check and clears it afterwards", async () => {
    const { gate, check } = setup();
    const signal = new AbortController().signal;
    const gateOpen = deferred<AgentToolHealth>();
    check.mockReturnValueOnce(gateOpen.promise);
    const first = gate.check(CODEX, where("/a"), signal);
    const second = gate.check(CODEX, where("/a"), signal);
    gateOpen.resolve(READY);
    expect(await first).toBe(await second);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("leaves a replaced running entry alone when its check settles", async () => {
    const { gate, check } = setup();
    const signal = new AbortController().signal;
    const gateOpen = deferred<AgentToolHealth>();
    check.mockReturnValueOnce(gateOpen.promise);
    const first = gate.check(CODEX, where("/a"), signal);
    const running: unknown = Reflect.get(gate, "running");
    if (!(running instanceof Map)) throw new Error("running map expected");
    const replacement = new Promise<AgentToolHealth>(() => undefined);
    running.set(
      [...(running.keys() as IterableIterator<string>)][0],
      replacement,
    );
    gateOpen.resolve(READY);
    await first;
    expect([...running.values()]).toEqual([replacement]);
  });

  it("never keeps a failure", async () => {
    const { gate, check } = setup();
    const signal = new AbortController().signal;
    check.mockResolvedValue(LASTING);
    await gate.check(CODEX, where("/a"), signal);
    await gate.check(CODEX, where("/a"), signal);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("settles a rejected check and forgets it", async () => {
    const { gate, check } = setup();
    const signal = new AbortController().signal;
    check.mockRejectedValueOnce(new Error("crash"));
    await expect(gate.check(CODEX, where("/a"), signal)).rejects.toThrow(
      "crash",
    );
    await expect(gate.check(CODEX, where("/a"), signal)).resolves.toBe(READY);
  });

  it("forgets the kept successes of one tool only", async () => {
    const { gate, check } = setup();
    const signal = new AbortController().signal;
    await gate.check(CODEX, where("/a"), signal);
    await gate.check(ADAPTER, where("/a"), signal);
    gate.forget("codex");
    await gate.check(CODEX, where("/a"), signal);
    await gate.check(ADAPTER, where("/a"), signal);
    expect(check).toHaveBeenCalledTimes(3);
  });
});

describe("AgentToolHealthGate retry", () => {
  it("repeats a transient failure once and logs the first one", async () => {
    const { gate, check } = setup();
    check.mockResolvedValueOnce(TRANSIENT).mockResolvedValueOnce(READY);
    const health = await gate.check(
      CODEX,
      where("/a"),
      new AbortController().signal,
    );
    expect(health).toBe(READY);
    expect(delay).toHaveBeenCalledWith(500, undefined, expect.any(Object));
    expect(logEvent).toHaveBeenCalledOnce();
    expect(vi.mocked(logEvent).mock.calls[0]?.[0].metadata).toMatchObject({
      attempt: 1,
      willRetry: true,
    });
  });

  it("returns the second failure without another repeat", async () => {
    const { gate, check } = setup();
    check.mockResolvedValue(TRANSIENT);
    const health = await gate.check(
      CODEX,
      where("/a"),
      new AbortController().signal,
    );
    expect(health).toBe(TRANSIENT);
    expect(check).toHaveBeenCalledTimes(2);
    expect(vi.mocked(logEvent).mock.calls[1]?.[0].metadata).toMatchObject({
      attempt: 2,
      willRetry: false,
    });
  });

  it("does not repeat a lasting failure", async () => {
    const { gate, check } = setup();
    check.mockResolvedValue(LASTING);
    await gate.check(CODEX, where("/a"), new AbortController().signal);
    expect(check).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logEvent).mock.calls[0]?.[0].metadata).toMatchObject({
      willRetry: false,
    });
  });

  it("does not repeat after shutdown began during the check", async () => {
    const { gate, check } = setup();
    const controller = new AbortController();
    check.mockImplementation(() => {
      controller.abort();
      return Promise.resolve(TRANSIENT);
    });
    await gate.check(CODEX, where("/a"), controller.signal);
    expect(check).toHaveBeenCalledTimes(1);
    expect(delay).not.toHaveBeenCalled();
  });

  it("keeps the first result when shutdown ends the pause", async () => {
    const { gate, check } = setup();
    check.mockResolvedValue(TRANSIENT);
    vi.mocked(delay).mockRejectedValue(new Error("aborted"));
    const health = await gate.check(
      CODEX,
      where("/a"),
      new AbortController().signal,
    );
    expect(health).toBe(TRANSIENT);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("releases the place when a check throws", async () => {
    const { gate, check } = setup({ limit: 1 });
    const signal = new AbortController().signal;
    check.mockRejectedValueOnce(new Error("crash"));
    await expect(gate.check(CODEX, where("/a"), signal)).rejects.toThrow();
    await expect(gate.check(NODE, where("/b"), signal)).resolves.toBe(READY);
  });
});

describe("AgentToolHealthGate limit", () => {
  it("does not run a check when shutdown already began", async () => {
    const { gate, check } = setup();
    const controller = new AbortController();
    controller.abort();
    const health = await gate.check(CODEX, where("/a"), controller.signal);
    expect(health.diagnostic).toBe("execution_failed");
    expect(check).not.toHaveBeenCalled();
  });

  it("lets further checks wait for a free place", async () => {
    const { gate, check } = setup({ limit: 1 });
    const signal = new AbortController().signal;
    const gateOpen = deferred<AgentToolHealth>();
    check.mockReturnValueOnce(gateOpen.promise);
    const first = gate.check(CODEX, where("/a"), signal);
    const second = gate.check(NODE, where("/b"), signal);
    await Promise.resolve();
    expect(check).toHaveBeenCalledTimes(1);
    gateOpen.resolve(READY);
    await Promise.all([first, second]);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("gives up a waiting check at shutdown", async () => {
    const { gate, check } = setup({ limit: 1 });
    const gateOpen = deferred<AgentToolHealth>();
    check.mockReturnValueOnce(gateOpen.promise);
    const first = gate.check(CODEX, where("/a"), new AbortController().signal);
    const controller = new AbortController();
    const second = gate.check(NODE, where("/b"), controller.signal);
    await Promise.resolve();
    controller.abort();
    expect((await second).diagnostic).toBe("execution_failed");
    gateOpen.resolve(READY);
    await first;
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("ignores a late abort of an admitted check", async () => {
    const { gate, check } = setup({ limit: 1 });
    const gateOpen = deferred<AgentToolHealth>();
    check.mockReturnValueOnce(gateOpen.promise);
    const first = gate.check(CODEX, where("/a"), new AbortController().signal);
    const controller = new AbortController();
    vi.spyOn(controller.signal, "removeEventListener").mockImplementation(
      () => undefined,
    );
    const second = gate.check(NODE, where("/b"), controller.signal);
    await Promise.resolve();
    gateOpen.resolve(READY);
    await Promise.all([first, second]);
    controller.abort();
    expect(check).toHaveBeenCalledTimes(2);
  });
});
