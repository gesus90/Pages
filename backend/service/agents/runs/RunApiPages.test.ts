import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { RunApiPages } from "./RunApiPages";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { RunApiCleanupRepository } from "@/backend/database/repositories/agent/RunApiCleanupRepository";
import type { RemotePlanStep } from "../AgentPlanRemoteExecution";
import type { RunApiClient } from "./RunApiClient";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const call = vi.fn();
const enqueue = vi.fn();
const complete = vi.fn();
const pages = new RunApiPages(
  { call } as unknown as RunApiClient,
  { enqueue, complete } as unknown as RunApiCleanupRepository,
);

function remoteOf(pagesAccess: number): RemotePlanStep {
  return {
    step: { id: "step-1" },
    command: { pagesAccess },
  } as unknown as RemotePlanStep;
}

describe("RunApiPages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    call.mockResolvedValue(undefined);
    enqueue.mockResolvedValue(undefined);
    complete.mockResolvedValue(undefined);
  });

  it("opens nothing without Pages access", async () => {
    await pages.open(
      { id: "run-1" } as unknown as AgentPlanRun,
      remoteOf(0),
      "a-1",
    );

    expect(call).not.toHaveBeenCalled();
  });

  it("opens the exact attempt with Pages access", async () => {
    await pages.open(
      { id: "run-1" } as unknown as AgentPlanRun,
      remoteOf(1),
      "a-1",
    );

    expect(call).toHaveBeenCalledWith({
      version: 1,
      operation: "openPages",
      runId: "run-1",
      stepId: "step-1",
      attemptId: "a-1",
    });
  });

  it("persists the revocation, notifies and completes it", async () => {
    await pages.close("run-1", "step-1", "a-1");

    expect(enqueue).toHaveBeenCalledWith({
      runId: "run-1",
      stepId: "step-1",
      attemptId: "a-1",
    });
    expect(call).toHaveBeenCalledWith({
      version: 1,
      operation: "closePages",
      runId: "run-1",
      stepId: "step-1",
      attemptId: "a-1",
    });
    expect(complete).toHaveBeenCalledWith("a-1");
  });

  it("keeps the revocation queued when the notification fails", async () => {
    const failure = new Error("unreachable");
    call.mockRejectedValue(failure);

    await pages.close("run-1", "step-1", "a-1");

    expect(complete).not.toHaveBeenCalled();
    expect(logCaughtError).toHaveBeenCalledWith("RunApiPages", failure);
  });
});
