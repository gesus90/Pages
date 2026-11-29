import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { UPLOAD_CONFLICT_MESSAGE } from "@/backend/service/mcp/storage/McpStorageRequest";

import {
  PlanOperationFailure,
  planOperationFailure,
} from "./PlanBridgeFailure";

import type { AgentOperationDetails } from "@/definition/PagesAgentOperations";

function failure(
  code: AgentOperationError["code"],
  details?: unknown,
): PlanOperationFailure | undefined {
  return planOperationFailure(
    new AgentOperationError(code, details as AgentOperationDetails),
  );
}

describe("PlanOperationFailure", () => {
  it("words the message by code", () => {
    expect(new PlanOperationFailure("NOT_FOUND").message).toBe(
      "Not found or no access.",
    );
    expect(new PlanOperationFailure("CONFLICT").message).toBe(
      "The agent API request was rejected.",
    );
  });
});

describe("planOperationFailure ambiguity", () => {
  it("keeps visible candidates", () => {
    const details = {
      candidates: [{ id: "1", name: "A", secret: "x" }],
      truncated: false,
    };
    expect(failure("AMBIGUOUS", details)?.details).toEqual({
      candidates: [{ id: "1", name: "A" }],
      truncated: false,
    });
  });

  it("drops malformed candidates", () => {
    const bad = [
      undefined,
      "text",
      { candidates: "x", truncated: false },
      { candidates: [], truncated: "no" },
      {
        candidates: new Array(101).fill({ id: "1", name: "A" }),
        truncated: true,
      },
      { candidates: ["x"], truncated: false },
      { candidates: [{ id: 1, name: "A" }], truncated: false },
      { candidates: [{ id: "1", name: 2 }], truncated: false },
    ];
    for (const details of bad)
      expect(failure("AMBIGUOUS", details)).toBeUndefined();
  });
});

describe("planOperationFailure limits", () => {
  it("reads a valid limit", () => {
    expect(
      failure("PAYLOAD_TOO_LARGE", { constraint: "requestBytes", limit: 5 })
        ?.details,
    ).toEqual({ constraint: "requestBytes", limit: 5 });
  });

  it("drops an invalid limit", () => {
    const bad = [
      undefined,
      [],
      { constraint: "nope", limit: 5 },
      { constraint: "requestBytes", limit: "5" },
      { constraint: "requestBytes", limit: 1.5 },
      { constraint: "requestBytes", limit: 0 },
    ];
    for (const details of bad)
      expect(failure("PAYLOAD_TOO_LARGE", details)?.details).toBeUndefined();
  });

  it("keeps no details for other codes", () => {
    expect(
      failure("NOT_FOUND", { reason: "read_only" })?.details,
    ).toBeUndefined();
    expect(failure("CONFIRMATION_REQUIRED")?.details).toBeUndefined();
  });
});

describe("planOperationFailure conflicts", () => {
  it("reads a revision before a reason", () => {
    expect(failure("CONFLICT", { currentRevision: 3 })?.details).toEqual({
      currentRevision: 3,
    });
    expect(
      failure("CONFLICT", { reason: "revision_conflict" })?.details,
    ).toEqual({ reason: "revision_conflict" });
  });

  it("rejects invalid revisions", () => {
    for (const details of [
      "x",
      null,
      {},
      { currentRevision: "1" },
      { currentRevision: 1.5 },
      { currentRevision: 0 },
    ])
      expect(failure("CONFLICT", details)?.details).toBeUndefined();
  });
});

