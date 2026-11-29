import { describe, expect, it } from "vitest";

import {
  WikiAccessDeniedError,
  WikiConflictError,
  WikiPageNotFoundError,
  WikiValidationError,
} from "@/backend/error/WikiErrors";
import { OperationReusedError } from "@/backend/service/InterfaceOperationJournal";

import { McpWikiError, toMcpWikiError } from "./McpWikiError";

/** Passes a fixture object where a typed collaborator is expected. */
function double(value: unknown): never {
  return value as never;
}

describe("McpWikiError", () => {
  it("derives the status from the code and has no revision by default", () => {
    const error = new McpWikiError("too_large");
    expect(error.status).toBe(413);
    expect(error.revision).toBeNull();
    expect(error.toBody()).toEqual({ error: "too_large" });
  });

  it("names the current revision of a conflict in the body", () => {
    const error = new McpWikiError("conflict", 7);
    expect(error.status).toBe(409);
    expect(error.toBody()).toEqual({ error: "conflict", revision: 7 });
  });
});

describe("toMcpWikiError", () => {
  it("returns an interface error unchanged", () => {
    const error = new McpWikiError("forbidden");
    expect(toMcpWikiError(error)).toBe(error);
  });

  it.each([
    [new WikiAccessDeniedError(), "forbidden"],
    [new WikiPageNotFoundError(), "not_found"],
    [new WikiValidationError("versionMissing"), "not_found"],
    [new WikiValidationError("fileTooLarge"), "too_large"],
    [new WikiValidationError("commentRequired"), "invalid_request"],
    [new OperationReusedError(), "invalid_request"],
  ] as const)("maps %s to %s", (error, code) => {
    expect(toMcpWikiError(error)?.code).toBe(code);
  });

  it("carries the stored revision of a conflict", () => {
    const current = double({ revision: 4 });
    const mapped = toMcpWikiError(new WikiConflictError(current));
    expect(mapped?.code).toBe("conflict");
    expect(mapped?.revision).toBe(4);
  });

  it("leaves other failures internal", () => {
    expect(toMcpWikiError(new Error("boom"))).toBeNull();
  });
});
