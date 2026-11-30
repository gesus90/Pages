import { describe, expect, it } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanValidationError } from "@/backend/error/AgentPlanValidationError";
import { AgentPlanWorkspaceConflictError } from "@/backend/error/AgentPlanWorkspaceConflictError";

import { AgentPlanPreparationFailures } from "./AgentPlanPreparationFailures";

function cast<Target>(value: unknown): Target {
  return value as Target;
}

function failing(error: unknown): () => Promise<never> {
  return () => Promise.reject(error);
}

describe("AgentPlanPreparationFailures", () => {
  it("returns the prepared value", async () => {
    const failures = new AgentPlanPreparationFailures();
    await expect(failures.capture("n", async () => 5)).resolves.toBe(5);
    expect(failures.snapshot()).toEqual({});
  });

  it("records validation issues by their node or the captured node", async () => {
    const failures = new AgentPlanPreparationFailures();
    const error = new AgentPlanValidationError([
      { nodeId: "a", reason: "manualStart" },
      { reason: "manualStart" },
    ] as never);
    await expect(failures.capture(["b", "c"], failing(error))).resolves.toBe(
      undefined,
    );
    expect(failures.snapshot()).toEqual({
      a: "plan_manual_start_unavailable",
      b: "plan_manual_start_unavailable",
      c: "plan_manual_start_unavailable",
    });
  });

  it("records workspace conflicts per node", async () => {
    const failures = new AgentPlanPreparationFailures();
    const error = new AgentPlanWorkspaceConflictError(
      cast<never>({
        nodes: [{ id: "x" }],
      }),
    );
    await failures.capture("n", failing(error));
    expect(failures.snapshot()).toEqual({ x: "plan_workspace_conflict" });
  });

  it("defers configuration errors and rethrows others", async () => {
    const failures = new AgentPlanPreparationFailures();
    await failures.capture("n", failing(new AgentError("parameter_invalid")));
    expect(failures.snapshot()).toEqual({ n: "parameter_invalid" });
    const refusal = new AgentError("plan_invalid");
    await expect(failures.capture("n", failing(refusal))).rejects.toBe(refusal);
    const plain = new Error("boom");
    await expect(failures.capture("n", failing(plain))).rejects.toBe(plain);
  });
});
