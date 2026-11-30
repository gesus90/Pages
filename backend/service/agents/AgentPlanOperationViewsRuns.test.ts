import { beforeEach, describe, expect, it, vi } from "vitest";

import { runDetail, stepReport } from "./AgentPlanOperationViews";
import { classifyAgentRunError } from "./diagnosis/AgentRunErrorClassifier";
import {
  extractRunFailures,
  summarizeRunFailure,
} from "./diagnosis/RunFailures";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";

vi.mock("@/definition/AgentPlanScriptReport", () => ({
  scriptAssessmentVerdict: (report: unknown) => (report ? "script" : null),
}));
vi.mock("@/definition/AgentSessionJournal", () => ({
  sessionAttemptId: (session: { attempt?: string }) => session.attempt,
}));
vi.mock("./diagnosis/AgentRunErrorClassifier", () => ({
  classifyAgentRunError: vi.fn(),
}));
vi.mock("./diagnosis/RunFailures", () => ({
  extractRunFailures: vi.fn(),
  summarizeRunFailure: vi.fn(),
}));

type Parts = Record<string, unknown>;

function stepOf(parts: Parts = {}): AgentPlanStepResult {
  return {
    id: "s",
    name: "Step",
    status: "succeeded",
    isBlocked: false,
    output: null,
    error: null,
    ...parts,
  } as unknown as AgentPlanStepResult;
}

function runOf(parts: Parts = {}): AgentPlanRun {
  return {
    id: "r",
    planId: "p",
    planName: "Plan",
    planRevision: 2,
    userId: "u1",
    startedAt: "t0",
    status: "succeeded",
    stopRequested: false,
    steps: [],
    ...parts,
  } as unknown as AgentPlanRun;
}

beforeEach(() => {
  vi.mocked(classifyAgentRunError)
    .mockReset()
    .mockReturnValue({
      errorClass: "c",
      errorCode: "k",
      errorHint: "h",
    } as unknown as never);
  vi.mocked(extractRunFailures).mockReset().mockReturnValue([]);
  vi.mocked(summarizeRunFailure).mockReset().mockReturnValue(null);
});

describe("runDetail", () => {
  it("describes a plain finished run", () => {
    const detail = runDetail(
      runOf({
        endedAt: "end",
        steps: [stepOf()],
      }),
    );
    expect(detail).toMatchObject({
      endedAt: "end",
      appliedPlanRevision: 2,
      continuationVersion: 0,
      startedBy: { id: "u1", displayName: "u1" },
      loops: [],
    });
    expect(detail).not.toHaveProperty("failedStepId");
    expect(detail).not.toHaveProperty("automaticResume");
    expect(detail).not.toHaveProperty("continuedFromRunId");
    expect(detail.steps[0]).toMatchObject({
      stepId: "s",
      startedAt: null,
      hasReport: false,
    });
  });

  it("derives the end of a run without one from its steps, and none while active", () => {
    const steps = [
      stepOf({ script: { endedAt: "2" } }),
      stepOf({ session: { endedAt: "5" } }),
      stepOf({ remote: { endedAt: "3" } }),
      stepOf(),
    ];
    expect(runDetail(runOf({ steps })).endedAt).toBe("5");
    expect(runDetail(runOf({ steps: [stepOf()] })).endedAt).toBeNull();
    expect(runDetail(runOf({ status: "running", steps })).endedAt).toBeNull();
  });
});

describe("runDetail (resume)", () => {
  it("names failures, continuations and resume origins", () => {
    vi.mocked(summarizeRunFailure).mockReturnValue({
      failedStepId: "f",
      errorClass: "c",
      errorCode: "k",
      errorHint: "h",
    } as unknown as never);
    const detail = runDetail(
      runOf({
        continuation: { planRevision: 5, version: 3 },
        recovery: { automaticResume: { state: "pending" } },
        origin: { kind: "resume", runId: "old", reusedStepIds: ["s"] },
        steps: [stepOf(), stepOf({ id: "other" })],
      }),
      { id: "x", displayName: "X" },
    );
    expect(detail).toMatchObject({
      failedStepId: "f",
      appliedPlanRevision: 5,
      continuationVersion: 3,
      automaticResume: { state: "pending" },
      continuedFromRunId: "old",
      startedBy: { id: "x", displayName: "X" },
    });
    expect(detail.steps[0]).toHaveProperty("isInherited", true);
    expect(detail.steps[1]).not.toHaveProperty("isInherited");
    const restart = runDetail(
      runOf({ origin: { kind: "restart" }, recovery: {}, steps: [stepOf()] }),
    );
    expect(restart).not.toHaveProperty("continuedFromRunId");
    expect(restart.steps[0]).not.toHaveProperty("isInherited");
  });
});

function attempt(parts: Parts): Parts {
  return { attemptId: "a", endedAt: "e", code: undefined, ...parts };
}

