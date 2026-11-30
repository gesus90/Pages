import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";
import { AgentPlanPausedError } from "@/backend/error/AgentPlanPausedError";

import { RunApiClient } from "./RunApiClient";
import { callRunApi } from "./RunsSocket";

import type { PagesRunnerFacts } from "@/definition/PagesRunsRunner";
import type { RunnerService } from "@/backend/service/runner/RunnerService";
import type {
  RunnerPlanBinding,
  RunnerCatalog,
  RunnerJob,
} from "@/definition/RunnerProtocol";
import type { RunnerExecution } from "@/definition/RunnerExecution";

vi.mock("node:timers/promises", () => ({
  setTimeout: () => Promise.resolve(),
}));
vi.mock("./RunsSocket", () => ({ callRunApi: vi.fn() }));
vi.mock("@/definition/RunnerExecution", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runnerInterpreterSchema: z.string(),
}));
vi.mock("@/definition/RunnerProtocol", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runnerJobSchema: z.object({ id: z.string() }),
}));
vi.mock("@/definition/RunnerOpenRouter", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runnerOpenRouterResultSchema: z.object({ operation: z.string() }),
}));

const readers = {
  catalog: vi.fn(),
  progress: vi.fn(),
  planProgress: vi.fn(),
  historyPending: vi.fn(),
};
const client = new RunApiClient(
  "/run.sock",
  readers as unknown as RunnerService,
);

const FACTS: PagesRunnerFacts = {
  availability: null,
  pages: true,
  assets: true,
  largeAssets: true,
  openCode: true,
  exactPayload: true,
  continuation: true,
  agentAccounts: true,
  browser: true,
  progress: true,
  contact: { state: "connected", lastContactAt: "2026-01-01T00:00:00Z" },
};

const PLAN = {} as unknown as RunnerPlanBinding;
const EXECUTION = {} as unknown as RunnerExecution;

describe("RunApiClient.call", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("passes other operations through without retry", async () => {
    vi.mocked(callRunApi).mockRejectedValue(new Error("socket"));

    await expect(
      client.call({
        version: 1,
        operation: "cancel",
        connectionId: "c",
        jobId: "j",
      }),
    ).rejects.toThrow("socket");
    expect(callRunApi).toHaveBeenCalledTimes(1);
  });

  it("retries a transport failure of a retryable operation", async () => {
    vi.mocked(callRunApi)
      .mockRejectedValueOnce(new Error("socket"))
      .mockResolvedValue("ok");

    expect(
      await client.call({ version: 1, operation: "facts", connectionId: "c" }),
    ).toBe("ok");
    expect(callRunApi).toHaveBeenCalledTimes(2);
  });

  it("does not retry domain failures", async () => {
    const request = {
      version: 1,
      operation: "facts",
      connectionId: "c",
    } as const;
    for (const failure of [
      new AgentError("plan_mcp_unavailable"),
      new AgentPlanPausedError(),
      new AgentPlanCancelledError(),
    ]) {
      vi.mocked(callRunApi).mockRejectedValueOnce(failure);
      await expect(client.call(request)).rejects.toBe(failure);
    }
    expect(callRunApi).toHaveBeenCalledTimes(3);
  });

  it("gives up after the deadline", async () => {
    const times = [0, 60_000];
    vi.spyOn(Date, "now").mockImplementation(() => times.shift() ?? 60_000);
    vi.mocked(callRunApi).mockRejectedValue(new Error("socket"));

    await expect(
      client.call({ version: 1, operation: "facts", connectionId: "c" }),
    ).rejects.toThrow("socket");
  });
});

