import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { logCaughtError } from "@/backend/logging/Logger";
import { hasRunApiOwnership } from "@/backend/runtime/RunsMode";

import { RunApiBridge, runApiSocketPath } from "./RunApiBridge";
import { readPlanSnapshot } from "../AgentPlanSnapshot";

import type { Mock } from "vitest";
import type { RunApiServices } from "./RunApiBridge";

const socket = vi.hoisted(() => ({
  listen: vi.fn(),
  close: vi.fn(),
  constructed: [] as unknown[][],
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/runtime/RunsMode", () => ({ hasRunApiOwnership: vi.fn() }));
vi.mock("../AgentPlanSnapshot", () => ({ readPlanSnapshot: vi.fn() }));
vi.mock("./RunsSocket", () => ({
  RunsSocket: class {
    public listen = socket.listen;
    public close = socket.close;

    public constructor(...args: unknown[]) {
      socket.constructed.push(args);
    }
  },
}));
vi.mock("@/definition/RunnerExecution", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runnerExecutionSchema: z.unknown(),
}));
vi.mock("@/definition/RunnerProtocol", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runnerPlanBindingSchema: z.unknown(),
}));

const JOB_ID = "0b0f7d3e-6c25-4a43-9a7e-6a1f0a3f9c11";

type MockFunctions<Name extends string> = Readonly<Record<Name, Mock>>;

interface Services {
  readonly runners: MockFunctions<
    | "ready"
    | "enqueue"
    | "enqueueRetry"
    | "cancel"
    | "pauseExecution"
    | "pauseQueued"
    | "availability"
    | "supportsPagesAccess"
    | "supportsAssetFiles"
    | "supportsLargeAssetFiles"
    | "supportsOpenCode"
    | "supportsExactResultPayload"
    | "supportsContinuation"
    | "supportsAgentAccounts"
    | "supportsBrowser"
    | "supportsProgress"
    | "contact"
  >;
  readonly provider: MockFunctions<"catalog">;
  readonly pages: MockFunctions<"recover" | "open" | "close">;
  readonly runs: MockFunctions<"find" | "snapshot">;
  readonly cleanup: MockFunctions<"pending" | "complete">;
  readonly planAccess: MockFunctions<"grant" | "revoke">;
}

function servicesOf(): Services {
  return {
    runners: {
      ready: vi.fn(() => Promise.resolve(["node"])),
      enqueue: vi.fn(() => Promise.resolve("job")),
      enqueueRetry: vi.fn(() => Promise.resolve("retry")),
      cancel: vi.fn(() => Promise.resolve()),
      pauseExecution: vi.fn(() => Promise.resolve()),
      pauseQueued: vi.fn(() => Promise.resolve()),
      availability: vi.fn(() => Promise.resolve(null)),
      supportsPagesAccess: vi.fn(() => true),
      supportsAssetFiles: vi.fn(() => false),
      supportsLargeAssetFiles: vi.fn(() => false),
      supportsOpenCode: vi.fn(() => false),
      supportsExactResultPayload: vi.fn(() => false),
      supportsContinuation: vi.fn(() => false),
      supportsAgentAccounts: vi.fn(() => false),
      supportsBrowser: vi.fn(() => false),
      supportsProgress: vi.fn(() => false),
      contact: vi.fn(() => ({ state: "lost", lastContactAt: null })),
    },
    provider: { catalog: vi.fn(() => Promise.resolve("catalog")) },
    pages: {
      recover: vi.fn(() => Promise.resolve()),
      open: vi.fn(() => Promise.resolve()),
      close: vi.fn(() => Promise.resolve()),
    },
    runs: { find: vi.fn(), snapshot: vi.fn(() => Promise.resolve({})) },
    cleanup: {
      pending: vi.fn(() => Promise.resolve([])),
      complete: vi.fn(() => Promise.resolve()),
    },
    planAccess: { grant: vi.fn(), revoke: vi.fn(() => Promise.resolve(1)) },
  };
}

function bridgeOf(services: Services): {
  bridge: RunApiBridge;
  handle: (input: unknown) => Promise<unknown>;
} {
  socket.constructed.length = 0;
  const bridge = new RunApiBridge(services as unknown as RunApiServices, {
    databasePath: "/data/pages.db",
  });
  const args = socket.constructed[0] ?? [];
  return { bridge, handle: args[2] as (input: unknown) => Promise<unknown> };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(hasRunApiOwnership).mockReturnValue(true);
});

