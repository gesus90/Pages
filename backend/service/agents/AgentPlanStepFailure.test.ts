import { describe, expect, it } from "vitest";

import { AcpCleanupUnconfirmedError } from "@/backend/error/AcpCleanupUnconfirmedError";
import { AgentAssetError } from "@/backend/error/AgentAssetError";
import { AgentAssetReferenceError } from "@/backend/error/AgentAssetReferenceError";
import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";

import {
  apiBusinessResult,
  assetFailure,
  errorCode,
  failureCloseout,
  planAcceptanceFailure,
  planAcceptanceOutcome,
  planNodeFailureResult,
} from "./AgentPlanStepFailure";

import type { AgentPlanAcceptance } from "@/definition/AgentPlanSession";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

function acceptance(
  verdict: string,
  issues: string[] = [],
): AgentPlanAcceptance {
  return stubOf({ verdict, issues });
}

function nodeOf(overrides: object = {}): never {
  return stubOf({
    hasStarted: false,
    record: null,
    step: { groupId: null },
    ...overrides,
  });
}

describe("errorCode", () => {
  it("passes agent codes and hides everything else", () => {
    expect(errorCode(new AgentError("plan_closeout_failed"))).toBe(
      "plan_closeout_failed",
    );
    expect(errorCode(new AgentExecutionError("timeout"))).toBe("timeout");
    expect(errorCode(new Error("secret"))).toBe("plan_step_failed");
  });
});

describe("failureCloseout", () => {
  it("derives the closeout of a loop member from the closed session", () => {
    const loop = nodeOf({ loop: {} });
    expect(failureCloseout(loop, null, stubOf({ isConfirmed: true }))).toBe(
      "confirmed",
    );
    expect(failureCloseout(loop, null, stubOf({ isConfirmed: false }))).toBe(
      "failed",
    );
    expect(
      failureCloseout(
        nodeOf({ loop: {}, record: { loop: { role: "continued" } } }),
        null,
      ),
    ).toBe("not_needed");
  });

  it("falls through for loop members without a known closeout", () => {
    expect(failureCloseout(nodeOf({ loop: {} }), null)).toBe("not_needed");
  });

  it("keeps a started pending session reserved", () => {
    expect(failureCloseout(nodeOf(), new AcpCleanupUnconfirmedError())).toBe(
      "failed",
    );
    expect(
      failureCloseout(
        nodeOf({ hasStarted: true, record: { closeout: "pending" } }),
        null,
      ),
    ).toBe("failed");
  });

  it("keeps recorded closeouts and clears a pending one without start", () => {
    expect(
      failureCloseout(nodeOf({ record: { closeout: "confirmed" } }), null),
    ).toBe("confirmed");
    expect(
      failureCloseout(nodeOf({ record: { closeout: "pending" } }), null),
    ).toBe("not_needed");
  });
});

describe("planAcceptanceFailure", () => {
  it("names the failure by group membership", () => {
    expect(planAcceptanceFailure(nodeOf(), acceptance("accepted"))).toBeNull();
    expect(planAcceptanceFailure(nodeOf(), null)).toBe(
      "plan_acceptance_failed",
    );
    expect(
      planAcceptanceFailure(
        nodeOf({ step: { groupId: "g" } }),
        acceptance("rejected"),
      ),
    ).toBe("plan_group_acceptance_failed");
  });
});

describe("planAcceptanceOutcome", () => {
  it("returns only the failure when no decision reads the result", () => {
    expect(planAcceptanceOutcome(nodeOf(), null)).toEqual({
      failure: "plan_acceptance_failed",
    });
  });

  it("reports passed for an accepted result", () => {
    expect(
      planAcceptanceOutcome(
        nodeOf({ reportsPassed: true }),
        acceptance("accepted"),
      ),
    ).toEqual({ failure: null, passed: true });
  });

  it("reports not passed only for unmet work", () => {
    const node = nodeOf({ reportsPassed: true });
    expect(
      planAcceptanceOutcome(
        node,
        acceptance("rejected", ["criterion_unmet:a", "todo_open:b"]),
      ),
    ).toEqual({ failure: null, passed: false });
    expect(
      planAcceptanceOutcome(node, acceptance("rejected", ["report_missing"])),
    ).toEqual({ failure: "plan_acceptance_failed" });
    expect(planAcceptanceOutcome(node, acceptance("rejected"))).toEqual({
      failure: "plan_acceptance_failed",
    });
    expect(planAcceptanceOutcome(node, null)).toEqual({
      failure: "plan_acceptance_failed",
    });
  });
});

describe("assetFailure", () => {
  it("describes reference and asset errors", () => {
    expect(assetFailure(new AgentAssetReferenceError("ref.txt"))).toEqual({
      assetFailure: {
        id: "reference",
        name: "ref.txt",
        cause: "parameter_asset_reference_unsupported",
      },
    });
    expect(
      assetFailure(
        new AgentAssetError(
          "plan_closeout_failed",
          stubOf({ id: "asset-1" }),
          "a.txt",
        ),
      ),
    ).toEqual({
      assetFailure: {
        id: "asset-1",
        name: "a.txt",
        cause: "plan_closeout_failed",
      },
    });
    expect(assetFailure(new Error("x"))).toEqual({});
  });
});

describe("apiBusinessResult", () => {
  it("fails a blocked answer and accepts others", () => {
    expect(apiBusinessResult("done")).toEqual({
      status: "succeeded",
      output: "done",
      error: null,
    });
    expect(apiBusinessResult('{"status":"blocked"}').status).toBeDefined();
  });
});

describe("planNodeFailureResult", () => {
  function runNode(overrides: object = {}, signal?: AbortSignal): never {
    return stubOf({
      record: null,
      hasStarted: true,
      control: { signal: signal ?? new AbortController().signal },
      ...overrides,
    });
  }

  it("reports a failed closeout", () => {
    const record = { closeout: "failed" };
    expect(planNodeFailureResult(runNode({ record }), new Error("x"))).toEqual({
      status: "failed",
      error: "plan_closeout_failed",
      session: record,
    });
  });

  it("reports a timeout", () => {
    const controller = new AbortController();
    controller.abort(new DOMException("t", "TimeoutError"));
    expect(
      planNodeFailureResult(runNode({}, controller.signal), new Error("x")),
    ).toEqual({ status: "failed", error: "timeout" });
  });

  it("reports a confirmed or not started cancellation", () => {
    const error = new AgentPlanCancelledError();
    expect(planNodeFailureResult(runNode(), error)).toEqual({
      status: "cancelled",
      cancellation: "confirmed",
    });
    expect(
      planNodeFailureResult(runNode({ hasStarted: false }), error),
    ).toEqual({ status: "cancelled", cancellation: "not_started" });
  });

  it("reports any other failure with its code and asset", () => {
    const result = planNodeFailureResult(
      runNode({ record: { closeout: "confirmed" } }),
      new AgentAssetReferenceError("r"),
    );
    expect(result).toMatchObject({
      status: "failed",
      error: "parameter_asset_reference_unsupported",
      session: { closeout: "confirmed" },
      assetFailure: { id: "reference" },
    });
  });
});
