import { describe, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";

import { claimRemoteJob } from "./AgentPlanRemoteClaim";

function cast<Target>(value: unknown): Target {
  return value as Target;
}

const job = { id: "job" };

function inputOf(
  runners: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Parameters<typeof claimRemoteJob>[0] {
  return cast<never>({
    runners,
    run: { id: "run", planId: "plan", planRevision: 3, userId: "user" },
    remote: {
      step: { id: "step" },
      target: { connectionId: "connection" },
      command: { kind: "command" },
    },
    attemptId: "attempt",
    signal: new AbortController().signal,
    ...overrides,
  });
}

const binding = {
  planId: "plan",
  runId: "run",
  stepId: "step",
  attemptId: "attempt",
  planRevision: 3,
};

describe("claimRemoteJob", () => {
  it("claims nothing once the signal aborted", async () => {
    const enqueue = vi.fn();
    const controller = new AbortController();
    controller.abort();
    await expect(
      claimRemoteJob(inputOf({ enqueue }, { signal: controller.signal })),
    ).resolves.toBeNull();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("enqueues the frozen attempt", async () => {
    const enqueue = vi.fn().mockResolvedValue(job);
    await expect(claimRemoteJob(inputOf({ enqueue }))).resolves.toBe(job);
    expect(enqueue).toHaveBeenCalledWith("user", "connection", binding, {
      kind: "command",
    });
  });

  it("enqueues a retry for a terminal rerun", async () => {
    const enqueue = vi.fn();
    const enqueueRetry = vi.fn().mockResolvedValue(job);
    await expect(
      claimRemoteJob(
        inputOf({ enqueue, enqueueRetry }, { allowTerminalRerun: true }),
      ),
    ).resolves.toBe(job);
    expect(enqueueRetry).toHaveBeenCalledOnce();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("falls back to enqueue when the retry is unavailable", async () => {
    const enqueue = vi.fn().mockResolvedValue(job);
    await expect(
      claimRemoteJob(inputOf({ enqueue }, { allowTerminalRerun: true })),
    ).resolves.toBe(job);
  });

  it("treats a confirmed cancellation as no job", async () => {
    const enqueue = vi.fn().mockRejectedValue(new AgentPlanCancelledError());
    await expect(claimRemoteJob(inputOf({ enqueue }))).resolves.toBeNull();
  });

  it("rethrows other failures", async () => {
    const failure = new Error("down");
    const enqueue = vi.fn().mockRejectedValue(failure);
    await expect(claimRemoteJob(inputOf({ enqueue }))).rejects.toBe(failure);
  });
});
