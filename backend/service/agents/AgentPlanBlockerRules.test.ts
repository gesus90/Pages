import { describe, expect, it } from "vitest";

import { readPlanSessionRecord } from "@/backend/agents/AgentPlanSessionInput";
import {
  canReturnPlanFailureToAgent,
  classifyPlanStepFailure,
  failedPlanAttempts,
  planBlockerClassOf,
  planFailureStop,
  planNodeStop,
} from "./AgentPlanBlockerRules";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanLoopRun } from "@/definition/AgentPlanLoopRun";
import type {
  AgentPlanRetry,
  AgentPlanRetryAttempt,
} from "@/definition/AgentPlanRetry";
import type {
  AgentPlanAcceptance,
  AgentPlanSessionRecord,
} from "@/definition/AgentPlanSession";

function acceptance(issues: readonly string[]): AgentPlanAcceptance {
  return {
    verdict: "open",
    todos: [],
    criteria: [],
    decisions: [],
    issues,
    summary: "",
  };
}

function attempt(
  code: string,
  failureClass?: AgentPlanRetryAttempt["failureClass"],
): AgentPlanRetryAttempt {
  return {
    attemptId: null,
    sessionId: null,
    endedAt: "2026-01-01T00:00:00Z",
    code,
    ...(failureClass ? { failureClass } : {}),
  };
}

function retry(
  attempts: readonly AgentPlanRetryAttempt[],
  failureClass?: AgentPlanRetry["failureClass"],
): AgentPlanRetry {
  return {
    state: "blocked",
    reason: "failed",
    nextAttemptAt: null,
    resetAt: null,
    attempts,
    ...(failureClass ? { failureClass } : {}),
  };
}

function session(
  overrides: Partial<AgentPlanSessionRecord> = {},
): AgentPlanSessionRecord {
  const base = readPlanSessionRecord({
    runner: "codex_cli",
    mode: "one_shot",
    instanceId: "instance",
    closeout: "confirmed",
    resultCode: 0,
    requested: {
      runner: "codex_cli",
      connectionId: "connection",
      connectionName: "Codex",
      model: "model",
      unattended: "yolo",
      mcp: true,
    },
    events: [],
  });
  if (!base) throw new Error("Expected a session");
  return { ...base, ...overrides };
}

describe("planBlockerClassOf", () => {
  it.each([
    ["forbidden", "harm"],
    ["plan_script_encoding", "form"],
    ["plan_interrupted", "infrastructure"],
    ["plan_invalid", "open"],
    ["credentialsInText", "harm"],
    ["unknown_code", "open"],
    [42, "open"],
    [undefined, "open"],
  ])("assigns %s to %s", (code, expected) => {
    expect(planBlockerClassOf(code)).toBe(expected);
  });
});

describe("classifyPlanStepFailure", () => {
  it("classifies a code outside the acceptance gate by itself", () => {
    expect(classifyPlanStepFailure({ error: "forbidden" })).toBe("harm");
    expect(classifyPlanStepFailure({ error: null })).toBe("open");
    expect(classifyPlanStepFailure({ error: undefined })).toBe("open");
  });

  it.each([
    "plan_acceptance_failed",
    "plan_group_acceptance_failed",
    "opencode_acceptance_failed",
  ])("reads the report for %s", (error) => {
    expect(
      classifyPlanStepFailure({
        error,
        acceptance: acceptance(["business_blocked"]),
      }),
    ).toBe("harm");
    expect(
      classifyPlanStepFailure({
        error,
        acceptance: acceptance(["report_missing"]),
      }),
    ).toBe("form");
    expect(
      classifyPlanStepFailure({
        error,
        acceptance: acceptance(["todo_missing:T1", "evidence_missing:K1"]),
      }),
    ).toBe("form");
    expect(
      classifyPlanStepFailure({
        error,
        acceptance: acceptance(["todo_missing:T1", "criterion_unmet:K1"]),
      }),
    ).toBe("open");
    expect(classifyPlanStepFailure({ error, acceptance: acceptance([]) })).toBe(
      "open",
    );
  });

  it("falls back to the final answer without an acceptance", () => {
    const error = "plan_acceptance_failed";
    expect(
      classifyPlanStepFailure({ error, output: '{"status":"blocked"}' }),
    ).toBe("harm");
    expect(
      classifyPlanStepFailure({ error, output: '{"status":"open"}' }),
    ).toBe("open");
    expect(classifyPlanStepFailure({ error })).toBe("open");
    expect(classifyPlanStepFailure({ error, acceptance: null })).toBe("open");
  });
});

