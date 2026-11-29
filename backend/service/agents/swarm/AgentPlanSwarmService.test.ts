import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { logCaughtError } from "@/backend/logging/Logger";

import { AgentPlanSwarmService } from "./AgentPlanSwarmService";
import { SwarmCallError } from "./SwarmRegistry";

import type { AgentRunScope } from "@/definition/McpAuthorization";
import type { SwarmCall } from "./SwarmRegistry";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
}));

const SCOPE = { runId: "run", stepId: "step" } as unknown as AgentRunScope;

type Call = (call: SwarmCall) => Promise<unknown>;

interface SetupResult {
  readonly handle: ReturnType<typeof vi.fn<Call>>;
  readonly forward: ReturnType<typeof vi.fn<Call>>;
  readonly service: (extra?: object) => AgentPlanSwarmService;
}

function setup(
  options: { local?: boolean; forward?: boolean } = {},
): SetupResult {
  const handle = vi.fn<(call: SwarmCall) => Promise<unknown>>();
  const forward = vi.fn<(call: SwarmCall) => Promise<unknown>>();
  const service = (extra: object = {}): AgentPlanSwarmService =>
    new AgentPlanSwarmService({
      local: { has: () => options.local ?? true, handle },
      forward: options.forward === false ? null : forward,
      ...extra,
    });
  return { handle, forward, service };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AgentPlanSwarmService calls", () => {
  it("answers a local call and passes the parameters through", async () => {
    const { handle, service } = setup();
    handle.mockResolvedValue({ ok: 1 });
    const result = await service().handle(SCOPE, "run.swarm.assign", { a: 1 });
    expect(result).toEqual({ swarm: { ok: 1 } });
    expect(handle).toHaveBeenCalledWith({
      runId: "run",
      stepId: "step",
      operation: "run.swarm.assign",
      parameters: { a: 1 },
    });
  });

  it("answers a status call without wait at once", async () => {
    const { handle, service } = setup();
    handle.mockResolvedValue({ version: 1 });
    await service().handle(SCOPE, "run.swarm.status", null);
    await service().handle(SCOPE, "run.swarm.status", { waitSeconds: 0 });
    await service().handle(SCOPE, "run.swarm.status", { waitSeconds: "x" });
    expect(handle).toHaveBeenCalledTimes(3);
    expect(handle.mock.calls[0]?.[0].parameters).toEqual({});
  });

  it("polls a waiting status until the version changes", async () => {
    const { handle, service } = setup();
    handle
      .mockResolvedValueOnce({ version: 1 })
      .mockResolvedValueOnce({ version: 1 })
      .mockResolvedValueOnce({ version: 2 })
      .mockResolvedValueOnce({ version: 2 });
    const sleep = vi.fn().mockResolvedValue(undefined);
    let clock = 0;
    const result = await service({ sleep, now: () => clock }).handle(
      SCOPE,
      "run.swarm.status",
      { waitSeconds: 100 },
    );
    expect(result).toEqual({ swarm: { version: 2 } });
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1000);
    expect(handle.mock.calls[0]?.[0].appendsMemory).toBe(false);
    expect(handle.mock.calls[3]?.[0].appendsMemory).toBeUndefined();
    clock = 1;
  });

  it("stops polling at the deadline and caps the sleep", async () => {
    const { handle, service } = setup();
    handle.mockResolvedValue(7);
    let clock = 0;
    const sleep = vi.fn((milliseconds: number) => {
      clock += milliseconds;
      return Promise.resolve();
    });
    await service({ sleep, now: () => clock }).handle(
      SCOPE,
      "run.swarm.status",
      { waitSeconds: 1.5 },
    );
    expect(sleep.mock.calls.map((entry) => entry[0])).toEqual([1000, 500]);
  });

  it("caps the wait at sixty seconds with the real clock helpers", async () => {
    vi.useFakeTimers();
    const { handle, service } = setup();
    handle.mockResolvedValue({ version: 1 });
    const pending = service().handle(SCOPE, "run.swarm.status", {
      waitSeconds: 500,
    });
    await vi.advanceTimersByTimeAsync(61_000);
    await pending;
    vi.useRealTimers();
    expect(handle.mock.calls.length).toBeGreaterThan(50);
  });

  it("treats a null answer as having no version", async () => {
    const { handle, service } = setup();
    handle.mockResolvedValueOnce(null).mockResolvedValue({ version: "x" });
    let clock = 0;
    const sleep = vi.fn((milliseconds: number) => {
      clock += milliseconds;
      return Promise.resolve();
    });
    await service({ sleep, now: () => clock }).handle(
      SCOPE,
      "run.swarm.status",
      { waitSeconds: 2 },
    );
    expect(handle).toHaveBeenCalled();
  });
});

describe("AgentPlanSwarmService routing", () => {
  it("forwards a call that is not local", async () => {
    const { forward, service } = setup({ local: false });
    forward.mockResolvedValue("far");
    const result = await service().handle(SCOPE, "run.swarm.status", {});
    expect(result).toEqual({ swarm: "far" });
  });

  it("refuses a call without a swarm and without a forwarder", async () => {
    const { service } = setup({ local: false, forward: false });
    await expect(
      service().handle(SCOPE, "run.swarm.status", {}),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("maps a swarm call error to an operation error", async () => {
    const { handle, service } = setup();
    handle.mockRejectedValue(new SwarmCallError("INVALID_REQUEST"));
    await expect(
      service().handle(SCOPE, "run.swarm.status", {}),
    ).rejects.toBeInstanceOf(AgentOperationError);
  });

  it("rethrows an error of a local swarm", async () => {
    const { handle, service } = setup();
    const failure = new Error("boom");
    handle.mockRejectedValue(failure);
    await expect(service().handle(SCOPE, "run.swarm.status", {})).rejects.toBe(
      failure,
    );
    expect(logCaughtError).not.toHaveBeenCalled();
  });

  it("reports an unreachable engine as a conflict", async () => {
    const { forward, service } = setup({ local: false });
    forward.mockRejectedValue(new Error("socket"));
    await expect(
      service().handle(SCOPE, "run.swarm.status", {}),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(logCaughtError).toHaveBeenCalled();
  });
});
