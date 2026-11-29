import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { RunApiPlanAccess } from "./RunApiPlanAccess";
import { callRunApi } from "./RunsSocket";

import type { AgentPlanSessionGrant } from "../AgentPlanSessionAccess";

vi.mock("node:timers/promises", () => ({
  setTimeout: () => Promise.resolve(),
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("./RunsSocket", () => ({ callRunApi: vi.fn() }));

const access = new RunApiPlanAccess("/run.sock", { url: "http://pages" });

function grantOf(
  overrides: Partial<AgentPlanSessionGrant> = {},
): AgentPlanSessionGrant {
  return {
    userId: "user-1",
    runId: "run-1",
    stepId: "step-1",
    instanceId: "instance-1",
    tickets: [{ id: "t-1", key: "PG-1" }],
    lifetimeMs: 1000,
    reach: "tickets",
    ...overrides,
  };
}

describe("RunApiPlanAccess.grant", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("refuses a ticket reach without tickets without asking the API", async () => {
    expect(await access.grant(grantOf({ tickets: [] }))).toBeNull();
    expect(callRunApi).not.toHaveBeenCalled();
  });

  it("returns the bearer and sends the request without optional fields", async () => {
    vi.mocked(callRunApi).mockResolvedValue({
      access: { token: "bearer", tools: ["a"] },
    });

    expect(await access.grant(grantOf())).toEqual({
      url: "http://pages",
      token: "bearer",
      tools: ["a"],
    });
    expect(callRunApi).toHaveBeenCalledWith("/run.sock", {
      version: 1,
      operation: "openPlanBridge",
      userId: "user-1",
      runId: "run-1",
      stepId: "step-1",
      instanceId: "instance-1",
      tickets: [{ id: "t-1", key: "PG-1" }],
      lifetimeMs: 1000,
      reach: "tickets",
      swarm: undefined,
      swarmMemory: undefined,
    });
  });

  it("forwards canSetStatus and returns null when the API grants nothing", async () => {
    vi.mocked(callRunApi).mockResolvedValue({ access: null });

    expect(await access.grant(grantOf({ canSetStatus: true }))).toBeNull();
    expect(callRunApi).toHaveBeenCalledWith(
      "/run.sock",
      expect.objectContaining({ canSetStatus: true }),
    );
  });

  it("rethrows an agent error without retrying", async () => {
    vi.mocked(callRunApi).mockRejectedValue(
      new AgentError("plan_mcp_unavailable"),
    );

    await expect(access.grant(grantOf())).rejects.toBeInstanceOf(AgentError);
    expect(callRunApi).toHaveBeenCalledTimes(1);
  });

  it("retries a transport failure", async () => {
    vi.mocked(callRunApi)
      .mockRejectedValueOnce(new Error("socket"))
      .mockResolvedValue({ access: { token: "bearer", tools: null } });

    expect(await access.grant(grantOf())).toEqual(
      expect.objectContaining({ token: "bearer" }),
    );
    expect(callRunApi).toHaveBeenCalledTimes(2);
  });

  it("gives up after the deadline", async () => {
    const times = [0, 20_000];
    vi.spyOn(Date, "now").mockImplementation(() => times.shift() ?? 20_000);
    const failure = new Error("socket");
    vi.mocked(callRunApi).mockRejectedValue(failure);

    await expect(access.grant(grantOf())).rejects.toMatchObject({
      code: "plan_mcp_unavailable",
    });
    expect(logCaughtError).toHaveBeenCalledWith("RunApiPlanAccess", failure);
  });
});

describe("RunApiPlanAccess.revoke", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the number of ended credentials", async () => {
    vi.mocked(callRunApi).mockResolvedValue(2);

    expect(await access.revoke("run-1", null)).toBe(2);
    expect(callRunApi).toHaveBeenCalledWith("/run.sock", {
      version: 1,
      operation: "closePlanBridge",
      runId: "run-1",
      stepId: null,
    });
  });

  it("retries and reports zero when the API never confirms", async () => {
    vi.mocked(callRunApi).mockResolvedValueOnce("invalid");
    vi.mocked(callRunApi).mockRejectedValue(new Error("socket"));

    expect(await access.revoke("run-1", "step-1")).toBe(0);
    expect(callRunApi).toHaveBeenCalledTimes(3);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "plan_bridge.revoke_unconfirmed" }),
    );
  });
});
