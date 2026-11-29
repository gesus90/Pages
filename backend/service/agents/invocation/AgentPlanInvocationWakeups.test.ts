import { describe, expect, it, vi } from "vitest";

import { AgentPlanInvocationWakeups } from "./AgentPlanInvocationWakeups";

describe("AgentPlanInvocationWakeups", () => {
  it("wakes the waiters of one call only", () => {
    const wakeups = new AgentPlanInvocationWakeups();
    const first = vi.fn();
    const second = vi.fn();
    const other = vi.fn();
    wakeups.subscribe("a", first);
    wakeups.subscribe("a", second);
    wakeups.subscribe("b", other);

    wakeups.notify("a");

    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
  });

  it("stops waking a waiter that unsubscribed", () => {
    const wakeups = new AgentPlanInvocationWakeups();
    const kept = vi.fn();
    const removed = vi.fn();
    wakeups.subscribe("a", kept);
    const unsubscribe = wakeups.subscribe("a", removed);

    unsubscribe();
    wakeups.notify("a");

    expect(kept).toHaveBeenCalledOnce();
    expect(removed).not.toHaveBeenCalled();
  });

  it("forgets a call whose last waiter left", () => {
    const wakeups = new AgentPlanInvocationWakeups();
    const wake = vi.fn();
    wakeups.subscribe("a", wake)();

    wakeups.notifyAll();
    wakeups.notify("unknown");

    expect(wake).not.toHaveBeenCalled();
  });

  it("wakes every call", () => {
    const wakeups = new AgentPlanInvocationWakeups();
    const first = vi.fn();
    const second = vi.fn();
    wakeups.subscribe("a", first);
    wakeups.subscribe("b", second);

    wakeups.notifyAll();

    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
  });
});
