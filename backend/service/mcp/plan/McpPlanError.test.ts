import { describe, expect, it } from "vitest";

import { DatabaseUnavailableError } from "@/backend/database/executor/DatabaseExecutorErrors";
import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";

import { McpPlanError, toMcpPlanError } from "./McpPlanError";

/** A controlled double for a collaborator the test does not exercise. */
function double(value: unknown): never {
  return value as never;
}

describe("McpPlanError", () => {
  it("carries code, status, detail and retry", () => {
    const error = new McpPlanError("unavailable", {
      detail: "why",
      retryAfterSeconds: 3,
    });
    expect([error.status, error.detail, error.retryAfterSeconds]).toEqual([
      503,
      "why",
      3,
    ]);
    const plain = new McpPlanError("too_large");
    expect([plain.status, plain.detail, plain.retryAfterSeconds]).toEqual([
      413,
      null,
      null,
    ]);
  });
});

describe("toMcpPlanError", () => {
  it("keeps an interface error", () => {
    const error = new McpPlanError("forbidden");
    expect(toMcpPlanError(error)).toBe(error);
  });

  it("maps operation errors with their reason", () => {
    const mapped = toMcpPlanError(
      new AgentOperationError("CONFLICT", { reason: "stale" }),
    );
    expect(mapped).toMatchObject({ code: "conflict", detail: "stale" });
  });

  it("ignores a reason that is no text and a missing detail", () => {
    expect(
      toMcpPlanError(
        new AgentOperationError("NOT_FOUND", double({ reason: 1 })),
      ),
    ).toMatchObject({ code: "not_found", detail: null });
    expect(toMcpPlanError(new AgentOperationError("FORBIDDEN"))).toMatchObject({
      code: "forbidden",
      detail: null,
    });
    expect(
      toMcpPlanError(new AgentOperationError("INVALID_REQUEST", double({}))),
    ).toMatchObject({ detail: null });
  });

  it("maps a refused token, a database outage and nothing else", () => {
    expect(toMcpPlanError(new McpAuthorizationError("x", 401))).toMatchObject({
      code: "invalid_token",
    });
    expect(toMcpPlanError(new McpAuthorizationError("x", 400))).toBeNull();
    expect(toMcpPlanError(new DatabaseUnavailableError())).toMatchObject({
      code: "unavailable",
      retryAfterSeconds: 10,
    });
    expect(toMcpPlanError(new Error("boom"))).toBeNull();
  });
});
