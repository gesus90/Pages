import { createServer } from "node:http";
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";
import { AgentPlanPausedError } from "@/backend/error/AgentPlanPausedError";
import { AgentError } from "@/backend/error/AgentErrors";

import {
  callRunApi,
  callRunsSwarm,
  notifyRuns,
  queryRunOwnership,
  releaseRunsStartResources,
  runsSocketPath,
  settleRunsLocalOwner,
} from "./RunsSocket";
import { RunsSocketSandbox } from "./RunsSocketTestFixture";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanSnapshot } from "../AgentPlanSnapshot";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/definition/PagesRunsRunner", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  PAGES_RUNNER_TIMEOUT_MS: 300,
  PAGES_RUNNER_MAX_BYTES: 2000,
}));
vi.mock("@/definition/PagesRuns", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  PAGES_RUNS_TIMEOUT_MS: 300,
}));

const sandbox = new RunsSocketSandbox();

async function serveReply(
  reply: (input: unknown) => Promise<unknown>,
): Promise<string> {
  const socketPath = await sandbox.socketPath();
  await sandbox.serve(socketPath, vi.fn(), reply, "/v1/engine");
  return socketPath;
}

describe("runsSocketPath", () => {
  it("places the socket in the private control folder next to the database", () => {
    expect(runsSocketPath("/data/pages.db")).toBe(
      "/data/runs-control/engine.sock",
    );
  });
});

describe("socket requests", () => {
  afterEach(() => sandbox.dispose());

  it("rejects when nobody listens", async () => {
    const socketPath = await sandbox.socketPath();

    await expect(queryRunOwnership(socketPath, "run-1")).rejects.toThrow();
  });

  it("rejects an oversized request before sending it", async () => {
    const socketPath = await serveReply(() => Promise.resolve(null));

    await expect(
      queryRunOwnership(socketPath, "x".repeat(3000)),
    ).rejects.toThrow("request too large");
  });

  it("rejects an oversized reply", async () => {
    const socketPath = await serveReply(() =>
      Promise.resolve({ active: "x".repeat(3000) }),
    );

    await expect(queryRunOwnership(socketPath, "run-1")).rejects.toThrow();
  });

  it("rejects a request the server never answers within the deadline", async () => {
    const socketPath = await serveReply(
      () => new Promise<unknown>(() => undefined),
    );

    await expect(queryRunOwnership(socketPath, "run-1")).rejects.toThrow();
  });

  it("reads the ownership answer", async () => {
    const socketPath = await serveReply(() =>
      Promise.resolve({ active: true }),
    );

    expect(await queryRunOwnership(socketPath, "run-1")).toBe(true);
  });

  it("rejects a reply that is no JSON", async () => {
    const socketPath = await sandbox.socketPath();
    await mkdir(path.dirname(socketPath), { recursive: true });
    const server = createServer((incoming, response) => {
      incoming.resume();
      response.end("not json");
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));

    await expect(queryRunOwnership(socketPath, "run-1")).rejects.toThrow(
      "Invalid run API reply",
    );
    await new Promise((resolve) => server.close(resolve));
  });

  it("reports an invalid reply", async () => {
    const socketPath = await sandbox.socketPath();
    await sandbox.serve(
      socketPath,
      vi.fn(),
      () => Promise.resolve(undefined),
      "/v1/engine",
    );

    await expect(queryRunOwnership(socketPath, "run-1")).rejects.toThrow();
  });
});

describe("callRunApi", () => {
  afterEach(() => sandbox.dispose());

  async function serveRunner(
    handle: (input: unknown) => Promise<unknown>,
  ): Promise<string> {
    const socketPath = await sandbox.socketPath();
    await sandbox.serve(socketPath, vi.fn(), handle, "/v1/runner");
    return socketPath;
  }

  it("returns the result", async () => {
    const socketPath = await serveRunner((input) => Promise.resolve(input));

    expect(await callRunApi(socketPath, { a: 1 })).toEqual({ a: 1 });
  });

  it("maps the dispatch gates and agent errors back", async () => {
    const socketPath = await serveRunner((input) => {
      const kind = (input as { kind: string }).kind;
      if (kind === "paused") return Promise.reject(new AgentPlanPausedError());
      if (kind === "cancelled")
        return Promise.reject(new AgentPlanCancelledError());
      if (kind === "agent")
        return Promise.reject(new AgentError("plan_mcp_unavailable"));
      return Promise.reject(new Error("boom"));
    });

    await expect(
      callRunApi(socketPath, { kind: "paused" }),
    ).rejects.toBeInstanceOf(AgentPlanPausedError);
    await expect(
      callRunApi(socketPath, { kind: "cancelled" }),
    ).rejects.toBeInstanceOf(AgentPlanCancelledError);
    await expect(
      callRunApi(socketPath, { kind: "agent" }),
    ).rejects.toMatchObject({ code: "plan_mcp_unavailable" });
    await expect(callRunApi(socketPath, { kind: "other" })).rejects.toThrow(
      "Run API unavailable",
    );
  });
});

