import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentToolOperationLog } from "./AgentToolOperationLog";

import type {
  AgentToolId,
  AgentToolOperationView,
} from "@/definition/AgentTools";
import type { AgentToolStorage } from "./AgentToolContracts";

function operation(
  overrides: Partial<AgentToolOperationView> = {},
): AgentToolOperationView {
  return {
    action: "update",
    state: "running",
    phase: "installing_cli",
    diagnostic: null,
    retryAction: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: null,
    ...overrides,
  };
}

type Persist = (id: AgentToolId, view: AgentToolOperationView) => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-01T10:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("AgentToolOperationLog lifecycle", () => {
  it("starts, advances and ends an operation of several tools", () => {
    const persist = vi.fn<Persist>();
    const log = new AgentToolOperationLog(persist);
    expect(log.get("codex")).toBeNull();
    log.start(["codex", "codex_acp"], "update", "resolving");
    expect(log.get("codex")).toMatchObject({
      action: "update",
      state: "running",
      phase: "resolving",
      finishedAt: null,
      startedAt: "2026-06-01T10:00:00.000Z",
    });
    log.phase(["codex", "codex_acp"], "activating");
    expect(log.get("codex_acp")?.phase).toBe("activating");
    log.succeed(["codex"]);
    expect(log.get("codex")).toMatchObject({
      state: "succeeded",
      finishedAt: "2026-06-01T10:00:00.000Z",
    });
    expect(persist).toHaveBeenCalledTimes(5);
  });

  it("records a failure with its repeat action", () => {
    const log = new AgentToolOperationLog();
    log.start(["codex"], "update", "installing_cli");
    log.fail(["codex"], "execution_failed", "update");
    expect(log.get("codex")).toMatchObject({
      state: "failed",
      diagnostic: "execution_failed",
      retryAction: "update",
      phase: "installing_cli",
    });
  });

  it("ignores a change of a tool without an operation", () => {
    const persist = vi.fn<Persist>();
    const log = new AgentToolOperationLog(persist);
    log.phase(["node"], "activating");
    log.succeed(["node"]);
    expect(log.get("node")).toBeNull();
    expect(persist).not.toHaveBeenCalled();
  });
});

function files(
  kept: ReadonlyMap<AgentToolId, AgentToolOperationView> | undefined,
  locked?: boolean,
): Pick<AgentToolStorage, "readOperations" | "isLocked"> {
  return {
    ...(kept ? { readOperations: () => Promise.resolve(kept) } : {}),
    ...(locked === undefined
      ? {}
      : { isLocked: () => Promise.resolve(locked) }),
  };
}

describe("AgentToolOperationLog restore", () => {
  it("takes over finished operations unchanged", async () => {
    const persist = vi.fn<Persist>();
    const log = new AgentToolOperationLog(persist);
    const done = operation({ state: "succeeded" });
    await log.restore(files(new Map([["codex", done]])));
    expect(log.get("codex")).toBe(done);
    expect(persist).not.toHaveBeenCalled();
  });

  it("marks an operation that no live process runs as interrupted", async () => {
    const persist = vi.fn<Persist>();
    const log = new AgentToolOperationLog(persist);
    await log.restore(files(new Map([["codex_acp", operation()]]), false));
    expect(log.get("codex_acp")).toMatchObject({
      state: "failed",
      diagnostic: "update_interrupted",
      retryAction: "update",
      finishedAt: "2026-06-01T10:00:00.000Z",
    });
    expect(persist).toHaveBeenCalledOnce();
  });

  it("treats a missing lock check as not locked", async () => {
    const log = new AgentToolOperationLog();
    await log.restore(files(new Map([["codex", operation()]])));
    expect(log.get("codex")?.state).toBe("failed");
  });

  it("keeps an operation that another process still runs", async () => {
    const log = new AgentToolOperationLog();
    const running = operation();
    await log.restore(files(new Map([["codex", running]]), true));
    expect(log.get("codex")).toBe(running);
  });

  it("keeps the operation of this process over a kept one", async () => {
    const log = new AgentToolOperationLog();
    log.start(["codex"], "check", "resolving");
    await log.restore(files(new Map([["codex", operation()]]), false));
    expect(log.get("codex")?.action).toBe("check");
  });

  it("restores nothing without a reader", async () => {
    const log = new AgentToolOperationLog();
    await log.restore(files(undefined));
    expect(log.get("codex")).toBeNull();
  });

  it.each([
    [Object.assign(new Error("denied"), { code: "EACCES" }), "EACCES"],
    [new Error("plain"), "invalid"],
    ["text", "invalid"],
  ])(
    "warns when the kept operations cannot be read (%#)",
    async (error, code) => {
      const warn = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const log = new AgentToolOperationLog();
      await log.restore({
        readOperations: () => Promise.reject(error),
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`(${code})`));
    },
  );
});
