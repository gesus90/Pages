import { expect, it } from "vitest";

import {
  ProjectAccessDeniedError,
  ProjectNotFoundError,
} from "@/backend/error/ProjectErrors";
import {
  WorkItemAccessDeniedError,
  WorkItemConflictError,
  WorkItemHierarchyError,
  WorkItemNotFoundError,
  WorkItemValidationError,
} from "@/backend/error/WorkItemErrors";

import { McpTicketError, toMcpTicketError } from "./McpTicketError";

it("derives the HTTP status from the code", () => {
  const statuses = (
    [
      "conflict",
      "forbidden",
      "invalid_request",
      "invalid_token",
      "not_found",
      "too_large",
    ] as const
  ).map((code) => new McpTicketError(code).status);
  expect(statuses).toEqual([409, 403, 400, 401, 404, 413]);
  expect(new McpTicketError("conflict").name).toBe("McpTicketError");
});

it("keeps an interface error as it is", () => {
  const error = new McpTicketError("too_large");
  expect(toMcpTicketError(error)).toBe(error);
});

it.each([
  [new WorkItemAccessDeniedError(), "forbidden"],
  [new WorkItemNotFoundError(), "not_found"],
  [new ProjectNotFoundError(), "not_found"],
  [new ProjectAccessDeniedError(), "not_found"],
  [new WorkItemConflictError("title"), "conflict"],
  [new WorkItemValidationError("milestoneNotFound"), "not_found"],
  [new WorkItemValidationError("descriptionConflict"), "conflict"],
  [new WorkItemValidationError("attachmentTooLarge"), "too_large"],
  [new WorkItemValidationError("titleLength"), "invalid_request"],
  [new WorkItemHierarchyError("parentTaskMissing"), "not_found"],
] as const)("translates %s to %s", (error, code) => {
  expect(toMcpTicketError(error)?.code).toBe(code);
});

it("leaves unrelated failures internal", () => {
  expect(toMcpTicketError(new Error("boom"))).toBeNull();
  expect(toMcpTicketError("text")).toBeNull();
});