describe("engine operations", () => {
  afterEach(() => sandbox.dispose());

  it("refuses ownership and settlement when the engine fails", async () => {
    const socketPath = await serveReply(() => Promise.reject(new Error("x")));

    await expect(queryRunOwnership(socketPath, "run-1")).rejects.toThrow(
      "Run ownership unavailable",
    );
    await expect(settleRunsLocalOwner(socketPath, "i-1")).rejects.toThrow(
      "Local owner settlement unavailable",
    );
    await expect(
      releaseRunsStartResources(socketPath, runOf(), snapshotOf()),
    ).rejects.toThrow("Start resource cleanup unavailable");
    await expect(
      callRunsSwarm(socketPath, {
        runId: "r",
        stepId: "s",
        operation: "x",
      } as unknown as never),
    ).rejects.toThrow("Swarm call unavailable");
  });

  it("settles the local owner", async () => {
    const socketPath = await serveReply(() => Promise.resolve(null));

    expect(await settleRunsLocalOwner(socketPath, "i-1")).toBeNull();
  });

  it("hands over start resources with and without a restart origin", async () => {
    const seen: unknown[] = [];
    const socketPath = await serveReply((input) => {
      seen.push(input);
      return Promise.resolve(["key"]);
    });

    expect(
      await releaseRunsStartResources(socketPath, runOf(), snapshotOf()),
    ).toEqual(["key"]);
    await releaseRunsStartResources(
      socketPath,
      {
        ...runOf(),
        origin: { kind: "restart", runId: "run-0" },
      } as unknown as AgentPlanRun,
      snapshotOf(),
    );

    expect(seen[0]).toMatchObject({
      start: { id: "run-1", userId: "user-1", planId: "plan-1" },
    });
    expect(seen[0]).not.toHaveProperty("start.sourceRunId");
    expect(seen[1]).toMatchObject({ start: { sourceRunId: "run-0" } });
  });
});

function runOf(): AgentPlanRun {
  return {
    id: "run-1",
    userId: "user-1",
    planId: "plan-1",
  } as unknown as AgentPlanRun;
}

function snapshotOf(): AgentPlanSnapshot {
  return { steps: [], workspaces: [] } as unknown as AgentPlanSnapshot;
}

describe("callRunsSwarm and notifyRuns", () => {
  afterEach(() => sandbox.dispose());

  it("returns a result, forwards appendsMemory false and raises refusals", async () => {
    const seen: unknown[] = [];
    const socketPath = await serveReply((input) => {
      seen.push(input);
      const stepId = (input as { stepId: string }).stepId;
      return Promise.resolve(
        stepId === "refused" ? { refused: "FORBIDDEN" } : { result: 7 },
      );
    });
    const call = { runId: "r", stepId: "s", operation: "o", parameters: {} };

    expect(await callRunsSwarm(socketPath, call as unknown as never)).toBe(7);
    await callRunsSwarm(socketPath, {
      ...call,
      appendsMemory: false,
    } as unknown as never);
    await expect(
      callRunsSwarm(socketPath, {
        ...call,
        stepId: "refused",
      } as unknown as never),
    ).rejects.toMatchObject({ name: "SwarmCallError" });

    expect(seen[0]).not.toHaveProperty("appendsMemory");
    expect(seen[1]).toMatchObject({ appendsMemory: false });
  });

  it("wakes a peer and reports a missing one", async () => {
    const wake = vi.fn();
    const socketPath = await sandbox.socketPath();

    expect(await notifyRuns(socketPath)).toBe(false);
    await sandbox.serve(socketPath, wake);

    expect(await notifyRuns(socketPath)).toBe(true);
    expect(wake).toHaveBeenCalledTimes(1);
  });
});
