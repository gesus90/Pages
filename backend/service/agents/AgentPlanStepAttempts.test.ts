import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";
import { AgentPlanPausedError } from "@/backend/error/AgentPlanPausedError";

import { runPlanNodeAttempts } from "./AgentPlanStepAttempts";
import { runPlanStepWithRetry } from "./AgentPlanStepRetry";

import type { Mock } from "vitest";

vi.mock("./AgentPlanStepRetry", () => ({ runPlanStepWithRetry: vi.fn() }));

const context = { attemptNumber: 3, resumeSessionId: "resume" };

interface Parts {
  readonly node: Record<string, unknown>;
  readonly control: Record<string, unknown>;
  readonly operations: Record<string, Mock<() => Promise<unknown>>>;
  readonly controller: AbortController;
}

function parts(node: Record<string, unknown> = {}): Parts {
  const controller = new AbortController();
  const control = {
    signal: controller.signal,
    awaitDispatch: vi.fn(),
  };
  return {
    node: {
      control,
      record: null,
      retry: null,
      hasStarted: true,
      step: { step: { id: "step" } },
      sessionGroup: undefined,
      receivesEvents: false,
      ...node,
    },
    control,
    controller,
    operations: {
      execute: vi.fn().mockResolvedValue({ status: "succeeded" }),
      failure: vi.fn().mockResolvedValue({ status: "failed" }),
      paused: vi.fn().mockResolvedValue({ status: "paused" }),
      save: vi.fn().mockResolvedValue(undefined),
    },
  };
}

function run(input: Parts): ReturnType<typeof runPlanNodeAttempts> {
  return runPlanNodeAttempts(input.node as never, input.operations as never);
}

interface RetryArguments {
  readonly isSharedSession: boolean;
  readonly lastSession: () => unknown;
  readonly attempt: (value: typeof context) => Promise<unknown>;
  readonly waiting: () => void;
  readonly save: (retry: unknown) => Promise<unknown>;
  readonly previous: unknown;
}

