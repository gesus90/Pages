import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { planPauseGate } from "./AgentPlanPauseGate";
import { planTurnTimeout } from "./AgentPlanTimeout";

describe("planTurnTimeout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the parent signal without a deadline", () => {
    const parent = new AbortController();
    const timeout = planTurnTimeout("run-timeout-none", 0, parent.signal);
    expect(timeout.signal).toBe(parent.signal);
    expect(timeout.dispose()).toBeUndefined();
  });

  it("aborts with a timeout error once the deadline passes", () => {
    const parent = new AbortController();
    const timeout = planTurnTimeout("run-timeout-expire", 250, parent.signal);
    vi.advanceTimersByTime(100);
    expect(timeout.signal.aborted).toBe(false);
    vi.advanceTimersByTime(300);
    expect(timeout.signal.aborted).toBe(true);
    expect((timeout.signal.reason as DOMException).name).toBe("TimeoutError");
    timeout.dispose();
  });

  it("does not count the time of a pause", () => {
    const parent = new AbortController();
    const gate = planPauseGate("run-timeout-pause");
    const timeout = planTurnTimeout("run-timeout-pause", 250, parent.signal);
    gate.pause();
    vi.advanceTimersByTime(1000);
    expect(timeout.signal.aborted).toBe(false);
    gate.resume();
    vi.advanceTimersByTime(400);
    expect(timeout.signal.aborted).toBe(true);
    timeout.dispose();
  });

  it("stops the timer and the pause listener on dispose", () => {
    const parent = new AbortController();
    const timeout = planTurnTimeout("run-timeout-dispose", 250, parent.signal);
    timeout.dispose();
    vi.advanceTimersByTime(1000);
    expect(timeout.signal.aborted).toBe(false);
  });
});