describe("RunApiClient capabilities", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("reports nothing without fresh facts", () => {
    const fresh = new RunApiClient(
      "/run.sock",
      readers as unknown as RunnerService,
    );

    expect(fresh.supportsPagesAccess("c")).toBe(false);
    expect(fresh.supportsAssetFiles("c")).toBe(false);
    expect(fresh.supportsLargeAssetFiles("c")).toBe(false);
    expect(fresh.supportsOpenCode("c")).toBe(false);
    expect(fresh.supportsExactResultPayload("c")).toBe(false);
    expect(fresh.supportsContinuation("c")).toBe(false);
    expect(fresh.supportsAgentAccounts("c")).toBe(false);
    expect(fresh.supportsBrowser("c")).toBe(false);
    expect(fresh.supportsProgress("c")).toBe(false);
    expect(fresh.contact("c")).toEqual({ state: "lost", lastContactAt: null });
  });

  it("reports the observed capabilities until they expire", async () => {
    const observed = new RunApiClient(
      "/run.sock",
      readers as unknown as RunnerService,
    );
    vi.mocked(callRunApi).mockResolvedValue(FACTS);
    const now = Date.now();

    expect(await observed.availability("c")).toBeNull();

    expect(observed.supportsPagesAccess("c")).toBe(true);
    expect(observed.supportsAssetFiles("c")).toBe(true);
    expect(observed.supportsLargeAssetFiles("c")).toBe(true);
    expect(observed.supportsOpenCode("c")).toBe(true);
    expect(observed.supportsExactResultPayload("c")).toBe(true);
    expect(observed.supportsContinuation("c")).toBe(true);
    expect(observed.supportsAgentAccounts("c")).toBe(true);
    expect(observed.supportsBrowser("c")).toBe(true);
    expect(observed.supportsProgress("c")).toBe(true);
    expect(observed.contact("c")).toEqual(FACTS.contact);
    vi.spyOn(Date, "now").mockReturnValue(now + 46_000);
    expect(observed.supportsPagesAccess("c")).toBe(false);
  });

  it("reports a runner offline and forgets its facts when the refresh fails", async () => {
    const observed = new RunApiClient(
      "/run.sock",
      readers as unknown as RunnerService,
    );
    vi.mocked(callRunApi).mockResolvedValueOnce(FACTS);
    await observed.availability("c");
    vi.mocked(callRunApi).mockRejectedValue(
      new AgentError("plan_mcp_unavailable"),
    );

    expect(await observed.availability("c")).toBe("remoteOffline");
    expect(observed.supportsPagesAccess("c")).toBe(false);
  });
});

describe("RunApiClient operations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("lists interpreters after refreshing the facts", async () => {
    vi.mocked(callRunApi)
      .mockResolvedValueOnce(FACTS)
      .mockResolvedValueOnce(["node"]);

    expect(await client.ready("u", "c")).toEqual(["node"]);
    expect(callRunApi).toHaveBeenLastCalledWith("/run.sock", {
      version: 1,
      operation: "ready",
      userId: "u",
      connectionId: "c",
    });
  });

  it("reads durable progress directly from the readers", async () => {
    const catalog = {} as unknown as RunnerCatalog;
    const job = {} as unknown as RunnerJob;
    readers.catalog.mockResolvedValue(catalog);
    readers.progress.mockResolvedValue(job);
    readers.historyPending.mockResolvedValue(4);

    expect(await client.catalog("c")).toBe(catalog);
    expect(await client.progress("c", "r", "a")).toBe(job);
    expect(await client.historyPending("j")).toBe(4);
  });

  it("reads the progress of many attempts in one read", async () => {
    const jobs = new Map<string, RunnerJob>();
    const attempts = [{ connectionId: "c", attemptId: "a" }];
    readers.planProgress.mockResolvedValue(jobs);

    expect(await client.planProgress("r", attempts as never)).toBe(jobs);
    expect(readers.planProgress).toHaveBeenCalledWith("r", attempts);
  });

  it("dispatches jobs with an exact binding only", async () => {
    vi.mocked(callRunApi).mockResolvedValue({ id: "job" });

    await expect(client.enqueue("u", "c")).rejects.toThrow("exact binding");
    await expect(client.enqueue("u", "c", PLAN)).rejects.toThrow(
      "exact binding",
    );
    expect(await client.enqueue("u", "c", PLAN, EXECUTION)).toEqual({
      id: "job",
    });
    expect(await client.enqueueRetry("u", "c", PLAN, EXECUTION)).toEqual({
      id: "job",
    });
    expect(callRunApi).toHaveBeenLastCalledWith(
      "/run.sock",
      expect.objectContaining({ operation: "enqueueRetry" }),
    );
  });

  it("sends cancellation, pausing and the provider catalog", async () => {
    vi.mocked(callRunApi).mockResolvedValue({ operation: "catalog" });

    await client.cancel("c", "j");
    await client.pauseExecution("c", "j", true);
    await client.pauseQueued("c", "j");
    expect(await client.providerCatalog("u", "c")).toEqual({
      operation: "catalog",
    });

    expect(vi.mocked(callRunApi).mock.calls.map(([, input]) => input)).toEqual([
      { version: 1, operation: "cancel", connectionId: "c", jobId: "j" },
      {
        version: 1,
        operation: "pauseExecution",
        connectionId: "c",
        jobId: "j",
        isPaused: true,
      },
      { version: 1, operation: "pauseQueued", connectionId: "c", jobId: "j" },
      {
        version: 1,
        operation: "providerCatalog",
        userId: "u",
        connectionId: "c",
      },
    ]);
  });
});
