import { describe, expect, it, vi } from "vitest";

import { guardPlanStepStart } from "./AgentPlanStepDispatch";

import type { StepRunControl } from "./AgentPlanStepRunner";
import type { PreparedPlanStep } from "./AgentPlanStepStart";

const wait = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("./AgentPlanPauseGate", () => ({
  planPauseGate: () => ({ wait }),
}));

function preparedOf(beforeStart?: () => Promise<void>): PreparedPlanStep {
  return { input: { beforeStart, name: "x" } } as unknown as PreparedPlanStep;
}

function controlOf(
  signal: AbortSignal,
  claimStart?: () => void,
): StepRunControl {
  return { signal, claimStart } as unknown as StepRunControl;
}

describe("guardPlanStepStart", () => {
  it("waits at the gate, runs the hook and claims the start", async () => {
    const claimStart = vi.fn();
    const hook = vi.fn(() => Promise.resolve());
    const node = {
      hasStarted: false,
      control: controlOf(new AbortController().signal, claimStart),
      run: { id: "run-1" },
    };
    const guarded = guardPlanStepStart(node, preparedOf(hook));
    await guarded.input.beforeStart?.();
    expect(wait).toHaveBeenCalledWith(node.control.signal);
    expect(hook).toHaveBeenCalled();
    expect(claimStart).toHaveBeenCalled();
    expect(node.hasStarted).toBe(true);
  });

  it("works without a run, a hook and a claim", async () => {
    wait.mockClear();
    const node = {
      hasStarted: false,
      control: controlOf(new AbortController().signal),
    };
    await guardPlanStepStart(node, preparedOf()).input.beforeStart?.();
    expect(wait).not.toHaveBeenCalled();
    expect(node.hasStarted).toBe(true);
  });

  it("does not start an aborted step", async () => {
    const controller = new AbortController();
    controller.abort();
    const node = { hasStarted: false, control: controlOf(controller.signal) };
    await expect(
      guardPlanStepStart(node, preparedOf()).input.beforeStart?.(),
    ).rejects.toThrow();
    expect(node.hasStarted).toBe(false);
  });
});
