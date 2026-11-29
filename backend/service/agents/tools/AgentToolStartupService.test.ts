import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentToolStartupService } from "./AgentToolStartupService";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";

function connection(
  id: string,
  provider: string,
  isActive = true,
): AgentConnectionRecord {
  return { id, provider, isActive } as unknown as AgentConnectionRecord;
}

interface Doubles {
  readonly service: AgentToolStartupService;
  readonly reserve: ReturnType<typeof vi.fn>;
  readonly start: ReturnType<typeof vi.fn>;
  readonly recordAuthentication: ReturnType<typeof vi.fn>;
  readonly check: ReturnType<typeof vi.fn>;
}

function build(connections: readonly AgentConnectionRecord[]): Doubles {
  const reserve = vi.fn();
  const start = vi.fn().mockResolvedValue(undefined);
  const whenInventoryReady = vi.fn().mockResolvedValue(undefined);
  const recordAuthentication = vi.fn();
  const check = vi.fn().mockResolvedValue({ ok: true });
  const service = new AgentToolStartupService({
    manager: {
      supervisor: { reserve },
      start,
      whenInventoryReady,
      recordAuthentication,
    },
    connections: { list: vi.fn().mockResolvedValue(connections) },
    runtime: { check },
    resources: {
      snapshot: () => ({ active: [{ instanceId: "a" }, { instanceId: "b" }] }),
    },
  } as unknown as ConstructorParameters<typeof AgentToolStartupService>[0]);
  return { service, reserve, start, recordAuthentication, check };
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AgentToolStartupService", () => {
  it("pins active leases, starts the active CLI providers and checks sign-ins", async () => {
    const { service, reserve, start, recordAuthentication, check } = build([
      connection("1", "codex_cli"),
      connection("2", "openai"),
      connection("3", "claude_code", false),
    ]);
    await service.start("all");
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledWith(["codex_cli"], "all");
    expect(check).toHaveBeenCalledTimes(1);
    expect(recordAuthentication).toHaveBeenCalledWith("1", "codex_cli", true);
  });

  it("skips a connection whose provider turns out to be an API provider", async () => {
    let reads = 0;
    const flipping = connection("1", "codex_cli");
    Object.defineProperty(flipping, "provider", {
      get: () => (reads++ < 1 ? "codex_cli" : "openai"),
    });
    const { service, start, check } = build([flipping]);
    await service.start();
    expect(start).toHaveBeenCalledWith([], "enabled");
    expect(check).not.toHaveBeenCalled();
  });

  it("runs only once and defaults to the enabled scope", async () => {
    const { service, start } = build([]);
    const first = service.start();
    expect(service.start()).toBe(first);
    await first;
    expect(start).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledWith([], "enabled");
  });

  it("records a failed sign-in check as not ready", async () => {
    const { service, check, recordAuthentication } = build([
      connection("1", "codex_cli"),
    ]);
    check.mockResolvedValueOnce({ ok: false });
    await service.start();
    expect(recordAuthentication).toHaveBeenCalledWith("1", "codex_cli", false);
  });

  it("survives a sign-in check that throws", async () => {
    const { service, check, recordAuthentication } = build([
      connection("1", "codex_cli"),
    ]);
    check.mockRejectedValue(new Error("timeout"));
    await service.start();
    expect(recordAuthentication).toHaveBeenCalledWith("1", "codex_cli", false);
    expect(console.warn).toHaveBeenCalled();
  });

  it("waits for the worker on shutdown, also when it failed", async () => {
    const idle = build([]);
    await expect(idle.service.shutdown()).resolves.toBeUndefined();
    const failing = build([]);
    failing.start.mockRejectedValue(new Error("down"));
    const started = failing.service.start();
    await expect(started).rejects.toThrow("down");
    await expect(failing.service.shutdown()).resolves.toBeUndefined();
  });
});
