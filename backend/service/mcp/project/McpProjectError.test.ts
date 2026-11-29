import { expect, it } from "vitest";

import {
  ProjectAccessDeniedError,
  ProjectDepartmentError,
  ProjectManagementDeniedError,
  ProjectNotFoundError,
} from "@/backend/error/ProjectErrors";
import {
  WorkItemAccessDeniedError,
  WorkItemValidationError,
} from "@/backend/error/WorkItemErrors";

import { McpProjectError, toMcpProjectError } from "./McpProjectError";

it("derives the status from the code", () => {
  expect(new McpProjectError("forbidden").status).toBe(403);
  expect(new McpProjectError("invalid_request").status).toBe(400);
  expect(new McpProjectError("invalid_token").status).toBe(401);
  expect(new McpProjectError("not_found").status).toBe(404);
});

it("keeps an interface error as it is", () => {
  const error = new McpProjectError("not_found");

  expect(toMcpProjectError(error)).toBe(error);
});

it.each([
  [new ProjectManagementDeniedError(), "forbidden"],
  [new WorkItemAccessDeniedError(), "forbidden"],
  [new ProjectNotFoundError(), "not_found"],
  [new ProjectAccessDeniedError(), "not_found"],
  [new ProjectDepartmentError("departmentOutOfScope"), "forbidden"],
  [new ProjectDepartmentError("invalidDepartment"), "invalid_request"],
  [new WorkItemValidationError("linkSelf"), "invalid_request"],
] as const)("translates %s to %s", (error, code) => {
  expect(toMcpProjectError(error)?.code).toBe(code);
});

it("leaves other failures internal", () => {
  expect(toMcpProjectError(new Error("boom"))).toBeNull();
});
