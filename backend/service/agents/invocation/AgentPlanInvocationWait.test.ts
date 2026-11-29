import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { hasUnconfirmedRunCloseout } from "../AgentPlanRunState";
import { AgentPlanInvocationWait } from "./AgentPlanInvocationWait";
import { AgentPlanInvocationWakeups } from "./AgentPlanInvocationWakeups";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("../AgentPlanRunState", () => ({
  hasUnconfirmedRunCloseout: vi.fn(),
}));

const text = (
  value: string,
): { readonly type: "text"; readonly text: string } => ({
  type: "text",
  text: value,
});

function record(overrides: object = {}): never {
  return stub<never>({
    id: "i",
    wait: "result",
    signalName: null,
    decidedAt: null,
    targetRunId: "t",
    targetStatus: null,
    deadlineAt: null,
    start: "done",
    isDetached: false,
    contract: {
      returns: [
        { name: "r", type: "text" },
        { name: "n", type: "number" },
      ],
    },
    ...overrides,
  });
}

interface Setup {
  readonly invocations: Record<
    | "find"
    | "signal"
    | "decide"
    | "decideTimeout"
    | "cancelStart"
    | "hasReservation"
    | "recordCleanupOpen",
    Mock
  >;
  readonly runs: { readonly find: Mock };
  readonly wakeups: AgentPlanInvocationWakeups;
  readonly stop: Mock;
  readonly wait: AgentPlanInvocationWait;
}

function create(): Setup {
  const invocations = {
    find: vi.fn().mockResolvedValue(null),
    signal: vi.fn().mockResolvedValue(null),
    decide: vi.fn().mockResolvedValue(undefined),
    decideTimeout: vi.fn().mockResolvedValue(undefined),
    cancelStart: vi.fn().mockResolvedValue(undefined),
    hasReservation: vi.fn().mockResolvedValue(false),
    recordCleanupOpen: vi.fn().mockResolvedValue(undefined),
  };
  const runs = { find: vi.fn().mockResolvedValue(null) };
  const wakeups = new AgentPlanInvocationWakeups();
  const stop = vi.fn().mockResolvedValue(undefined);
  return {
    invocations,
    runs,
    wakeups,
    stop,
    wait: new AgentPlanInvocationWait(
      stub<never>({
        invocations,
        runs,
        wakeups,
        stop,
      }),
    ),
  };
}

const ended = (status: string, returned?: object): object => ({
  id: "t",
  status,
  steps: [
    {
      status: "succeeded",
      returned: returned ?? { r: text("v"), n: text("wrong") },
    },
  ],
});

describe("AgentPlanInvocationWait evaluate (1)", () => {
  beforeEach(() => {
    vi.mocked(hasUnconfirmedRunCloseout).mockReset().mockReturnValue(false);
    vi.mocked(logCaughtError).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns a decided call untouched", async () => {
    const { wait, invocations } = create();
    const decided = record({ decidedAt: "x" });

    expect(await wait.evaluate(decided)).toBe(decided);
    expect(invocations.find).not.toHaveBeenCalled();
  });

  it("decides a succeeded target with its return values", async () => {
    const { wait, invocations, runs } = create();
    runs.find.mockResolvedValue(ended("succeeded"));

    await wait.evaluate(record());

    expect(invocations.decide).toHaveBeenCalledWith(
      "i",
      {
        state: "succeeded",
        reason: null,
        outcome: { values: { "return:r": text("v") } },
      },
      expect.any(String),
    );
  });

  it("waits while the ended target still holds resources", async () => {
    const { wait, invocations, runs } = create();
    runs.find.mockResolvedValue(ended("succeeded"));
    invocations.hasReservation.mockResolvedValue(true);
    const stored = record({ stored: true });
    invocations.find.mockResolvedValue(stored);

    expect(await wait.evaluate(record())).toBe(stored);
    expect(invocations.decide).not.toHaveBeenCalled();
    expect(invocations.decideTimeout).toHaveBeenCalledOnce();
  });

  it.each([
    ["cancelled", {}, "plan_jump_target_cancelled"],
    ["failed", {}, "plan_jump_target_failed"],
    ["succeeded", { wait: "signal" }, "plan_jump_no_signal"],
  ])("fails for a %s target", async (status, extra, reason) => {
    const { wait, invocations, runs } = create();
    runs.find.mockResolvedValue(ended(status));

    await wait.evaluate(record(extra));

    expect(invocations.decide).toHaveBeenCalledWith(
      "i",
      { state: "failed", reason, outcome: null },
      expect.any(String),
    );
  });

  it("fails for an open cleanup", async () => {
    const { wait, invocations, runs } = create();
    runs.find.mockResolvedValue(ended("succeeded"));
    vi.mocked(hasUnconfirmedRunCloseout).mockReturnValue(true);

    await wait.evaluate(record());

    expect(invocations.decide).toHaveBeenCalledWith(
      "i",
      expect.objectContaining({ reason: "plan_jump_cleanup_open" }),
      expect.any(String),
    );
  });

  it("accepts a signal with and without payload", async () => {
    const { wait, invocations } = create();
    invocations.signal.mockResolvedValueOnce({ payload: text("p") });
    invocations.signal.mockResolvedValueOnce({ payload: null });

    await wait.evaluate(record({ wait: "signal", signalName: "go" }));
    await wait.evaluate(record({ wait: "signal", signalName: "go" }));

    expect(invocations.decide).toHaveBeenNthCalledWith(
      1,
      "i",
      {
        state: "signalled",
        reason: null,
        outcome: { values: { "payload-out": text("p") } },
      },
      expect.any(String),
    );
    expect(invocations.decide).toHaveBeenNthCalledWith(
      2,
      "i",
      { state: "signalled", reason: null, outcome: { values: {} } },
      expect.any(String),
    );
  });
});

