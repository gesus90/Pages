import { describe, expect, it } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import {
  AgentToolPreflightError,
  AgentToolReadinessError,
} from "./AgentToolReadinessError";

describe("AgentToolReadinessError", () => {
  it("carries the tool, its status and the diagnostic", () => {
    const error = new AgentToolReadinessError(
      "codex",
      "missing_dependency",
      "not_installed",
    );
    expect(error).toBeInstanceOf(AgentError);
    expect(error).toMatchObject({
      name: "AgentToolReadinessError",
      code: "agent_tool_not_ready",
      tool: "codex",
      status: "missing_dependency",
      diagnostic: "not_installed",
    });
  });

  it("keeps the refusal of the readiness error in the preflight error", () => {
    const original = new AgentToolReadinessError(
      "workspace",
      "unsupported",
      "not_installed",
    );
    const preflight = new AgentToolPreflightError(original);
    expect(preflight).toBeInstanceOf(AgentToolReadinessError);
    expect(preflight).toMatchObject({
      tool: "workspace",
      status: "unsupported",
      diagnostic: "not_installed",
    });
  });
});
