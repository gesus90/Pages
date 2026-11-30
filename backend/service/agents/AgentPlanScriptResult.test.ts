import { beforeEach, describe, expect, it, vi } from "vitest";

import { sanitizeArtifactText } from "./AgentPlanOutput";
import {
  assessPlanScriptResult,
  skippedPlanScriptResult,
} from "./AgentPlanScriptResult";

import type * as OutputModule from "./AgentPlanOutput";
import type { AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanScript } from "@/definition/AgentPlanScript";

/** Stands in for a collaborator of any type in a test. */
function double(value: object): never {
  return value as never;
}

vi.mock("./AgentPlanOutput", async (importOriginal) => {
  const original = await importOriginal<typeof OutputModule>();
  return {
    ...original,
    sanitizeArtifactText: vi.fn(original.sanitizeArtifactText),
  };
});

function scriptOf(
  policy?: "gate" | "review",
  disabledOutput?: string,
): AgentPlanScript {
  return {
    outputs: [{ policy }],
    disabledOutput,
  } as unknown as AgentPlanScript;
}

function reportOf(status: string, checkStatus: string): string {
  return JSON.stringify({
    status,
    summary: "Summary",
    checks: [{ name: "check", status: checkStatus, detail: "Detail" }],
  });
}

function succeeded(
  output: string | null | undefined,
  extra: Partial<AgentPlanStepResult> = {},
): Partial<AgentPlanStepResult> {
  return { status: "succeeded", output, ...extra };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("assessPlanScriptResult", () => {
  it("passes a result that did not succeed", () => {
    const result: Partial<AgentPlanStepResult> = { status: "failed" };

    expect(assessPlanScriptResult(scriptOf("gate"), result)).toBe(result);
  });

  it("fails a result with sensitive output", () => {
    const result = succeeded("password=hunter2");

    expect(assessPlanScriptResult(scriptOf(), result)).toMatchObject({
      status: "failed",
      error: "plan_script_result_sensitive",
    });
  });

  it("keeps a result without output and without policy", () => {
    const result = succeeded(undefined);

    expect(assessPlanScriptResult(scriptOf(), result)).toBe(result);
    expect(assessPlanScriptResult(scriptOf(), succeeded(null))).toMatchObject({
      status: "succeeded",
    });
  });

  it("keeps a result when the script declares no output", () => {
    const script = { outputs: [] } as unknown as AgentPlanScript;
    const result = succeeded("text");

    expect(assessPlanScriptResult(script, result)).toBe(result);
  });

  it("fails a policy result without a confirmed closeout", () => {
    const result = succeeded(reportOf("passed", "passed"));

    expect(assessPlanScriptResult(scriptOf("gate"), result)).toMatchObject({
      status: "failed",
      error: "plan_script_cleanup",
    });
  });

  it("accepts a confirmed script closeout", () => {
    const result = succeeded(
      reportOf("passed", "passed"),
      double({
        script: { closeout: "confirmed" },
      }),
    );

    expect(assessPlanScriptResult(scriptOf("gate"), result)).toMatchObject({
      status: "succeeded",
      report: {
        status: "passed",
        checkCount: 1,
        failedCount: 0,
        partialCount: 0,
      },
    });
  });

  it("accepts a confirmed remote closeout", () => {
    const result = succeeded(
      reportOf("partial", "partial"),
      double({
        remote: { closeout: "confirmed" },
      }),
    );

    expect(assessPlanScriptResult(scriptOf("review"), result)).toMatchObject({
      status: "succeeded",
      report: { status: "partial", partialCount: 1 },
    });
  });

  it("fails a gate whose report did not pass", () => {
    const result = succeeded(
      reportOf("failed", "failed"),
      double({
        script: { closeout: "confirmed" },
      }),
    );

    expect(assessPlanScriptResult(scriptOf("gate"), result)).toMatchObject({
      status: "failed",
      error: "plan_script_review_failed",
      report: { failedCount: 1 },
    });
  });

  it("fails output that is no JSON or no valid report", () => {
    const options = { isSkipped: true };

    expect(
      assessPlanScriptResult(scriptOf("gate"), succeeded("no json"), options),
    ).toMatchObject({ error: "plan_script_result_invalid" });
    expect(
      assessPlanScriptResult(scriptOf("gate"), succeeded(null), options),
    ).toMatchObject({ error: "plan_script_result_invalid" });
    expect(
      assessPlanScriptResult(scriptOf("gate"), succeeded("{}"), options),
    ).toMatchObject({ error: "plan_script_result_invalid" });
  });

  it("truncates a summary that is longer than the limit", () => {
    vi.mocked(sanitizeArtifactText).mockImplementation((text) =>
      text === "Summary" ? "x".repeat(5_000) : text,
    );
    const result = assessPlanScriptResult(
      scriptOf("review"),
      succeeded(reportOf("passed", "passed")),
      { isSkipped: true },
    );

    expect(result.report?.summary).toHaveLength(4_000);
    expect(result.report?.summary.endsWith(" [truncated]")).toBe(true);
  });
});

describe("skippedPlanScriptResult", () => {
  it("returns the replacement of a disabled script", () => {
    expect(skippedPlanScriptResult(scriptOf(undefined, "text"))).toMatchObject({
      status: "succeeded",
      output: "text",
      skipped: true,
    });
  });

  it("assesses the skipped report of a disabled gate", () => {
    const result = skippedPlanScriptResult(scriptOf("gate"));

    expect(result.skipped).toBe(true);
    expect(result.status).toBe("succeeded");
    expect(result.report?.status).toBe("passed");
  });
});
