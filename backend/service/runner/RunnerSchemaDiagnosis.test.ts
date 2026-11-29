import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { logEvent } from "@/backend/logging/Logger";

import {
  reportRunnerSchemaIssues,
  runnerSchemaIssues,
} from "./RunnerSchemaDiagnosis";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));

describe("runnerSchemaIssues", () => {
  it("reports a checkpoint failure for a non-schema error", () => {
    expect(runnerSchemaIssues(new Error("boom"))).toEqual([
      {
        fieldPath: "history",
        code: "checkpoint_failed",
        expectedType: "ordered_archive",
        contractVersion: 1,
      },
    ]);
  });

  it("allowlists field names, masks others and marks array indexes", () => {
    const schema = z.object({
      job: z.object({ secretName: z.string() }),
      tools: z.array(z.number()),
      text: z.string().max(1),
    });
    const parsed = schema.safeParse({
      job: { secretName: 5 },
      tools: [1, "x"],
      text: "too long",
    });
    if (parsed.success) throw new Error("expected a rejection");
    const issues = runnerSchemaIssues(parsed.error);
    expect(issues.map((issue) => issue.fieldPath)).toEqual([
      "job.field",
      "tools.[]",
      "text",
    ]);
    expect(issues.map((issue) => issue.expectedType)).toEqual([
      "string",
      "number",
      "string",
    ]);
  });

  it("falls back to a bounded schema type and caps the issue count", () => {
    const refined = z.string().refine(() => false);
    const parsed = refined.safeParse("x");
    if (parsed.success) throw new Error("expected a rejection");
    expect(runnerSchemaIssues(parsed.error)[0]?.expectedType).toBe(
      "bounded_schema",
    );

    const many = z.array(z.number()).safeParse(Array(12).fill("x"));
    if (many.success) throw new Error("expected a rejection");
    expect(runnerSchemaIssues(many.error)).toHaveLength(8);
  });
});

describe("reportRunnerSchemaIssues", () => {
  beforeEach(() => {
    vi.mocked(logEvent).mockClear();
  });

  it("logs every issue with the correlation", () => {
    const issue = {
      fieldPath: "history",
      code: "invalid_type",
      expectedType: "string",
      contractVersion: 1,
    };
    reportRunnerSchemaIssues([issue, issue], { jobId: "job", runId: "run" });
    expect(logEvent).toHaveBeenCalledTimes(2);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "runner.history.checkpoint_deferred",
        metadata: { jobId: "job", runId: "run", ...issue },
      }),
    );
  });
});