describe("AgentPlanInvocationWait evaluate (2)", () => {
  beforeEach(() => {
    vi.mocked(hasUnconfirmedRunCloseout).mockReset().mockReturnValue(false);
    vi.mocked(logCaughtError).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("looks for the end of the target after an unaccepted signal", async () => {
    const { wait, invocations } = create();

    await wait.evaluate(
      record({ wait: "signal", signalName: "go", targetRunId: null }),
    );

    expect(invocations.signal).toHaveBeenCalledWith("i", "go");
    expect(invocations.decideTimeout).toHaveBeenCalledOnce();
  });

  it("checks the deadline for a running target and a failed read", async () => {
    const running = create();
    running.runs.find.mockResolvedValue({ status: "running" });
    await running.wait.evaluate(record());
    expect(running.invocations.decideTimeout).toHaveBeenCalledOnce();

    const broken = create();
    broken.runs.find.mockRejectedValue(new Error("db"));
    await broken.wait.evaluate(record());
    expect(logCaughtError).toHaveBeenCalledOnce();
    expect(broken.invocations.decideTimeout).toHaveBeenCalledOnce();
  });
});

describe("AgentPlanInvocationWait wait", () => {
  beforeEach(() => {
    vi.mocked(hasUnconfirmedRunCloseout).mockReset().mockReturnValue(false);
    vi.mocked(logCaughtError).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns at once for an aborted wait", async () => {
    const { wait } = create();
    const controller = new AbortController();
    controller.abort();
    const current = record();

    expect(await wait.wait(current, controller.signal)).toBe(current);
  });

  it("sleeps until a wake-up, then decides", async () => {
    const { wait, invocations, wakeups } = create();
    const decided = record({ decidedAt: "x" });
    invocations.find.mockResolvedValueOnce(record()).mockResolvedValue(decided);

    const pending = wait.wait(record(), new AbortController().signal);
    await vi.waitFor(() => {
      expect(invocations.find).toHaveBeenCalledOnce();
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    wakeups.notify("i");

    expect(await pending).toBe(decided);
  });

  it("wakes at the deadline and after an abort during the check", async () => {
    vi.useFakeTimers();
    const { wait, invocations } = create();
    const decided = record({ decidedAt: "x" });
    const deadline = new Date(Date.now() + 10_000).toISOString();
    invocations.find
      .mockResolvedValueOnce(record({ deadlineAt: deadline }))
      .mockResolvedValue(decided);

    const pending = wait.wait(
      record({ deadlineAt: deadline }),
      new AbortController().signal,
    );
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toBe(decided);

    const controller = new AbortController();
    const stored = record();
    invocations.find.mockImplementation(() => {
      controller.abort();
      return Promise.resolve(stored);
    });
    expect(await wait.wait(record(), controller.signal)).toBe(stored);
  });

  it("rechecks soon when the target has ended, and aborts mid-sleep", async () => {
    vi.useFakeTimers();
    const { wait, invocations } = create();
    const controller = new AbortController();
    const open = record({ targetStatus: "succeeded" });
    invocations.find.mockResolvedValue(open);

    const pending = wait.wait(open, controller.signal);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(invocations.find.mock.calls.length).toBeGreaterThan(1);
    controller.abort();

    expect(await pending).toBe(open);
  });

  it("sleeps at least a short moment past a deadline and caps long ones", async () => {
    vi.useFakeTimers();
    const { wait, invocations } = create();
    const controller = new AbortController();
    const past = record({
      deadlineAt: new Date(Date.now() - 1000).toISOString(),
      targetStatus: "running",
    });
    invocations.find.mockResolvedValue(past);

    const pending = wait.wait(past, controller.signal);
    await vi.advanceTimersByTimeAsync(60);
    expect(invocations.find.mock.calls.length).toBeGreaterThan(1);
    controller.abort();
    await pending;
  });
});

describe("AgentPlanInvocationWait cancel and release", () => {
  beforeEach(() => {
    vi.mocked(hasUnconfirmedRunCloseout).mockReset().mockReturnValue(false);
    vi.mocked(logCaughtError).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("cancels the call and stops its running target", async () => {
    vi.useFakeTimers();
    const { wait, invocations, runs, stop } = create();
    invocations.find.mockResolvedValue(record({ start: "pending" }));
    runs.find
      .mockResolvedValueOnce({ status: "running" })
      .mockResolvedValue({ id: "t", status: "cancelled", steps: [] });

    const result = wait.cancel(record(), "why");
    await vi.advanceTimersByTimeAsync(300);

    expect(await result).toBe("confirmed");
    expect(invocations.decide).toHaveBeenCalledWith(
      "i",
      { state: "cancelled", reason: "why", outcome: null },
      expect.any(String),
    );
    expect(invocations.cancelStart).toHaveBeenCalledWith(
      "i",
      expect.any(String),
    );
    expect(stop).toHaveBeenCalledWith("t");
  });

  it("leaves a detached call alone", async () => {
    const { wait, invocations, stop } = create();
    invocations.find.mockResolvedValue(record({ isDetached: true }));

    expect(await wait.release(record())).toBe("confirmed");
    expect(stop).not.toHaveBeenCalled();
  });

  it("confirms a call without a target run and uses the given record when the store lost it", async () => {
    const { wait } = create();

    expect(await wait.release(record({ targetRunId: null }))).toBe("confirmed");
  });

  it("records an open cleanup when stopping fails", async () => {
    const { wait, invocations, runs, stop } = create();
    invocations.find.mockResolvedValue(record());
    runs.find.mockResolvedValue({ status: "running" });
    stop.mockRejectedValue(new Error("no"));

    expect(await wait.release(record())).toBe("open");
    expect(invocations.recordCleanupOpen).toHaveBeenCalledWith(
      "i",
      expect.any(String),
    );
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("reports an open cleanup of an ended run and a run that never ends", async () => {
    vi.useFakeTimers();
    const { wait, invocations, runs } = create();
    invocations.find.mockResolvedValue(record());
    runs.find.mockResolvedValue({ id: "t", status: "failed", steps: [] });
    vi.mocked(hasUnconfirmedRunCloseout).mockReturnValue(true);
    expect(await wait.release(record())).toBe("open");

    runs.find.mockResolvedValue({ status: "running" });
    const stuck = wait.release(record());
    await vi.advanceTimersByTimeAsync(21_000);
    expect(await stuck).toBe("open");
  });

  it("confirms a target that is already gone", async () => {
    const { wait, invocations, runs } = create();
    invocations.find.mockResolvedValue(record());
    runs.find.mockResolvedValue(null);
    vi.useFakeTimers();

    const result = wait.release(record());
    await vi.advanceTimersByTimeAsync(21_000);

    expect(await result).toBe("open");
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