describe("canReturnPlanFailureToAgent", () => {
  it("returns form failures and open failures with a report", () => {
    expect(canReturnPlanFailureToAgent("form", { error: "x" })).toBe(true);
    expect(canReturnPlanFailureToAgent("harm", { error: "x" })).toBe(false);
    expect(canReturnPlanFailureToAgent("infrastructure", { error: "x" })).toBe(
      false,
    );
    expect(
      canReturnPlanFailureToAgent("open", { error: "plan_acceptance_failed" }),
    ).toBe(true);
    expect(
      canReturnPlanFailureToAgent("open", {
        error: "plan_invalid",
        acceptance: acceptance([]),
      }),
    ).toBe(true);
    expect(canReturnPlanFailureToAgent("open", { error: "plan_invalid" })).toBe(
      false,
    );
    expect(canReturnPlanFailureToAgent("open", { error: null })).toBe(false);
  });
});

describe("failedPlanAttempts", () => {
  it("counts by the stored class or by the code of an older record", () => {
    const attempts = [
      attempt("forbidden"),
      attempt("plan_invalid", "harm"),
      attempt("plan_invalid"),
    ];
    expect(failedPlanAttempts(attempts, "harm")).toBe(2);
    expect(failedPlanAttempts(attempts, "open")).toBe(1);
    expect(failedPlanAttempts([], "open")).toBe(0);
  });
});

describe("planFailureStop", () => {
  it("counts the attempts of the stored class", () => {
    const result = {
      error: "plan_interrupted",
      session: session({
        retry: retry(
          [attempt("a", "form"), attempt("b", "form"), attempt("c", "harm")],
          "form",
        ),
      }),
    };
    expect(planFailureStop(result)).toEqual({
      failureClass: "form",
      attempts: 2,
      maximumAttempts: 3,
      totalAttempts: 3,
    });
  });

  it("classifies a step without retry record and counts one attempt", () => {
    expect(planFailureStop({ error: "forbidden" })).toEqual({
      failureClass: "harm",
      attempts: 1,
      maximumAttempts: 1,
      totalAttempts: 1,
    });
    expect(
      planFailureStop({
        error: "plan_acceptance_failed",
        output: '{"status":"blocked"}',
        session: session({ acceptance: acceptance([]) }),
      }).failureClass,
    ).toBe("open");
  });

  it("classifies by the code when the retry record names no class", () => {
    expect(
      planFailureStop({
        error: "plan_interrupted",
        session: session({ retry: retry([]) }),
      }),
    ).toMatchObject({ failureClass: "infrastructure", attempts: 1 });
  });
});

describe("planNodeStop", () => {
  function loopWith(
    members: AgentPlanLoopRun["iterations"][number]["nodes"],
  ): AgentPlanLoopRun {
    return {
      id: "loop",
      name: "Loop",
      status: "failed",
      count: null,
      sessionPolicy: "fresh",
      condition: null,
      sessions: [],
      completion: null,
      cleanup: "not_needed",
      startedAt: null,
      endedAt: null,
      error: null,
      iterations: [
        {
          id: "it",
          number: 1,
          status: "failed",
          startedAt: "2026-01-01T00:00:00Z",
          endedAt: null,
          condition: { state: "not_evaluated", reason: "disabled" },
          error: null,
          nodes: members,
        },
      ],
    };
  }

  function runOf(loops?: readonly AgentPlanLoopRun[]): AgentPlanRun {
    return {
      id: "run",
      planId: "plan",
      planName: "Plan",
      planRevision: 1,
      userId: "user",
      startedAt: "2026-01-01T00:00:00Z",
      status: "failed",
      stopRequested: false,
      steps: [],
      ...(loops ? { loops } : {}),
    };
  }

  const member = {
    id: "m",
    name: "m",
    status: "failed" as const,
    isBlocked: false,
    cancellation: "none" as const,
    output: null,
    error: "forbidden",
    session: session({
      retry: retry([attempt("forbidden", "harm")], "harm"),
    }),
  };

  it("takes the stop of the member that ended the loop", () => {
    const result = planNodeStop(
      runOf([loopWith([member])]),
      { id: "loop" },
      { error: "forbidden" },
    );
    expect(result.totalAttempts).toBe(1);
    expect(result.failureClass).toBe("harm");
  });

  it("falls back to the result of the node itself", () => {
    const own = { error: "plan_interrupted" };
    expect(planNodeStop(runOf(), { id: "loop" }, own).failureClass).toBe(
      "infrastructure",
    );
    expect(
      planNodeStop(runOf([loopWith([])]), { id: "loop" }, own).failureClass,
    ).toBe("infrastructure");
    expect(
      planNodeStop(runOf([loopWith([member])]), { id: "other" }, own)
        .failureClass,
    ).toBe("infrastructure");
    expect(
      planNodeStop(
        runOf([loopWith([{ ...member, status: "succeeded" }])]),
        { id: "loop" },
        { error: "forbidden" },
      ).failureClass,
    ).toBe("harm");
  });
});