/** Runs the attempt the engine hands to the retry loop. */
function useAttempt(): { readonly last: () => RetryArguments } {
  let captured: RetryArguments | undefined;
  vi.mocked(runPlanStepWithRetry).mockImplementation(async (work) => {
    captured = work as unknown as RetryArguments;
    return (await captured.attempt(context)) as never;
  });
  return { last: () => captured as RetryArguments };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("one attempt", () => {
  it("executes and returns the result", async () => {
    const input = parts();
    useAttempt();
    await expect(run(input)).resolves.toEqual({ status: "succeeded" });
    expect(input.node).toMatchObject({
      hasStarted: false,
      retryGroup: null,
      retryResumeSessionId: "resume",
      retryAttemptNumber: 3,
    });
    expect(input.control.awaitDispatch).toHaveBeenCalled();
  });

  it("passes the result through the gate", async () => {
    const input = parts();
    input.control.settle = vi.fn().mockResolvedValue({ status: "gated" });
    useAttempt();
    await expect(run(input)).resolves.toEqual({ status: "gated" });
  });

  it("works without a dispatch hook", async () => {
    const input = parts();
    delete input.control.awaitDispatch;
    useAttempt();
    await expect(run(input)).resolves.toEqual({ status: "succeeded" });
  });

  it.each([
    [
      { group: { creatorStepId: "c", turn: 2 } },
      { creatorStepId: "c", turn: 2 },
    ],
    [{ loop: { turn: 4 } }, { creatorStepId: "step", turn: 4 }],
    [{ event: { turn: 5 } }, { creatorStepId: "step", turn: 5 }],
  ])("names the retry group of %j", async (record, group) => {
    const input = parts({ record });
    useAttempt();
    await run(input);
    expect(input.node.retryGroup).toEqual(group);
  });

  it("restores the earlier record of a start refused before its own", async () => {
    const earlier = { id: "earlier" };
    const input = parts({ record: earlier });
    useAttempt();
    await run(input);
    expect(input.node.record).toBe(earlier);
  });

  it("returns the earlier record with a pause", async () => {
    const earlier = { id: "earlier" };
    const input = parts({ record: earlier });
    input.operations.execute.mockResolvedValue({ status: "paused" });
    useAttempt();
    await expect(run(input)).resolves.toEqual({
      status: "paused",
      session: earlier,
    });
  });

  it("keeps the record this attempt wrote", async () => {
    const own = { id: "own" };
    const input = parts({ record: { id: "earlier" } });
    input.operations.execute.mockImplementation(() => {
      input.node.record = own;
      return Promise.resolve({ status: "succeeded" });
    });
    useAttempt();
    await run(input);
    expect(input.node.record).toBe(own);
  });
});

describe("a failing attempt", () => {
  it("pauses before the start for a pause error", async () => {
    const input = parts({ hasStarted: false });
    input.operations.execute.mockRejectedValue(new AgentPlanPausedError());
    useAttempt();
    await expect(run(input)).resolves.toEqual({ status: "paused" });
  });

  it("pauses before the start when the signal carries a pause", async () => {
    const input = parts();
    input.controller.abort(new AgentPlanPausedError());
    input.operations.execute.mockRejectedValue(new Error("x"));
    useAttempt();
    await expect(run(input)).resolves.toEqual({ status: "paused" });
  });

  it("fails once the node started", async () => {
    const input = parts();
    input.operations.execute.mockImplementation(() => {
      input.node.hasStarted = true;
      return Promise.reject(new AgentPlanPausedError());
    });
    useAttempt();
    await expect(run(input)).resolves.toEqual({ status: "failed" });
  });

  it("fails for any other error", async () => {
    const input = parts();
    input.operations.execute.mockRejectedValue(new Error("x"));
    useAttempt();
    await expect(run(input)).resolves.toEqual({ status: "failed" });
  });
});

describe("the retry loop", () => {
  it("shares the session of a group member without events", async () => {
    const captured = useAttempt();
    await run(parts({ sessionGroup: "g" }));
    expect(captured.last().isSharedSession).toBe(true);
    await run(parts({ sessionGroup: "g", receivesEvents: true }));
    expect(captured.last().isSharedSession).toBe(false);
    await run(parts());
    expect(captured.last().isSharedSession).toBe(false);
  });

  it("reads the last session and saves the retry", async () => {
    const input = parts({ record: { id: "r" } });
    const captured = useAttempt();
    await run(input);
    expect(captured.last().lastSession()).toBe(input.node.record);
    const retry = { state: "waiting" };
    await expect(captured.last().save(retry)).resolves.toBe(input.node.record);
    expect(input.node.retry).toBe(retry);
    expect(input.operations.save).toHaveBeenCalledWith({ retry });
    captured.last().waiting();
    expect(input.node.hasStarted).toBe(false);
    expect(input.node.control).toBe(input.control);
  });

  it("waits without a dispatch hook", async () => {
    const input = parts();
    delete input.control.awaitDispatch;
    const captured = useAttempt();
    await run(input);
    expect(() => captured.last().waiting()).not.toThrow();
  });

  it("pauses when a pause cancels the loop before the start", async () => {
    const input = parts({ hasStarted: false });
    input.controller.abort(new AgentPlanPausedError());
    vi.mocked(runPlanStepWithRetry).mockRejectedValue(new Error("x"));
    await expect(run(input)).resolves.toEqual({ status: "paused" });
  });

  it("fails with the error when nothing aborted", async () => {
    const input = parts();
    vi.mocked(runPlanStepWithRetry).mockRejectedValue(new Error("x"));
    await run(input);
    expect(input.operations.failure).toHaveBeenCalledWith(new Error("x"));
    const unaborted = parts({ hasStarted: false });
    vi.mocked(runPlanStepWithRetry).mockRejectedValue(new Error("y"));
    await run(unaborted);
    expect(unaborted.operations.failure).toHaveBeenCalledWith(new Error("y"));
  });

  it("confirms the cancellation and stores a cancelled retry", async () => {
    const input = parts({ retry: { state: "waiting", nextAttemptAt: "t" } });
    input.controller.abort();
    vi.mocked(runPlanStepWithRetry).mockRejectedValue(new Error("x"));
    await run(input);
    expect(input.node.retry).toEqual({
      state: "cancelled",
      nextAttemptAt: null,
    });
    expect(input.operations.save).toHaveBeenCalledWith({
      retry: input.node.retry,
    });
    expect(input.operations.failure).toHaveBeenCalledWith(
      expect.any(AgentPlanCancelledError),
    );
  });

  it("confirms the cancellation of a node without retry", async () => {
    const input = parts({ hasStarted: true });
    input.controller.abort(new AgentPlanPausedError());
    vi.mocked(runPlanStepWithRetry).mockRejectedValue(new Error("x"));
    await run(input);
    expect(input.operations.save).not.toHaveBeenCalled();
    expect(input.operations.failure).toHaveBeenCalledWith(
      expect.any(AgentPlanCancelledError),
    );
  });
});