describe("RunApiBridge lifecycle", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("places the API socket next to the database", () => {
    expect(runApiSocketPath("/data/pages.db")).toBe("/data/runs-api/api.sock");
  });

  it("requires the API ownership before recovery", async () => {
    vi.mocked(hasRunApiOwnership).mockReturnValue(false);
    const { bridge } = bridgeOf(servicesOf());

    await expect(bridge.start()).rejects.toThrow("ownership must precede");
  });

  it("recovers, listens and cleans pending capabilities", async () => {
    const services = servicesOf();
    services.cleanup.pending.mockResolvedValueOnce([
      { runId: "r", stepId: "s", attemptId: "a" },
    ]);
    const { bridge } = bridgeOf(services);
    const wake = socket.constructed[0]?.[1] as () => void;

    await bridge.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(wake()).toBeUndefined();
    expect(services.pages.recover).toHaveBeenCalled();
    expect(socket.listen).toHaveBeenCalled();
    expect(services.pages.close).toHaveBeenCalledWith("r", "s", "a");
    expect(services.cleanup.complete).toHaveBeenCalledWith("a");
    await bridge.close();
  });

  it("skips a cleanup while one runs and logs a failing one", async () => {
    const services = servicesOf();
    let release: (() => void) | undefined;
    services.cleanup.pending.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve([]))),
    );
    services.cleanup.pending.mockRejectedValueOnce(new Error("db"));
    const { bridge } = bridgeOf(services);

    await bridge.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(services.cleanup.pending).toHaveBeenCalledTimes(1);
    release?.();
    await vi.advanceTimersByTimeAsync(500);

    expect(services.cleanup.pending).toHaveBeenCalledTimes(2);
    expect(logCaughtError).toHaveBeenCalledWith(
      "RunApiBridge",
      expect.any(Error),
    );
    await bridge.close();
  });

  it("closes without having started", async () => {
    const { bridge } = bridgeOf(servicesOf());

    await bridge.close();

    expect(socket.close).toHaveBeenCalled();
  });
});

describe("RunApiBridge requests", () => {
  const identity = { version: 1, connectionId: "c" };
  const actor = { ...identity, userId: "u" };

  it("answers facts, readiness and the provider catalog", async () => {
    const { handle } = bridgeOf(servicesOf());

    expect(await handle({ ...identity, operation: "facts" })).toMatchObject({
      availability: null,
      pages: true,
      assets: false,
      contact: { state: "lost", lastContactAt: null },
    });
    expect(await handle({ ...actor, operation: "ready" })).toEqual(["node"]);
    expect(await handle({ ...actor, operation: "providerCatalog" })).toBe(
      "catalog",
    );
  });

  it("dispatches jobs", async () => {
    const services = servicesOf();
    const { handle } = bridgeOf(services);
    const job = { ...actor, plan: {}, execution: {} };

    expect(await handle({ ...job, operation: "enqueue" })).toBe("job");
    expect(await handle({ ...job, operation: "enqueueRetry" })).toBe("retry");
    expect(services.runners.enqueue).toHaveBeenCalledWith("u", "c", {}, {});
  });

  it("cancels and pauses", async () => {
    const services = servicesOf();
    const { handle } = bridgeOf(services);

    expect(
      await handle({ ...identity, operation: "cancel", jobId: "j" }),
    ).toBeNull();
    expect(
      await handle({ ...identity, operation: "pauseQueued", jobId: "j" }),
    ).toBeNull();
    expect(
      await handle({
        ...identity,
        operation: "pauseExecution",
        jobId: JOB_ID,
        isPaused: true,
      }),
    ).toBeNull();
    expect(services.runners.pauseExecution).toHaveBeenCalledWith(
      "c",
      JOB_ID,
      true,
    );
  });

  it("closes the Pages capability and completes its cleanup", async () => {
    const services = servicesOf();
    const { handle } = bridgeOf(services);

    expect(
      await handle({
        version: 1,
        operation: "closePages",
        runId: "r",
        stepId: "s",
        attemptId: "a",
      }),
    ).toBeNull();
    expect(services.pages.close).toHaveBeenCalledWith("r", "s", "a");
    expect(services.cleanup.complete).toHaveBeenCalledWith("a");
  });

  it("ends plan bridge grants", async () => {
    const services = servicesOf();
    const { handle } = bridgeOf(services);

    expect(
      await handle({
        version: 1,
        operation: "closePlanBridge",
        runId: "r",
        stepId: null,
      }),
    ).toBe(1);
    expect(services.planAccess.revoke).toHaveBeenCalledWith("r", null);
  });

  it("rejects an invalid request", async () => {
    const { handle } = bridgeOf(servicesOf());

    await expect(handle({ operation: "nothing" })).rejects.toThrow();
  });
});

