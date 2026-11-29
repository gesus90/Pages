import { setTimeout as delay } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  agentToolDependencyClosure,
  AgentToolExclusiveQueue,
  inspectAgentTool,
  publishedAgentToolLocation,
  rollbackAgentTool,
  runAgentToolStartupInventory,
} from "./AgentToolInventory";
import { AgentToolReadinessError } from "./AgentToolReadinessError";
import { agentToolDefinition } from "./AgentToolRegistry";
import { AgentToolStates } from "./AgentToolStates";

import type { AgentToolId } from "@/definition/AgentTools";
import type {
  AgentToolHealth,
  AgentToolLocation,
  AgentToolStorage,
} from "./AgentToolContracts";
import type { AgentToolState } from "./AgentToolStates";

vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn() }));

const CODEX = agentToolDefinition("codex");
const SIGNAL = new AbortController().signal;

function where(file: string, version: string | null = null): AgentToolLocation {
  return { file, source: "managed", release: null, version };
}

function stateOf(health: AgentToolHealth): AgentToolState {
  return { location: null, health, dependency: null, checkedAt: null };
}

const READY: AgentToolHealth = {
  status: "ready",
  diagnostic: "ready",
  version: "1.2.3",
};
const BROKEN: AgentToolHealth = {
  status: "failed",
  diagnostic: "execution_failed",
  version: null,
};

