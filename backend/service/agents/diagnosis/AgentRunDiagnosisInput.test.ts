import { describe, expect, it } from "vitest";

import {
  readFailureSummaryRequest,
  readRunListRequest,
  readRunLogRequest,
  readRunTimelineRequest,
} from "./AgentRunDiagnosisInput";

function reasonOf(action: () => unknown): unknown {
  try {
    action();
  } catch (error: unknown) {
    return (error as { details?: { reason?: string } }).details?.reason;
  }
  return undefined;
}

describe("readRunListRequest", () => {
  it("fills the defaults", () => {
    expect(readRunListRequest(undefined)).toEqual({
      projectId: null,
      planId: null,
      status: null,
      stepId: null,
      errorClass: null,
      startedById: null,
      from: null,
      to: null,
      cursor: null,
      limit: 20,
    });
  });

  it("keeps given values and normalizes times", () => {
    const request = readRunListRequest({
      projectId: " p ",
      planId: "q",
      stepId: "s",
      startedById: "u",
      cursor: "c",
      from: "2024-01-01T00:00:00+01:00",
      to: "2024-01-02T00:00:00Z",
      limit: 5,
    });

    expect(request).toMatchObject({
      projectId: "p",
      planId: "q",
      stepId: "s",
      startedById: "u",
      cursor: "c",
      from: "2023-12-31T23:00:00.000Z",
      to: "2024-01-02T00:00:00.000Z",
      limit: 5,
    });
  });

  it.each([
    [{ nope: 1 }, "unknown_parameter"],
    [{ limit: 0 }, "limit_out_of_range"],
    [{ limit: 101 }, "limit_out_of_range"],
    [{ limit: "5" }, "parameter_invalid"],
    [{ from: "yesterday" }, "time_invalid"],
    [{ projectId: "" }, "parameter_invalid"],
    [{ from: "2024-02-01", to: "2024-01-01" }, "time_range_reversed"],
  ])("rejects %j as %s", (input, reason) => {
    expect(reasonOf(() => readRunListRequest(input))).toBe(reason);
  });
});

describe("readFailureSummaryRequest", () => {
  it("fills the defaults", () => {
    expect(readFailureSummaryRequest({})).toEqual({
      projectId: null,
      planId: null,
      from: null,
      to: null,
      groupBy: "errorClass",
      limit: 20,
    });
  });

  it("keeps given values", () => {
    expect(
      readFailureSummaryRequest({
        projectId: "p",
        planId: "q",
        groupBy: "step",
        limit: 3,
      }),
    ).toMatchObject({ projectId: "p", planId: "q", groupBy: "step", limit: 3 });
  });

  it("rejects a reversed time range", () => {
    expect(
      reasonOf(() =>
        readFailureSummaryRequest({ from: "2024-02-01", to: "2024-01-01" }),
      ),
    ).toBe("time_range_reversed");
  });
});

describe("readRunLogRequest", () => {
  it("fills the defaults and ignores the plan", () => {
    expect(readRunLogRequest({ runId: "r", planId: "x" })).toEqual({
      runId: "r",
      stepId: null,
      attemptId: null,
      level: "info",
      from: null,
      to: null,
      cursor: null,
      limit: 200,
    });
  });

  it("keeps given values", () => {
    expect(
      readRunLogRequest({
        runId: "r",
        stepId: "s",
        attemptId: "a",
        level: "error",
        cursor: "c",
        limit: 7,
        from: "2024-01-01",
        to: "2024-01-02",
      }),
    ).toMatchObject({ stepId: "s", attemptId: "a", level: "error", limit: 7 });
  });

  it.each([null, [], "x"])("rejects the non-object %j", (input) => {
    expect(reasonOf(() => readRunLogRequest(input))).toBe("parameter_invalid");
  });

  it("rejects a reversed time range", () => {
    expect(
      reasonOf(() =>
        readRunLogRequest({ runId: "r", from: "2024-02-01", to: "2024-01-01" }),
      ),
    ).toBe("time_range_reversed");
  });
});

describe("readRunTimelineRequest", () => {
  it("returns the run identifier", () => {
    expect(readRunTimelineRequest({ runId: "r", planId: "p" })).toBe("r");
  });

  it("rejects an unknown parameter", () => {
    expect(reasonOf(() => readRunTimelineRequest({ runId: "r", x: 1 }))).toBe(
      "unknown_parameter",
    );
  });
});