describe("planOperationFailure reasons", () => {
  it("reads whitelisted reasons only", () => {
    expect(failure("FORBIDDEN", { reason: "read_only" })?.details).toEqual({
      reason: "read_only",
    });
    for (const details of [
      undefined,
      "x",
      {},
      { reason: "mystery" },
      { reason: 1 },
    ])
      expect(failure("FORBIDDEN", details)?.details).toBeUndefined();
  });

  it("reads the upload conflict validation", () => {
    const details = {
      reason: "validation",
      problems: [UPLOAD_CONFLICT_MESSAGE],
    };
    expect(failure("INVALID_REQUEST", details)?.details).toEqual(details);
    for (const wrong of [
      { reason: "validation" },
      { reason: "validation", problems: "x" },
      { reason: "validation", problems: [] },
      { reason: "validation", problems: ["other"] },
    ])
      expect(failure("INVALID_REQUEST", wrong)?.details).toEqual({
        reason: "validation",
      });
  });

  it("reads cleanup failures", () => {
    const cleanupFailure = {
      stepId: "s",
      kind: "loop",
      reason: "engine_active",
      extra: 1,
    };
    expect(
      failure("CONFLICT", {
        reason: "plan_recovery_cleanup_unconfirmed",
        cleanupFailure,
      })?.details,
    ).toEqual({
      reason: "plan_recovery_cleanup_unconfirmed",
      cleanupFailure: { stepId: "s", kind: "loop", reason: "engine_active" },
    });
    expect(
      failure("CONFLICT", {
        reason: "plan_recovery_cleanup_unconfirmed",
        cleanupFailure: {},
      })?.details,
    ).toEqual({ reason: "plan_recovery_cleanup_unconfirmed" });
    expect(
      failure("CONFLICT", { reason: "plan_recovery_cleanup_unconfirmed" })
        ?.details,
    ).toEqual({ reason: "plan_recovery_cleanup_unconfirmed" });
  });

  it("reads step report problems", () => {
    expect(
      failure("INVALID_REQUEST", {
        reason: "step_report_invalid",
        problems: ["fix it"],
      })?.details,
    ).toEqual({ reason: "step_report_invalid", problems: ["fix it"] });
    for (const problems of [
      undefined,
      "x",
      [1],
      ["x".repeat(501)],
      new Array(51).fill("a"),
    ])
      expect(
        failure("INVALID_REQUEST", { reason: "step_report_invalid", problems })
          ?.details,
      ).toEqual({ reason: "step_report_invalid" });
    expect(
      failure("INVALID_REQUEST", { reason: "step_report_closed" })?.details,
    ).toEqual({ reason: "step_report_closed" });
  });
});

describe("planOperationFailure graph issues", () => {
  const reason = "graph_invalid";
  const issue = { nodeId: "n", port: null, problem: "cycle" };

  it("reads issues with an asset and the filter flag", () => {
    const asset = {
      id: "a",
      name: "n",
      cause: "parameter_asset_unavailable",
    };
    expect(
      failure("INVALID_REQUEST", {
        reason,
        issues: [issue, { ...issue, asset }],
        issueDetailsFiltered: true,
      })?.details,
    ).toEqual({
      reason,
      issues: [issue, { ...issue, asset }],
      issueDetailsFiltered: true,
    });
    expect(
      failure("INVALID_REQUEST", {
        reason,
        issues: [issue],
        issueDetailsFiltered: "yes",
      })?.details,
    ).toEqual({ reason, issues: [issue] });
  });

  it("drops an unusable asset but keeps the issue", () => {
    const base = { id: "a", name: "n", cause: "parameter_asset_unavailable" };
    for (const asset of [
      "x",
      { ...base, id: 1 },
      { ...base, id: "x".repeat(101) },
      { ...base, name: 1 },
      { ...base, name: "x".repeat(301) },
      { ...base, cause: 1 },
      { ...base, cause: "other" },
    ])
      expect(
        failure("INVALID_REQUEST", {
          reason,
          issues: [{ ...issue, asset }],
        })?.details,
      ).toEqual({ reason, issues: [issue] });
  });

  it("falls back to the bare reason for malformed issues", () => {
    for (const issues of [
      "x",
      new Array(51).fill(issue),
      ["x"],
      [{ ...issue, nodeId: 1 }],
      [{ ...issue, port: 1 }],
      [{ ...issue, problem: "unknown" }],
      [{ ...issue, problem: 1 }],
    ])
      expect(failure("INVALID_REQUEST", { reason, issues })?.details).toEqual({
        reason,
      });
    expect(failure("INVALID_REQUEST", { reason })?.details).toEqual({ reason });
  });

  it("accepts text node ids and ports", () => {
    const text = { nodeId: "n", port: "p", problem: "cycle" };
    expect(
      failure("INVALID_REQUEST", { reason, issues: [text] })?.details,
    ).toEqual({ reason, issues: [text] });
  });
});
