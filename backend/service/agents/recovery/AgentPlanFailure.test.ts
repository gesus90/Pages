import { describe, expect, it } from "vitest";

import { classifyPlanFailure, planRecoveryReason } from "./AgentPlanFailure";
import { runOf, stepResult } from "./AgentPlanRecoveryTestFixture";

describe("classifyPlanFailure", () => {
  it("reports a cancelled step as cancelled whatever its error says", () => {
    const step = stepResult({ status: "cancelled", error: "timeout" });

    expect(classifyPlanFailure(step)).toBe("cancelled");
  });

  it("maps a known error code to its failure class", () => {
    const step = stepResult({ status: "failed", error: "plan_script_timeout" });

    expect(classifyPlanFailure(step)).toBe("timeout");
  });

  it("keeps an unknown error terminal", () => {
    const step = stepResult({ status: "failed", error: "unheard_of" });

    expect(classifyPlanFailure(step)).toBe("terminal");
  });

  it("keeps a step without an error terminal", () => {
    expect(classifyPlanFailure(stepResult({ status: "failed" }))).toBe(
      "terminal",
    );
  });

  it("does not read inherited object keys as error codes", () => {
    const step = stepResult({ status: "failed", error: "toString" });

    expect(classifyPlanFailure(step)).toBe("terminal");
  });
});

describe("planRecoveryReason", () => {
  const recoverable = stepResult({
    status: "failed",
    error: "plan_interrupted",
  });

  it("offers no recovery after a stop request", () => {
    const run = runOf({ stopRequested: true, steps: [recoverable] });

    expect(planRecoveryReason(run)).toBeUndefined();
  });

  it("offers no recovery for a cancelled run", () => {
    const run = runOf({ status: "cancelled", steps: [recoverable] });

    expect(planRecoveryReason(run)).toBeUndefined();
  });

  it("offers no recovery without a failed step", () => {
    const run = runOf({ steps: [stepResult({ status: "succeeded" })] });

    expect(planRecoveryReason(run)).toBeUndefined();
  });

  it("offers no recovery when one failure is terminal", () => {
    const terminal = stepResult({ id: "other", status: "failed", error: "x" });
    const run = runOf({ steps: [recoverable, terminal] });

    expect(planRecoveryReason(run)).toBeUndefined();
  });

  it("marks a run whose failures are all known as recoverable", () => {
    const run = runOf({ steps: [recoverable] });

    expect(planRecoveryReason(run)).toEqual({
      state: "recoverable",
      requiresReconciliation: true,
    });
  });
});
