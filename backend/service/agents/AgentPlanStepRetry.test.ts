import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  decidePlanRetryContinuation,
  decidePlanStepRetry,
} from "./AgentPlanStepDecision";
import { runPlanStepWithRetry } from "./AgentPlanStepRetry";

function cast<Target>(value: unknown): Target {
  return value as Target;
}

const timers = vi.hoisted(() => ({ wait: vi.fn() }));
vi.mock("node:timers/promises", () => ({ setTimeout: timers.wait }));
vi.mock("./AgentPlanStepDecision", () => ({
  decidePlanRetryContinuation: vi.fn(),
  decidePlanStepRetry: vi.fn(),
}));

const continuation = { attemptNumber: 2, resumeSessionId: "s" };

function retryOf(overrides: Record<string, unknown> = {}): never {
  return cast<never>({
    state: "waiting",
    reason: "limit",
    nextAttemptAt: new Date(Date.now() + 1000).toISOString(),
    attempts: [],
    ...overrides,
  });
}

function workOf(overrides: Record<string, unknown> = {}): never {
  return cast<never>({
    signal: new AbortController().signal,
    previous: null,
    lastSession: vi.fn().mockReturnValue("last"),
    attempt: vi.fn().mockResolvedValue({ status: "succeeded" }),
    waiting: vi.fn(),
    save: vi.fn().mockResolvedValue("saved"),
    ...overrides,
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.mocked(decidePlanRetryContinuation).mockReturnValue(continuation as never);
  vi.mocked(decidePlanStepRetry).mockReturnValue(null);
  timers.wait.mockResolvedValue(undefined);
});

describe("first attempt", () => {
  it("returns the result of a node without retry", async () => {
    const work = workOf();
    await expect(runPlanStepWithRetry(work)).resolves.toEqual({
      status: "succeeded",
    });
    expect(
      (work as unknown as { attempt: ReturnType<typeof vi.fn> }).attempt,
    ).toHaveBeenCalledWith({
      attemptNumber: 1,
      resumeSessionId: null,
      isNewSessionAfterFailure: false,
    });
  });

  it("never dispatches a blocked retry", async () => {
    const work = workOf({
      previous: retryOf({
        state: "blocked",
        attempts: [{ code: "limit_hit" }],
      }),
    });
    await expect(runPlanStepWithRetry(work)).resolves.toEqual({
      status: "failed",
      error: "limit_hit",
      isBlocked: true,
      session: "last",
    });
    const bare = workOf({ previous: retryOf({ state: "blocked" }) });
    await expect(runPlanStepWithRetry(bare)).resolves.toMatchObject({
      error: "plan_step_failed",
    });
  });

  it("completes a retry sequence that succeeds", async () => {
    const work = workOf({ previous: retryOf({ state: "running" }) });
    await expect(runPlanStepWithRetry(work)).resolves.toEqual({
      status: "succeeded",
      isBlocked: false,
      session: "saved",
    });
    expect(
      (work as unknown as { save: ReturnType<typeof vi.fn> }).save,
    ).toHaveBeenCalledWith(
      expect.objectContaining({ state: "completed", reason: "limit" }),
    );
  });

  it("blocks a retry sequence that ends failed", async () => {
    const work = workOf({
      previous: retryOf({ state: "running" }),
      attempt: vi.fn().mockResolvedValue({ status: "failed" }),
    });
    await expect(runPlanStepWithRetry(work)).resolves.toMatchObject({
      isBlocked: true,
    });
  });
});

describe("waiting", () => {
  it("waits for the deadline, then runs the attempt", async () => {
    let now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    timers.wait.mockImplementation(async () => {
      now = 1000;
    });
    const work = workOf({
      previous: retryOf({ nextAttemptAt: new Date(1000).toISOString() }),
    });
    await runPlanStepWithRetry(work);
    const typed = work as unknown as {
      waiting: ReturnType<typeof vi.fn>;
      save: ReturnType<typeof vi.fn>;
    };
    expect(typed.waiting).toHaveBeenCalledOnce();
    expect(timers.wait).toHaveBeenCalled();
    expect(typed.save).toHaveBeenCalledWith(
      expect.objectContaining({ state: "running", nextAttemptAt: null }),
    );
  });

  it("refuses an invalid deadline", async () => {
    const work = workOf({ previous: retryOf({ nextAttemptAt: null }) });
    await expect(runPlanStepWithRetry(work)).rejects.toThrow(
      "Invalid plan retry deadline",
    );
  });

  it("stops waiting for an aborted signal", async () => {
    const controller = new AbortController();
    controller.abort(new Error("stop"));
    const work = workOf({
      signal: controller.signal,
      previous: retryOf(),
    });
    await expect(runPlanStepWithRetry(work)).rejects.toThrow("stop");
  });

  it("stops before an attempt once aborted", async () => {
    const controller = new AbortController();
    controller.abort(new Error("stop"));
    await expect(
      runPlanStepWithRetry(workOf({ signal: controller.signal })),
    ).rejects.toThrow("stop");
  });
});

describe("next retry", () => {
  it("saves a waiting retry and continues", async () => {
    const waiting = retryOf({ nextAttemptAt: new Date(0).toISOString() });
    vi.mocked(decidePlanStepRetry)
      .mockReturnValueOnce(waiting)
      .mockReturnValue(null);
    const work = workOf({
      attempt: vi
        .fn()
        .mockResolvedValueOnce({ status: "failed" })
        .mockResolvedValue({ status: "succeeded" }),
    });
    await expect(runPlanStepWithRetry(work)).resolves.toMatchObject({
      status: "succeeded",
    });
    const typed = work as unknown as { waiting: ReturnType<typeof vi.fn> };
    expect(typed.waiting).toHaveBeenCalled();
  });

  it("returns a blocked retry decision", async () => {
    vi.mocked(decidePlanStepRetry).mockReturnValue(
      retryOf({ state: "blocked" }),
    );
    const work = workOf({
      attempt: vi.fn().mockResolvedValue({ status: "failed" }),
    });
    await expect(runPlanStepWithRetry(work)).resolves.toEqual({
      status: "failed",
      isBlocked: true,
      session: "saved",
    });
  });
});

describe("abort and pause", () => {
  it("returns the result unchanged without retry", async () => {
    const work = workOf({
      attempt: vi.fn().mockResolvedValue({ status: "paused" }),
    });
    await expect(runPlanStepWithRetry(work)).resolves.toEqual({
      status: "paused",
    });
  });

  it("keeps a paused retry waiting", async () => {
    const work = workOf({
      previous: retryOf({ state: "running", nextAttemptAt: null }),
      attempt: vi.fn().mockResolvedValue({ status: "paused" }),
    });
    const result = await runPlanStepWithRetry(work);
    expect(result).toEqual({ status: "paused", session: "saved" });
    const typed = work as unknown as { save: ReturnType<typeof vi.fn> };
    expect(typed.save).toHaveBeenCalledWith(
      expect.objectContaining({ state: "waiting" }),
    );
  });

  it("keeps the deadline of a paused waiting retry", async () => {
    const retry = retryOf({ state: "running" });
    const work = workOf({
      previous: retry,
      attempt: vi.fn().mockResolvedValue({ status: "paused" }),
    });
    await runPlanStepWithRetry(work);
    const typed = work as unknown as { save: ReturnType<typeof vi.fn> };
    expect(typed.save).toHaveBeenCalledWith(
      expect.objectContaining({
        nextAttemptAt: (retry as unknown as { nextAttemptAt: string })
          .nextAttemptAt,
      }),
    );
  });

  it("cancels the retry of an aborted attempt", async () => {
    const controller = new AbortController();
    const work = workOf({
      signal: controller.signal,
      previous: retryOf({ state: "running" }),
      attempt: vi.fn().mockImplementation(async () => {
        controller.abort();
        return { status: "failed" };
      }),
    });
    await runPlanStepWithRetry(work);
    const typed = work as unknown as { save: ReturnType<typeof vi.fn> };
    expect(typed.save).toHaveBeenCalledWith(
      expect.objectContaining({ state: "cancelled", nextAttemptAt: null }),
    );
  });
});
