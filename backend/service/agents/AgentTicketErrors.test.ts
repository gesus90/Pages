import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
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

import { translateAgentTicketError } from "./AgentTicketErrors";

import type { WorkItemErrorCode } from "@/backend/error/WorkItemErrors";

function translated(error: unknown): AgentOperationError {
  const result = translateAgentTicketError(error);
  expect(result).toBeInstanceOf(AgentOperationError);

  return result as AgentOperationError;
}

describe("translateAgentTicketError", () => {
  it.each([
    new WorkItemNotFoundError(),
    new ProjectNotFoundError(),
    new ProjectAccessDeniedError(),
  ])("reports a missing or hidden record as NOT_FOUND", (error) => {
    expect(translated(error).code).toBe("NOT_FOUND");
  });

  it("maps access denial and conflict", () => {
    expect(translated(new WorkItemAccessDeniedError()).code).toBe("FORBIDDEN");
    expect(translated(new WorkItemConflictError("description")).code).toBe(
      "CONFLICT",
    );
  });

  it("distinguishes missing from invalid hierarchy references", () => {
    expect(translated(new WorkItemHierarchyError("epicMissing")).code).toBe(
      "NOT_FOUND",
    );
    expect(translated(new WorkItemHierarchyError("parentArchived")).code).toBe(
      "INVALID_REQUEST",
    );
  });

  it.each([
    ["attachmentUploadRequired", "ticket_attachment_upload_required"],
    ["attachmentUploadUnavailable", "ticket_attachment_upload_unavailable"],
    ["attachmentUnavailable", "ticket_attachment_unavailable"],
  ] as const)("gives %s a reason", (code, reason) => {
    const error = translated(new WorkItemValidationError(code));

    expect(error.code).toBe("INVALID_REQUEST");
    expect(error.details).toEqual({ reason });
  });

  it.each([
    ["statusNotFound", "NOT_FOUND"],
    ["ticketArchived", "CONFLICT"],
    ["attachmentFileEmpty", "INVALID_REQUEST"],
  ] as const satisfies readonly [WorkItemErrorCode, string][])(
    "maps validation code %s to %s",
    (code, expected) => {
      expect(translated(new WorkItemValidationError(code)).code).toBe(expected);
    },
  );

  it("returns unknown errors unchanged", () => {
    const error = new Error("other");

    expect(translateAgentTicketError(error)).toBe(error);
  });
});
