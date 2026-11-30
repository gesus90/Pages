import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { isOriginalRemoteJob } from "./AgentPlanRemoteCancellation";
import { observeRemoteAttempt } from "./AgentPlanRemoteObservation";

vi.mock("./AgentPlanRemoteCancellation", () => ({
  isOriginalRemoteJob: vi.fn(),
}));

function loose(value: unknown): never {
  return value as never;
}

const remote = loose({ step: { id: "step-1" } });
const job = { jobId: "job-1" };

function runWith(execution: object | undefined): never {
  return loose({
    id: "run-1",
    steps: [{ id: "step-1", execution }],
  });
}

const remoteExecution = {
  attemptId: "attempt-1",
  target: { kind: "remote", connectionId: "connection-1" },
};

type Stub = ReturnType<typeof vi.fn>;

interface Observation {
  readonly runners: { readonly progress: Stub };
  readonly pages: { readonly close: Stub };
  readonly wait: Stub;
  readonly settle: Stub;
  readonly shouldClose?: () => boolean;
}

function observation(overrides: object = {}): Observation {
  return {
    runners: { progress: vi.fn().mockResolvedValue(job) },
    pages: { close: vi.fn().mockResolvedValue(undefined) },
    wait: vi.fn().mockResolvedValue({ output: "waited" }),
    settle: vi.fn().mockResolvedValue({ output: "settled" }),
    ...overrides,
  };
}

describe("observeRemoteAttempt", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(isOriginalRemoteJob).mockReturnValue(true);
  });

  it("refuses a missing step", async () => {
    await expect(
      observeRemoteAttempt(
        loose({ id: "run-1", steps: [] }),
        remote,
        observation() as never,
      ),
    ).rejects.toBeInstanceOf(AgentError);
  });

  it("refuses a step without a remote execution", async () => {
    await expect(
      observeRemoteAttempt(
        runWith({ target: { kind: "local" } }),
        remote,
        observation() as never,
      ),
    ).rejects.toBeInstanceOf(AgentError);
  });

  it("refuses a job that is not the original", async () => {
    vi.mocked(isOriginalRemoteJob).mockReturnValue(false);
    await expect(
      observeRemoteAttempt(
        runWith(remoteExecution),
        remote,
        observation() as never,
      ),
    ).rejects.toBeInstanceOf(AgentError);
  });

  it("waits, closes the pages and settles the result", async () => {
    const current = observation();
    const result = await observeRemoteAttempt(
      runWith(remoteExecution),
      remote,
      loose(current),
    );

    expect(result).toEqual({ output: "settled" });
    expect(current.runners.progress).toHaveBeenCalledWith(
      "connection-1",
      "run-1",
      "attempt-1",
    );
    expect(current.pages.close).toHaveBeenCalledWith(
      "run-1",
      "step-1",
      "attempt-1",
    );
    expect(current.settle).toHaveBeenCalledWith(
      { output: "waited" },
      "attempt-1",
    );
  });

  it("keeps the pages open when the observation must not close them", async () => {
    const current = observation({ shouldClose: () => false });
    await observeRemoteAttempt(
      runWith(remoteExecution),
      remote,
      loose(current),
    );
    expect(current.pages.close).not.toHaveBeenCalled();
  });

  it("closes the pages even when waiting fails and tolerates absent pages", async () => {
    const failing = observation({
      shouldClose: () => true,
      wait: vi.fn().mockRejectedValue(new Error("lost")),
    });
    await expect(
      observeRemoteAttempt(runWith(remoteExecution), remote, failing as never),
    ).rejects.toThrow("lost");
    expect(failing.pages.close).toHaveBeenCalledTimes(1);

    const withoutPages = observation({ pages: undefined });
    await expect(
      observeRemoteAttempt(
        runWith(remoteExecution),
        remote,
        withoutPages as never,
      ),
    ).resolves.toEqual({ output: "settled" });
  });
});
