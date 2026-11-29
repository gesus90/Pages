import { describe, expect, it } from "vitest";

import { McpAgentError, toMcpAgentError } from "./McpAgentError";

import { AdministrationError } from "@/backend/error/AdministrationError";
import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";
import { McpWorkspaceError } from "../workspace/McpWorkspaceError";

describe("McpAgentError", () => {
  it("carries code, status and revision", () => {
    const error = new McpAgentError("conflict", 4);
    expect(error).toMatchObject({ code: "conflict", status: 409, revision: 4 });
    expect(new McpAgentError("forbidden").revision).toBeNull();
  });
});

describe("toMcpAgentError", () => {
  it("returns an agent error unchanged", () => {
    const error = new McpAgentError("running");
    expect(toMcpAgentError(error)).toBe(error);
  });

  it("maps employee errors", () => {
    expect(toMcpAgentError(new AgentEmployeeError("busy"))?.code).toBe(
      "running",
    );
    expect(toMcpAgentError(new AgentEmployeeError("usernameTaken"))?.code).toBe(
      "username_taken",
    );
  });

  it("maps administration errors", () => {
    expect(toMcpAgentError(new AdministrationError("notFound"))?.code).toBe(
      "not_found",
    );
    expect(toMcpAgentError(new AdministrationError("invalidInput"))?.code).toBe(
      "invalid_request",
    );
    expect(toMcpAgentError(new AdministrationError("forbidden"))?.code).toBe(
      "forbidden",
    );
  });

  it("maps shared workspace codes and drops the others", () => {
    expect(toMcpAgentError(new McpWorkspaceError("invalid_token"))?.code).toBe(
      "invalid_token",
    );
    expect(toMcpAgentError(new McpWorkspaceError("in_use"))).toBeNull();
  });

  it("leaves foreign failures internal", () => {
    expect(toMcpAgentError(new Error("boom"))).toBeNull();
    expect(toMcpAgentError("text")).toBeNull();
  });
});