beforeEach(() => {
  vi.mocked(delay).mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("agentToolDependencyClosure", () => {
  it("adds every transitive dependency once", () => {
    expect([...agentToolDependencyClosure(["chromium"])].sort()).toEqual([
      "bubblewrap",
      "chromium",
      "node",
      "playwright_mcp",
    ]);
  });
});

describe("inspectAgentTool", () => {
  it("checks the managed generation and takes over the checked version", async () => {
    const check = vi.fn().mockResolvedValue(READY);
    const system = vi.fn();
    const state = await inspectAgentTool({
      id: "codex",
      files: { current: () => Promise.resolve(where("/managed")) },
      system,
      health: { check },
      signal: SIGNAL,
    });
    expect(system).not.toHaveBeenCalled();
    expect(state.location).toMatchObject({
      file: "/managed",
      version: "1.2.3",
    });
    expect(state.health).toBe(READY);
    expect(state.dependency).toBeNull();
  });

  it("falls back to the system installation", async () => {
    const check = vi.fn().mockResolvedValue(READY);
    const state = await inspectAgentTool({
      id: "codex",
      files: { current: () => Promise.resolve(null) },
      system: () => Promise.resolve(where("/system")),
      health: { check },
      signal: SIGNAL,
    });
    expect(state.location?.file).toBe("/system");
  });

  it("reports a tool that is installed nowhere", async () => {
    const check = vi.fn();
    const state = await inspectAgentTool({
      id: "codex",
      files: { current: () => Promise.resolve(null) },
      system: () => Promise.resolve(null),
      health: { check },
      signal: SIGNAL,
    });
    expect(check).not.toHaveBeenCalled();
    expect(state.location).toBeNull();
    expect(state.health.diagnostic).toBe("not_installed");
  });
});

describe("publishedAgentToolLocation", () => {
  const checked = where("/gen", "2.0.0");

  it("re-reads the published generation of the same file", async () => {
    const current = { ...where("/gen", "old"), previousRelease: "/older" };
    const result = await publishedAgentToolLocation(
      { current: () => Promise.resolve(current) },
      CODEX,
      checked,
    );
    expect(result).toEqual({ ...current, version: "2.0.0" });
  });

  it("keeps the location when another file is published", async () => {
    const result = await publishedAgentToolLocation(
      { current: () => Promise.resolve(where("/other")) },
      CODEX,
      checked,
    );
    expect(result).toBe(checked);
  });

  it("keeps the location when nothing is published", async () => {
    const result = await publishedAgentToolLocation(
      { current: () => Promise.resolve(null) },
      CODEX,
      checked,
    );
    expect(result).toBe(checked);
  });

  it("keeps the location when the pointer cannot be read", async () => {
    const result = await publishedAgentToolLocation(
      { current: () => Promise.reject(new Error("io")) },
      CODEX,
      checked,
    );
    expect(result).toBe(checked);
  });
});

describe("rollbackAgentTool", () => {
  function rollbackFiles(previous: AgentToolLocation | null): Pick<
    AgentToolStorage,
    "previous" | "activate" | "current"
  > & {
    activate: ReturnType<typeof vi.fn<AgentToolStorage["activate"]>>;
  } {
    return {
      previous: () => Promise.resolve(previous),
      activate: vi.fn<AgentToolStorage["activate"]>().mockResolvedValue(),
      current: () => Promise.resolve(null),
    };
  }

  it("refuses without a retained generation", async () => {
    await expect(
      rollbackAgentTool({
        id: "codex",
        files: rollbackFiles(null),
        health: { check: vi.fn() },
        signal: SIGNAL,
      }),
    ).rejects.toBeInstanceOf(AgentToolReadinessError);
  });

  it("refuses a retained generation that is not ready", async () => {
    const files = rollbackFiles(where("/prev"));
    await expect(
      rollbackAgentTool({
        id: "codex",
        files,
        health: { check: vi.fn().mockResolvedValue(BROKEN) },
        signal: SIGNAL,
      }),
    ).rejects.toMatchObject({ diagnostic: "rollback_failed" });
    expect(files.activate).not.toHaveBeenCalled();
  });

  it("activates a ready retained generation", async () => {
    const files = rollbackFiles(where("/prev"));
    const state = await rollbackAgentTool({
      id: "codex",
      files,
      health: { check: vi.fn().mockResolvedValue(READY) },
      signal: SIGNAL,
    });
    expect(files.activate).toHaveBeenCalledOnce();
    expect(state.location).toMatchObject({ file: "/prev", version: "1.2.3" });
    expect(state.health).toBe(READY);
  });
});

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function translated(error: unknown): AgentToolReadinessError {
  return new AgentToolReadinessError(
    "codex",
    "failed",
    error instanceof Error ? "execution_failed" : "not_installed",
  );
}

describe("AgentToolExclusiveQueue", () => {
  it("runs an operation and forgets it", async () => {
    const queue = new AgentToolExclusiveQueue();
    const operation = deferred();
    const run = queue.run({
      id: "codex",
      mode: "manage",
      states: new AgentToolStates(),
      operation: () => operation.promise,
      onError: translated,
    });
    await Promise.resolve();
    expect(queue.has("codex")).toBe(true);
    expect(queue.values()).toHaveLength(1);
    operation.resolve();
    await run;
    expect(queue.has("codex")).toBe(false);
    expect(queue.values()).toEqual([]);
  });

  it("translates an unexpected error and passes a readiness error on", async () => {
    const queue = new AgentToolExclusiveQueue();
    const states = new AgentToolStates();
    await expect(
      queue.run({
        id: "codex",
        mode: "ensure",
        states,
        operation: () => Promise.reject(new Error("boom")),
        onError: translated,
      }),
    ).rejects.toMatchObject({ diagnostic: "execution_failed" });
    const own = new AgentToolReadinessError("codex", "failed", "removed");
    await expect(
      queue.run({
        id: "codex",
        mode: "ensure",
        states,
        operation: () => Promise.reject(own),
        onError: translated,
      }),
    ).rejects.toBe(own);
  });

  it("leaves a replaced pending entry alone", async () => {
    const queue = new AgentToolExclusiveQueue();
    const operation = deferred();
    const run = queue.run({
      id: "codex",
      mode: "manage",
      states: new AgentToolStates(),
      operation: () => operation.promise,
      onError: translated,
    });
    await Promise.resolve();
    const pending: unknown = Reflect.get(queue, "pending");
    if (!(pending instanceof Map)) throw new Error("pending map expected");
    pending.delete("codex");
    operation.resolve();
    await run;
    expect(queue.has("codex")).toBe(false);
  });
});

describe("AgentToolExclusiveQueue behind a running operation", () => {
  async function queued(
    first: "inspect" | "ensure" | "manage",
    second: "inspect" | "ensure" | "manage",
    states: AgentToolStates = new AgentToolStates(),
    firstFails = false,
  ): Promise<number> {
    const queue = new AgentToolExclusiveQueue();
    const running = deferred();
    let secondRuns = 0;
    const one = queue
      .run({
        id: "codex",
        mode: first,
        states,
        operation: () => running.promise,
        onError: translated,
      })
      .catch(() => undefined);
    await Promise.resolve();
    const two = queue.run({
      id: "codex",
      mode: second,
      states,
      operation: () => {
        secondRuns += 1;
        return Promise.resolve();
      },
      onError: translated,
    });
    if (firstFails) running.reject(new Error("first failed"));
    else running.resolve();
    await Promise.all([one, two]);
    return secondRuns;
  }

  it("shares the outcome with an inspection", async () => {
    expect(await queued("manage", "inspect")).toBe(0);
  });

  it("always runs a management action next", async () => {
    expect(await queued("ensure", "manage")).toBe(1);
  });

  it("shares a finished readiness check with an ensure", async () => {
    expect(await queued("ensure", "ensure")).toBe(0);
  });

  it("runs an ensure behind an inspection that did not find it ready", async () => {
    expect(await queued("inspect", "ensure")).toBe(1);
  });

  it("shares a ready inspection with an ensure", async () => {
    const states = new AgentToolStates();
    states.set("codex", stateOf(READY));
    expect(await queued("inspect", "ensure", states)).toBe(0);
  });

  it("goes on after a failed predecessor", async () => {
    expect(await queued("manage", "manage", new AgentToolStates(), true)).toBe(
      1,
    );
  });
});

interface Startup {
  readonly ensure: ReturnType<typeof vi.fn<(id: AgentToolId) => Promise<void>>>;
  readonly inspect: ReturnType<
    typeof vi.fn<(id: AgentToolId) => Promise<void>>
  >;
}

function startup(
  states: Partial<Record<AgentToolId, AgentToolState>>,
  options: {
    locks?: () => Promise<boolean>;
    signal?: AbortSignal;
    enabled?: readonly AgentToolId[];
    withLocks?: boolean;
  } = {},
): { run: () => Promise<void> } & Startup {
  const ensure = vi
    .fn<(id: AgentToolId) => Promise<void>>()
    .mockResolvedValue();
  const inspect = vi
    .fn<(id: AgentToolId) => Promise<void>>()
    .mockResolvedValue();
  const isLocked = options.locks;
  const run = (): Promise<void> =>
    runAgentToolStartupInventory({
      tools: STARTUP_TOOLS.map((id) => agentToolDefinition(id)),
      enabled: new Set(options.enabled ?? ["node", "codex"]),
      states: { get: (id) => states[id] },
      files: options.withLocks === false ? {} : { isLocked },
      signal: options.signal ?? SIGNAL,
      ensure,
      inspect,
    });
  return { run, ensure, inspect };
}

const STARTUP_TOOLS: readonly AgentToolId[] = [
  "node",
  "codex",
  "codex_acp",
  "chromium",
];

const UPDATING = stateOf({
  status: "failed",
  diagnostic: "update_running",
  version: null,
});

describe("runAgentToolStartupInventory", () => {
  it("probes in order, ensuring enabled tools and inspecting others", async () => {
    const probes = startup({});
    await probes.run();
    expect(probes.ensure.mock.calls.map(([id]) => id)).toEqual([
      "node",
      "codex",
    ]);
    expect(probes.inspect.mock.calls.map(([id]) => id)).toEqual([
      "codex_acp",
      "chromium",
    ]);
  });

  it("stops at shutdown", async () => {
    const controller = new AbortController();
    controller.abort();
    const probes = startup({}, { signal: controller.signal });
    await probes.run();
    expect(probes.ensure).not.toHaveBeenCalled();
  });

  it("probes a tool changed elsewhere once more when the change ended", async () => {
    const probes = startup(
      { codex: UPDATING },
      { locks: () => Promise.resolve(false) },
    );
    await probes.run();
    expect(probes.ensure.mock.calls.map(([id]) => id)).toEqual([
      "node",
      "codex",
      "codex",
    ]);
  });

  it("follows the dependency of a tool whose dependency is changing", async () => {
    const probes = startup(
      {
        codex_acp: { ...stateOf(BROKEN), dependency: "codex" },
        codex: UPDATING,
      },
      { locks: () => Promise.resolve(false) },
    );
    await probes.run();
    expect(probes.inspect.mock.calls.map(([id]) => id)).toEqual([
      "codex_acp",
      "chromium",
      "codex_acp",
    ]);
  });

  it("does not re-probe a tool whose dependency is not changing", async () => {
    const probes = startup({
      codex_acp: { ...stateOf(BROKEN), dependency: "node" },
      node: stateOf(READY),
    });
    await probes.run();
    expect(probes.inspect).toHaveBeenCalledTimes(2);
  });
});

describe("runAgentToolStartupInventory waiting for foreign changes", () => {
  it("waits until the lock is released", async () => {
    const locks = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    const probes = startup({ codex: UPDATING }, { locks });
    await probes.run();
    expect(delay).toHaveBeenCalledWith(2_000, undefined, { signal: SIGNAL });
    expect(probes.ensure).toHaveBeenCalledTimes(3);
  });

  it("treats a missing lock check as released", async () => {
    const probes = startup({ codex: UPDATING }, { withLocks: false });
    await probes.run();
    expect(probes.ensure).toHaveBeenCalledTimes(3);
  });

  it("checks a combination lock once for the CLI and its adapter", async () => {
    const locks = vi.fn<() => Promise<boolean>>().mockResolvedValue(false);
    const probes = startup({ codex: UPDATING, codex_acp: UPDATING }, { locks });
    await probes.run();
    expect(locks).toHaveBeenCalledTimes(1);
  });

  it("gives up when the lock is held beyond the limit", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.mocked(delay).mockImplementation(() => {
      vi.advanceTimersByTime(3 * 60_000);
      return Promise.resolve(undefined);
    });
    const probes = startup(
      { codex: UPDATING },
      { locks: () => Promise.resolve(true) },
    );
    await probes.run();
    expect(probes.ensure).toHaveBeenCalledTimes(2);
  });

  it("gives up when the wait or the lock check fails", async () => {
    const probes = startup(
      { codex: UPDATING },
      { locks: () => Promise.reject(new Error("unreadable")) },
    );
    await probes.run();
    expect(probes.ensure).toHaveBeenCalledTimes(2);
  });

  it("does not probe again when shutdown came during the wait", async () => {
    const controller = new AbortController();
    const probes = startup(
      { codex: UPDATING },
      {
        signal: controller.signal,
        locks: () => {
          controller.abort();
          return Promise.resolve(false);
        },
      },
    );
    await probes.run();
    expect(probes.ensure).toHaveBeenCalledTimes(2);
  });
});
