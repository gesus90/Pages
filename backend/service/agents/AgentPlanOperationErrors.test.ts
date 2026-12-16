import { describe, expect, it } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { AgentPlanForcedReleaseError } from "@/backend/error/AgentPlanForcedReleaseError";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";
import { AgentPlanValidationError } from "@/backend/error/AgentPlanValidationError";

import { translatePlanError } from "./AgentPlanOperationErrors";

import type { AgentErrorCode } from "@/backend/error/AgentErrors";
import type { AgentExecutionErrorCode } from "@/backend/error/AgentExecutionErrors";
import type { AgentPlanRecoveryErrorCode } from "@/definition/AgentPlanRecovery";

function translated(error: unknown): AgentOperationError {
  const result = translatePlanError(error);
  expect(result).toBeInstanceOf(AgentOperationError);
  return result as AgentOperationError;
}

describe("translatePlanError", () => {
  it("passes an unknown error through", () => {
    const error = new Error("x");
    expect(translatePlanError(error)).toBe(error);
  });

  it("names the findings of a graph check, capped at fifty", () => {
    const issues = Array.from({ length: 60 }, (_, index) => ({
      nodeId: `n${index}`,
      port: "in",
      reason: "missing",
      ...(index === 0 ? { asset: "asset-1" } : {}),
    }));
    const result = translated(new AgentPlanValidationError(issues as never));
    const details = result.details as unknown as {
      reason: string;
      issues: { asset?: string; problem: string }[];
    };
    expect(details.reason).toBe("graph_invalid");
    expect(details.issues).toHaveLength(50);
    expect(details.issues[0]).toMatchObject({
      asset: "asset-1",
      problem: "missing",
    });
    expect(details.issues[1]).not.toHaveProperty("asset");
  });

  it.each([
    ["plan_access_denied", "NOT_FOUND"],
    ["template_not_found", "NOT_FOUND"],
    ["forbidden", "FORBIDDEN"],
    ["plan_project_owner_only", "FORBIDDEN"],
    ["plan_team_forbidden", "FORBIDDEN"],
    ["plan_owner_forbidden", "FORBIDDEN"],
    ["plan_script_approval_forbidden", "FORBIDDEN"],
    ["template_owner_only", "FORBIDDEN"],
    ["plan_context_changed", "CONFLICT"],
    ["plan_conflict", "CONFLICT"],
    ["workspace_something", "INVALID_REQUEST"],
    ["plan_invalid", "INVALID_REQUEST"],
    ["plan_pause_required", "INVALID_REQUEST"],
    ["agent_error_without_reason", "INVALID_REQUEST"],
  ])("maps the agent error %s to %s", (code, expected) => {
    const result = translated(new AgentError(code as AgentErrorCode));
    expect(result.code).toBe(expected);
  });

  it("keeps the reason of a context change and of a plan refusal", () => {
    expect(translated(new AgentError("plan_context_changed")).details).toEqual({
      reason: "plan_context_changed",
    });
    expect(JSON.stringify(translated(new AgentError("plan_invalid")))).toBe(
      JSON.stringify(
        new AgentOperationError("INVALID_REQUEST", { reason: "graph_invalid" }),
      ),
    );
  });

  it.each([
    ["credentialsInText", "credentials_in_text"],
    ["modelUnavailable", "model_unavailable"],
    ["reasoningUnsupported", "reasoning_unsupported"],
    ["other", "parameter_reference_unavailable"],
  ])("maps the execution error %s", (code, reason) => {
    const result = translated(
      new AgentExecutionError(code as AgentExecutionErrorCode),
    );
    expect(JSON.stringify(result)).toBe(
      JSON.stringify(
        new AgentOperationError("INVALID_REQUEST", { reason: reason as never }),
      ),
    );
  });

  it("maps the recovery errors", () => {
    expect(translated(new AgentPlanRecoveryError("access_denied")).code).toBe(
      "NOT_FOUND",
    );
    expect(
      translated(new AgentPlanRecoveryError("revision_conflict")).code,
    ).toBe("CONFLICT");
    expect(
      translated(new AgentPlanRecoveryError("idempotency_conflict")).code,
    ).toBe("CONFLICT");
    const failure: object = { kind: "x" };
    expect(
      translated(
        new AgentPlanRecoveryError("cleanup_unconfirmed", failure as never),
      ).code,
    ).toBe("INVALID_REQUEST");
    expect(
      translated(new AgentPlanRecoveryError("cleanup_unconfirmed")).code,
    ).toBe("INVALID_REQUEST");
    expect(
      translated(
        new AgentPlanRecoveryError("zzz" as AgentPlanRecoveryErrorCode),
      ).code,
    ).toBe("INVALID_REQUEST");
  });
});

describe("translatePlanError forced release", () => {
  it.each([
    ["preview_changed", "CONFLICT"],
    ["lease_open", "INVALID_REQUEST"],
  ] as const)("names the forced release refusal %s", (refusal, code) => {
    const result = translated(
      new AgentPlanForcedReleaseError({ code: refusal }),
    );
    expect(result.code).toBe(code);
    expect(result.details).toEqual({
      reason: "plan_forced_release_refused",
      refusal: { code: refusal },
    });
  });
});
