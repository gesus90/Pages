import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RunnerObservation } from "./RunnerObservation";

import type { RunnerJob, RunnerReply } from "@/definition/RunnerProtocol";

function jobFor(planId?: string): RunnerJob {
  return (planId ? { plan: { planId } } : {}) as unknown as RunnerJob;
}

describe("RunnerObservation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not attach a runner that has no supported jobs", () => {
    const observation = new RunnerObservation();
    const send = vi.fn();
    observation.configure("c", [jobFor("p")], false);
    observation.attach("c", send);
    observation.observe("p", true);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends opening and renewal observations only for known plans", () => {
    const observation = new RunnerObservation();
    const send = vi.fn<(reply: RunnerReply) => void>();
    observation.configure("c", [jobFor("p"), jobFor()], true);
    observation.attach("c", send);

    observation.observe("other", true);
    expect(send).not.toHaveBeenCalled();

    observation.observe("p", true);
    expect(send).toHaveBeenLastCalledWith({
      version: 1,
      type: "observation",
      planId: "p",
      leaseMilliseconds: 30_000,
      refresh: true,
    });

    observation.observe("p", false);
    expect(send).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(10_000);
    observation.observe("p", false);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ refresh: false }),
    );
  });

  it("renews a plan that was never sent immediately", () => {
    const observation = new RunnerObservation();
    const send = vi.fn<(reply: RunnerReply) => void>();
    observation.configure("c", [jobFor("p")], true);
    observation.attach("c", send);
    observation.observe("p", false);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ planId: "p", refresh: false }),
    );
  });

  it("drops expired viewers and replays valid ones on attach", () => {
    const observation = new RunnerObservation();
    observation.observe("old", true);
    vi.advanceTimersByTime(20_000);
    observation.observe("p", true);
    vi.advanceTimersByTime(15_000);
    observation.observe("keep", false);

    const send = vi.fn<(reply: RunnerReply) => void>();
    observation.configure("c", [jobFor("p"), jobFor("old")], true);
    observation.attach("c", send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      version: 1,
      type: "observation",
      planId: "p",
      leaseMilliseconds: 15_000,
      refresh: true,
    });
  });

  it("skips plans known to the previous channel and unviewed or expired plans", () => {
    const observation = new RunnerObservation();
    observation.observe("p", true);
    const first = vi.fn();
    observation.configure("c", [jobFor("p"), jobFor("unseen")], true);
    observation.attach("c", first);
    expect(first).toHaveBeenCalledTimes(1);

    const second = vi.fn();
    observation.attach("c", second);
    expect(second).not.toHaveBeenCalled();
  });

  it("forgets transport state on detach", () => {
    const observation = new RunnerObservation();
    const send = vi.fn();
    observation.configure("c", [jobFor("p")], true);
    observation.attach("c", send);
    observation.detach("c");
    observation.observe("p", true);
    expect(send).not.toHaveBeenCalled();
    observation.attach("c", send);
    expect(send).not.toHaveBeenCalled();
  });
});
