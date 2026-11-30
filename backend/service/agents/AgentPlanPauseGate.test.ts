import { describe, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";

import {
  AgentPlanPauseGate,
  forgetPlanPauseGate,
  planPauseGate,
} from "./AgentPlanPauseGate";

describe("AgentPlanPauseGate", () => {
  it("reports the current state to a new listener and stops on unsubscribe", () => {
    const gate = new AgentPlanPauseGate();
    const listener = vi.fn();
    const unsubscribe = gate.listen(listener);
    expect(listener).toHaveBeenLastCalledWith(false);
    gate.pause();
    expect(listener).toHaveBeenLastCalledWith(true);
    gate.resume();
    expect(listener).toHaveBeenLastCalledWith(false);
    unsubscribe();
    gate.pause();
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("does not wait while the gate is open", async () => {
    const gate = new AgentPlanPauseGate();
    await expect(
      gate.wait(new AbortController().signal),
    ).resolves.toBeUndefined();
  });

  it("wakes a waiter on resume", async () => {
    const gate = new AgentPlanPauseGate();
    gate.pause();
    const waiting = gate.wait(new AbortController().signal);
    gate.resume();
    await expect(waiting).resolves.toBeUndefined();
  });

  it("cancels a waiter on abort and an aborted signal", async () => {
    const gate = new AgentPlanPauseGate();
    gate.pause();
    const controller = new AbortController();
    const waiting = gate.wait(controller.signal);
    controller.abort();
    await expect(waiting).rejects.toBeInstanceOf(AgentPlanCancelledError);
    await expect(gate.wait(controller.signal)).rejects.toBeInstanceOf(
      AgentPlanCancelledError,
    );
  });
});

describe("planPauseGate", () => {
  it("shares one gate per run until it is forgotten", () => {
    const gate = planPauseGate("run");
    expect(planPauseGate("run")).toBe(gate);
    forgetPlanPauseGate("run");
    expect(planPauseGate("run")).not.toBe(gate);
    forgetPlanPauseGate("run");
  });

  it("wakes waiters when forgetting and tolerates unknown runs", async () => {
    const gate = planPauseGate("other");
    gate.pause();
    const waiting = gate.wait(new AbortController().signal);
    forgetPlanPauseGate("other");
    await expect(waiting).resolves.toBeUndefined();
    expect(() => forgetPlanPauseGate("unknown")).not.toThrow();
  });
});
