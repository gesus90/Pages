import { describe, expect, it } from "vitest";

import {
  antigravityAttempts,
  nodeAttemptIds,
  openCodeUsageView,
  openRouterRunSummary,
  runOpenCodeAttemptIds,
  selectedAttemptUsage,
} from "./AgentSessionRunUsage";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanLoopRun } from "@/definition/AgentPlanLoopRun";
import type { AgentPlanRetryAttempt } from "@/definition/AgentPlanRetry";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { AgentSessionTurnUsage } from "@/definition/AgentSessionJournal";
import type { StoredOpenCodeUsage } from "./OpenCodeUsage";

function recordOf(
  runner: AgentPlanSessionRecord["runner"],
  overrides: Partial<AgentPlanSessionRecord> = {},
): AgentPlanSessionRecord {
  return {
    runner,
    mode: "one_shot",
    instanceId: "instance-1",
    sessionId: null,
    processId: null,
    startedAt: null,
    turnEndedAt: null,
    endedAt: null,
    exit: null,
    closeout: "not_needed",
    leftoverProcesses: null,
    resultCode: null,
    requested: {
      runner,
      connectionId: "connection-1",
      connectionName: "Connection",
      model: "model",
      reasoningEffort: null,
      options: null,
      unattended: "none",
      mcp: false,
      directory: null,
    },
    effective: null,
    definition: null,
    contract: null,
    acceptance: null,
    events: [],
    ...overrides,
  };
}

function stepOf(
  id: string,
  session: AgentPlanSessionRecord | null,
): AgentPlanStepResult {
  return {
    id,
    name: id,
    status: "succeeded",
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
    session,
  };
}

function loopOf(nodes: readonly AgentPlanStepResult[]): AgentPlanLoopRun {
  return {
    id: "loop-1",
    name: "Loop",
    status: "succeeded",
    count: null,
    sessionPolicy: "fresh",
    condition: null,
    iterations: [
      {
        id: "iteration-1",
        number: 1,
        status: "succeeded",
        startedAt: "2026-01-01T00:00:00.000Z",
        endedAt: null,
        nodes: [...nodes],
        condition: { state: "not_evaluated", reason: "disabled" },
        error: null,
      },
    ],
    sessions: [],
    completion: null,
    cleanup: "not_needed",
    startedAt: null,
    endedAt: null,
    error: null,
  };
}

function runOf(
  steps: readonly AgentPlanStepResult[],
  loops?: readonly AgentPlanLoopRun[],
): AgentPlanRun {
  return {
    id: "run-1",
    planId: "plan-1",
    planName: "Plan",
    planRevision: 1,
    userId: "user-1",
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "running",
    stopRequested: false,
    steps: [...steps],
    ...(loops ? { loops } : {}),
  };
}

function turnOf(
  overrides: Partial<AgentSessionTurnUsage> = {},
): AgentSessionTurnUsage {
  return {
    attemptId: "attempt-1",
    turn: 1,
    provider: "codex_cli",
    model: null,
    reportedAt: "2026-01-01T00:00:00.000Z",
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    totalTokens: 15,
    inputIncludesCache: true,
    isPartial: false,
    ...overrides,
  };
}