describe("RunApiBridge plan bridge", () => {
  const request = {
    version: 1,
    operation: "openPlanBridge",
    userId: "u",
    runId: "r",
    stepId: "s",
    instanceId: "i",
    tickets: [{ id: "t", key: "PG-1" }],
    lifetimeMs: 10,
    reach: "tickets",
  };

  it("hands out the bearer with its tools", async () => {
    const services = servicesOf();
    services.planAccess.grant.mockResolvedValue({
      url: "http://pages",
      token: "bearer",
      tools: ["a"],
    });
    const { handle } = bridgeOf(services);

    expect(await handle({ ...request, canSetStatus: true })).toEqual({
      access: { token: "bearer", tools: ["a"] },
    });
    expect(services.planAccess.grant).toHaveBeenCalledWith(
      expect.objectContaining({ canSetStatus: true }),
    );
  });

  it("hands out a bearer without tool restriction", async () => {
    const services = servicesOf();
    services.planAccess.grant.mockResolvedValue({
      url: "http://pages",
      token: "bearer",
      tools: null,
    });
    const { handle } = bridgeOf(services);

    expect(await handle(request)).toEqual({
      access: { token: "bearer", tools: null },
    });
    expect(services.planAccess.grant.mock.calls[0]?.[0]).not.toHaveProperty(
      "canSetStatus",
    );
  });

  it("answers without access when none is granted", async () => {
    const services = servicesOf();
    services.planAccess.grant.mockResolvedValue(null);
    const { handle } = bridgeOf(services);

    expect(await handle(request)).toEqual({ access: null });
  });
});

describe("RunApiBridge openPages", () => {
  const request = {
    version: 1,
    operation: "openPages",
    runId: "r",
    stepId: "s",
    attemptId: "a",
  };

  function runOf(overrides: Record<string, unknown> = {}): unknown {
    return {
      id: "r",
      stopRequested: false,
      steps: [{ id: "s", status: "running", execution: { attemptId: "a" } }],
      ...overrides,
    };
  }

  it("fails for a missing run", async () => {
    const services = servicesOf();
    services.runs.find.mockResolvedValue(undefined);
    const { handle } = bridgeOf(services);

    await expect(handle(request)).rejects.toMatchObject({
      code: "plan_run_unavailable",
    });
  });

  it("fails when the step no longer matches the attempt", async () => {
    const stale = [
      runOf({ steps: [] }),
      runOf({
        steps: [{ id: "s", status: "running", execution: { attemptId: "x" } }],
      }),
      runOf({
        steps: [{ id: "s", status: "running" }],
      }),
      runOf({
        steps: [{ id: "s", status: "done", execution: { attemptId: "a" } }],
      }),
      runOf({ stopRequested: true }),
    ];
    for (const run of stale) {
      const services = servicesOf();
      services.runs.find.mockResolvedValue(run);
      const { handle } = bridgeOf(services);

      await expect(handle(request)).rejects.toMatchObject({
        code: "plan_context_changed",
      });
    }
  });

  it("fails when the snapshot holds no remote step", async () => {
    const services = servicesOf();
    services.runs.find.mockResolvedValue(runOf());
    vi.mocked(readPlanSnapshot).mockReturnValue({
      remoteSteps: [],
    } as unknown as never);
    const { handle } = bridgeOf(services);

    await expect(handle(request)).rejects.toMatchObject({
      code: "plan_context_changed",
    });
    vi.mocked(readPlanSnapshot).mockReturnValue({} as unknown as never);
    await expect(handle(request)).rejects.toMatchObject({
      code: "plan_context_changed",
    });
  });

  it("opens the capability of the remote step", async () => {
    const services = servicesOf();
    const run = runOf();
    const remote = { step: { id: "s" } };
    services.runs.find.mockResolvedValue(run);
    vi.mocked(readPlanSnapshot).mockReturnValue({
      remoteSteps: [{ step: { id: "other" } }, remote],
    } as unknown as never);
    const { handle } = bridgeOf(services);

    expect(await handle(request)).toBeNull();
    expect(services.pages.open).toHaveBeenCalledWith(run, remote, "a");
  });
});
