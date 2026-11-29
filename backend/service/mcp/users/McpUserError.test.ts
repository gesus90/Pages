import { expect, it } from "vitest";

import { AdministrationError } from "@/backend/error/AdministrationError";
import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";
import {
  EmailTakenError,
  UsernameTakenError,
} from "@/backend/error/UserErrors";
import { OperationReusedError } from "@/backend/service/InterfaceOperationJournal";
import { McpWorkspaceError } from "@/backend/service/mcp/workspace/McpWorkspaceError";

import { McpUserError, toMcpUserError } from "./McpUserError";

it("carries the status of its code and a plain body", () => {
  const error = new McpUserError("conflict");
  expect(error.status).toBe(409);
  expect(error.toBody()).toEqual({ error: "conflict" });
});

it("adds the confirmation to the body", () => {
  const confirmation = {
    target: { type: "person", id: "u" },
    effects: ["x"],
    affectedUserIds: ["u"],
    words: ["DELETE"],
  };
  const error = new McpUserError("confirmation_required", confirmation);
  expect(error.status).toBe(428);
  expect(error.toBody()).toEqual({
    error: "confirmation_required",
    confirmation,
  });
});

it("returns an interface error unchanged", () => {
  const error = new McpUserError("forbidden");
  expect(toMcpUserError(error)).toBe(error);
});

it.each([
  ["agentInUse", "in_use"],
  ["forbidden", "forbidden"],
  ["inUse", "in_use"],
  ["invalidInput", "invalid_request"],
  ["lastAdministrator", "last_administrator"],
  ["lastMembership", "last_membership"],
  ["notFound", "not_found"],
] as const)("maps the administration code %s", (code, expected) => {
  expect(toMcpUserError(new AdministrationError(code))?.code).toBe(expected);
});

it("maps the other known failures", () => {
  expect(toMcpUserError(new UsernameTakenError("a"))?.code).toBe(
    "username_taken",
  );
  expect(toMcpUserError(new EmailTakenError("a"))?.code).toBe("email_taken");
  expect(toMcpUserError(new OperationReusedError())?.code).toBe("conflict");
  expect(
    toMcpUserError(new McpAuthorizationError("invalid_token", 401))?.code,
  ).toBe("invalid_token");
  expect(toMcpUserError(new McpWorkspaceError("not_found"))?.code).toBe(
    "not_found",
  );
  expect(toMcpUserError(new McpWorkspaceError("invalid_request"))?.code).toBe(
    "invalid_request",
  );
});

it("maps agent operation codes and leaves unmapped ones internal", () => {
  expect(toMcpUserError(new AgentOperationError("CONFLICT"))?.code).toBe(
    "conflict",
  );
  expect(toMcpUserError(new AgentOperationError("AMBIGUOUS"))).toBeNull();
  expect(toMcpUserError(new Error("boom"))).toBeNull();
});