describe("runDetail (steps)", () => {
  it("exposes skips, blocks, todos, calls, signals and loops", () => {
    const detail = runDetail(
      runOf({
        steps: [
          stepOf({
            skipped: true,
            isBlocked: true,
            blockedByStepId: "b",
            error: "boom",
            agentTodos: ["t"],
            jump: { to: "x" },
            signal: { name: "s" },
            failureStop: { reason: "r" },
            execution: { attemptId: "exec" },
            session: {
              attempt: "sess",
              startedAt: "s0",
              endedAt: "s1",
              acceptance: { verdict: "accepted" },
            },
          }),
        ],
        loops: [
          {
            id: "l",
            status: "running",
            completion: "c",
            cleanup: "k",
            iterations: [{ number: 1, status: "running", nodes: [stepOf()] }],
          },
        ],
      }),
    );
    expect(detail.steps[0]).toMatchObject({
      skipped: true,
      blockedByStepId: "b",
      agentTodos: ["t"],
      call: { to: "x" },
      signal: { name: "s" },
      failureStop: { reason: "r" },
      verdict: "accepted",
      attemptId: "sess",
      startedAt: "s0",
      endedAt: "s1",
      errorClass: "c",
    });
    expect(detail.steps[0]).not.toHaveProperty("retry");
    expect(detail.loops?.[0]).toMatchObject({
      loopId: "l",
      iterations: [{ iteration: 1, steps: [{ stepId: "s" }] }],
    });
  });
});

describe("runDetail (steps) (retries)", () => {
  it("exposes the retry budget of a step", () => {
    const retrying = (
      id: string,
      retry: Parts,
      parts: Parts = {},
    ): AgentPlanStepResult => stepOf({ id, session: { retry }, ...parts });
    const detail = runDetail(
      runOf({
        steps: [
          retrying(
            "retry",
            {
              state: "waiting",
              reason: "why",
              nextAttemptAt: "n",
              resetAt: "r",
              attempts: [],
            },
            { report: {}, script: { attemptId: "sc" } },
          ),
          retrying(
            "retry2",
            {
              failureClass: "form",
              state: "waiting",
              reason: "why",
              nextAttemptAt: null,
              resetAt: null,
              attempts: [
                attempt({ code: "x", failureClass: "form", issues: ["i"] }),
                attempt({ code: "plan_runner_failed" }),
              ],
            },
            { execution: { attemptId: "exec" } },
          ),
          retrying("retry3", {
            state: "waiting",
            attempts: [attempt({ failureClass: "infrastructure", code: "y" })],
          }),
        ],
      }),
    );
    const [second, third, fourth] = detail.steps;
    expect(second).toMatchObject({ verdict: "script", attemptId: "sc" });
    expect(second?.retry).toMatchObject({ lastError: null, attempts: [] });
    expect(third).toMatchObject({ attemptId: "exec" });
    expect(third?.retry?.attempts[0]).toMatchObject({
      issues: ["i"],
      failureClass: "form",
    });
    expect(third?.retry?.attempts[1]).not.toHaveProperty("issues");
    expect(third?.retry).toMatchObject({
      failureClass: "form",
      lastError: "plan_runner_failed",
    });
    expect(fourth?.retry).toMatchObject({
      failureClass: "infrastructure",
      lastError: "y",
    });
  });
});

describe("stepReport", () => {
  it("reports an agent step with its accepted contract", () => {
    const report = stepReport(
      runOf(),
      stepOf({
        output: "plain",
        error: "boom",
        blockedByStepId: "b",
        agentTodos: ["t"],
        session: {
          contract: {
            todos: [{ id: "T1", text: "todo" }],
            criteria: [{ id: "C1", text: "crit" }],
          },
          acceptance: {
            summary: "sum",
            issues: ["i"],
            todos: [
              { id: "T1", status: "done" },
              { id: "T2", status: "open" },
            ],
            criteria: [
              { id: "C1", met: true, evidence: "ev" },
              { id: "C2", met: false, evidence: "x" },
            ],
            decisions: ["d"],
            verdict: "accepted",
          },
        },
      }),
    );
    expect(report).toMatchObject({
      runId: "r",
      stepId: "s",
      output: "plain",
      isOutputFiltered: false,
      summary: "sum",
      issues: ["i"],
      blockedByStepId: "b",
      verdict: "accepted",
      todos: [
        { id: "T1", text: "todo", status: "done" },
        { id: "T2", text: "", status: "open" },
      ],
      criteria: [
        { id: "C1", text: "crit", met: true, evidence: "ev" },
        { id: "C2", text: "", met: false, evidence: "x" },
      ],
      decisions: ["d"],
      agentTodos: ["t"],
    });
  });

  it("keeps todos of an acceptance whose contract is gone", () => {
    const report = stepReport(
      runOf(),
      stepOf({
        session: {
          acceptance: {
            issues: [],
            todos: [{ id: "T1", status: "open" }],
            criteria: [{ id: "C1", met: false, evidence: "e" }],
          },
        },
      }),
    );
    expect(report.todos[0]?.text).toBe("");
    expect(report.criteria[0]?.text).toBe("");
  });

  it("filters credentials and reports scripts and empty steps", () => {
    const secret = stepReport(runOf(), stepOf({ output: "password=hunter2" }));
    expect(secret.isOutputFiltered).toBe(true);
    const script = stepReport(
      runOf(),
      stepOf({ report: { summary: "s", failedCount: 2, partialCount: 1 } }),
    );
    expect(script).toMatchObject({
      summary: "s",
      issues: ["checks_failed:2", "checks_partial:1"],
      todos: [],
      criteria: [],
      decisions: [],
      agentTodos: null,
      output: null,
    });
    const counts = stepReport(
      runOf(),
      stepOf({ report: { failedCount: 0, partialCount: 0 } }),
    );
    expect(counts).toMatchObject({ summary: null, issues: [] });
    expect(counts).not.toHaveProperty("blockedByStepId");
    const bare = stepReport(
      runOf(),
      stepOf({ session: { acceptance: { issues: [] } } }),
    );
    expect(bare.issues).toEqual([]);
    expect(stepReport(runOf(), stepOf()).issues).toEqual([]);
  });
});
