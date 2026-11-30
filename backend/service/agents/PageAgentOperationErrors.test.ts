import { describe, expect, it } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { translatePageAgentError } from "./PageAgentOperationErrors";

import type { AgentErrorCode } from "@/backend/error/AgentErrors";
import type { AgentExecutionErrorCode } from "@/backend/error/AgentExecutionErrors";

function translated(error: unknown): AgentOperationError {
  const result = translatePageAgentError(error);
  if (!(result instanceof AgentOperationError))
    throw new Error("not translated");
  return result;
}

describe("translatePageAgentError", () => {
  it("maps agent errors to fixed codes", () => {
    expect(translated(new AgentError("profile_not_found")).code).toBe(
      "NOT_FOUND",
    );
    expect(translated(new AgentError("profile_running")).details).toEqual({
      reason: "agent_running",
    });
    const conflict = translated(new AgentError("profile_conflict"));
    expect(conflict.code).toBe("CONFLICT");
    expect(conflict.details).toBeUndefined();
  });

  it("treats workspace errors as unusable references", () => {
    const code = "workspace_invalid" as AgentErrorCode;
    expect(translated(new AgentError(code)).details).toEqual({
      reason: "parameter_reference_unavailable",
    });
  });

  it("maps listed agent codes and leaves others without a reason", () => {
    expect(translated(new AgentError("agent_usage_denied")).details).toEqual({
      reason: "model_unavailable",
    });
    const other = translated(new AgentError("profile_invalid"));
    expect(other.code).toBe("INVALID_REQUEST");
    expect(other.details).toBeUndefined();
  });

  it("maps execution errors", () => {
    const code = (value: string): AgentOperationError =>
      translated(new AgentExecutionError(value as AgentExecutionErrorCode));
    expect(code("accessDenied").details).toEqual({
      reason: "model_unavailable",
    });
    expect(code("reasoningUnsupported").details).toEqual({
      reason: "reasoning_unsupported",
    });
    expect(code("credentialsInText").details).toEqual({
      reason: "credentials_in_text",
    });
    expect(code("somethingElse").details).toBeUndefined();
  });

  it("returns other errors unchanged", () => {
    const error = new Error("x");
    expect(translatePageAgentError(error)).toBe(error);
  });
});