function messageOf(
  attemptId: string,
  id: string,
  inputTokens: number,
): StoredOpenCodeUsage {
  return {
    id,
    sessionId: "native-1",
    model: null,
    inputTokens,
    outputTokens: 1,
    reasoningTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costUsd: null,
    attemptId,
    turn: 1,
    price: { amount: 1, state: "catalog", priceAsOf: null },
    reportedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("selectedAttemptUsage", () => {
  it("reads Codex usage under its own field", () => {
    const usage = selectedAttemptUsage("codex_cli", [turnOf()], "attempt-1");

    expect(usage).toHaveProperty("codexAttemptUsage");
    expect(usage?.codexAttemptUsage?.turns).toBe(1);
  });

  it("reads Claude Code usage under its own field", () => {
    const usage = selectedAttemptUsage(
      "claude_code",
      [turnOf({ provider: "claude_code" })],
      "attempt-1",
    );

    expect(usage?.claudeAttemptUsage?.turns).toBe(1);
    expect(usage).not.toHaveProperty("codexAttemptUsage");
  });

  it("has no usage for a provider that is read another way", () => {
    expect(
      selectedAttemptUsage("opencode", [turnOf()], "attempt-1"),
    ).toBeNull();
  });
});

describe("nodeAttemptIds", () => {
  it("adds the recorded retries that have an attempt", () => {
    const retry = (attemptId: string | null): AgentPlanRetryAttempt => ({
      attemptId,
      sessionId: null,
      endedAt: "2026-01-01T00:00:00.000Z",
      code: "failed",
    });

    const ids = nodeAttemptIds(
      "a1",
      recordOf("opencode", {
        retry: {
          state: "running",
          reason: "transient",
          nextAttemptAt: null,
          resetAt: null,
          attempts: [retry("a0"), retry(null)],
        },
      }),
    );

    expect([...ids]).toEqual(["a1", "a0"]);
  });

  it("is the attempt alone without a retry", () => {
    expect([...nodeAttemptIds("a1", recordOf("opencode"))]).toEqual(["a1"]);
  });
});

describe("runOpenCodeAttemptIds", () => {
  it("collects OpenCode and OpenRouter attempts of steps and loop iterations", () => {
    const run = runOf(
      [
        stepOf("s1", recordOf("opencode", { attemptId: "oc-1" })),
        stepOf("s2", recordOf("claude_code", { attemptId: "cc-1" })),
        stepOf("s3", recordOf("opencode")),
        stepOf("s4", null),
      ],
      [loopOf([stepOf("l1", recordOf("openrouter", { attemptId: "or-1" }))])],
    );

    expect([...runOpenCodeAttemptIds(run)]).toEqual(["oc-1", "or-1"]);
  });

  it("reads a run without loops", () => {
    expect(runOpenCodeAttemptIds(runOf([])).size).toBe(0);
  });
});

describe("openCodeUsageView", () => {
  it("separates the step, the run and the selected attempt", () => {
    const run = runOf([
      stepOf("s1", recordOf("opencode", { attemptId: "a1" })),
      stepOf("s2", recordOf("opencode", { attemptId: "a2" })),
    ]);
    const messages = [
      messageOf("a1", "m1", 10),
      messageOf("a2", "m2", 20),
      messageOf("outside", "m3", 40),
    ];

    const view = openCodeUsageView(run, messages, {
      attemptId: "a1",
      nodeAttempts: new Set(["a1"]),
      isRunning: false,
    });

    expect(view.openCode.step.inputTokens).toBe(10);
    expect(view.openCode.run.inputTokens).toBe(70);
    expect(view.openCodeAttemptUsage.inputTokens).toBe(10);
  });
});

describe("antigravityAttempts", () => {
  it("collects the attempts, the confirmed models and the node attempts", () => {
    const run = runOf([
      stepOf(
        "s1",
        recordOf("antigravity", {
          attemptId: "g1",
          effective: { model: "gemini" },
        }),
      ),
      stepOf("s2", recordOf("antigravity", { attemptId: "g2" })),
      stepOf("s3", recordOf("opencode", { attemptId: "o1" })),
    ]);

    const result = antigravityAttempts(run, "s1");

    expect([...result.stepAttempts]).toEqual(["g1"]);
    expect([...result.runAttempts]).toEqual(["g1", "g2"]);
    expect([...result.confirmedModels]).toEqual([["g1", "gemini"]]);
  });
});

describe("openRouterRunSummary", () => {
  const openRouterStep = (
    id: string,
    attemptId?: string,
  ): AgentPlanStepResult =>
    stepOf(
      id,
      recordOf("opencode", {
        ...(attemptId ? { attemptId } : {}),
        requested: {
          ...recordOf("opencode").requested,
          model: "openrouter/some-model",
        },
      }),
    );

  it("sums the reported turns and finds every attempt reported", () => {
    const run = runOf([openRouterStep("s1", "a1")]);

    const summary = openRouterRunSummary(run, [
      turnOf({ attemptId: "a1", model: "openrouter/some-model" }),
      turnOf({ attemptId: "x", model: "other" }),
      turnOf({ attemptId: "y", model: null }),
    ]);

    expect(summary.openRouterRunTotal).toMatchObject({ turns: 1 });
    expect(summary.isOpenRouterRunIncomplete).toBe(false);
  });

  it("is incomplete while an OpenRouter attempt reported nothing", () => {
    const run = runOf([openRouterStep("s1"), stepOf("s2", null)]);

    const summary = openRouterRunSummary(run, []);

    expect(summary.openRouterRunTotal).toBeNull();
    expect(summary.isOpenRouterRunIncomplete).toBe(true);
  });

  it("ignores steps of other runners and other models", () => {
    const run = runOf([
      stepOf("s1", recordOf("claude_code")),
      stepOf("s2", recordOf("opencode")),
    ]);

    expect(openRouterRunSummary(run, []).isOpenRouterRunIncomplete).toBe(false);
  });
});
