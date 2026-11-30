import { expect, it } from "vitest";

import {
  capturePlanExecution,
  continueRemotePlanExecution,
} from "./AgentPlanExecutionSnapshot";
import { readPlanSnapshot } from "./AgentPlanSnapshot";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanSnapshot } from "./AgentPlanSnapshot";

function workspace(id: string): object {
  return { id, path: `/work/${id}`, revision: 3 };
}

function agentStep(id: string, extra: object = {}): object {
  return {
    step: { id, type: "agent" },
    provider: "codex",
    model: "model",
    reasoningEffort: "high",
    connectionId: "connection",
    connectionName: "Connection",
    prepared: { directory: workspace("dir"), workspace: workspace("plan") },
    ...extra,
  };
}

function snapshotOf(extra: object): AgentPlanSnapshot {
  return readPlanSnapshot({
    plan: { id: "plan", nodes: [], edges: [] },
    steps: [],
    ...extra,
  });
}

const target = {
  kind: "remote",
  workspaceId: "remote-workspace",
  path: "/remote",
  workspaceRevision: 7,
  connectionName: "Remote host",
};

function result(
  id: string,
  status: AgentPlanStepResult["status"],
  extra: Partial<AgentPlanStepResult> = {},
): AgentPlanStepResult {
  return {
    id,
    name: id,
    status,
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
    ...extra,
  };
}

function runOf(steps: readonly AgentPlanStepResult[]): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    planName: "Plan",
    planRevision: 4,
    userId: "user",
    startedAt: "2026-01-01T00:00:00Z",
    status: "running",
    stopRequested: false,
    steps,
  };
}

function mixedSource(): AgentPlanSnapshot {
  return snapshotOf({
    steps: [
      agentStep("a"),
      agentStep("plain", {
        connectionId: undefined,
        connectionName: undefined,
        reasoningEffort: null,
        remoteTarget: target,
        prepared: { directory: null, workspace: workspace("plan") },
      }),
      agentStep("skipped-remote"),
    ],
    scripts: [
      {
        step: { id: "s", interpreterProfileId: "profile" },
        workspace: workspace("script-dir"),
      },
      { step: { id: "remote-script" }, workspace: workspace("x") },
    ],
    remoteSteps: [
      {
        step: { id: "skipped-remote", type: "agent" },
        target,
        command: {
          program: { kind: "cli", model: "m", reasoningEffort: "low" },
        },
      },
      {
        step: {
          id: "remote-script",
          type: "script",
          interpreterProfileId: "own",
        },
        target,
        command: { program: { kind: "script" } },
        localSource: { script: { step: { interpreterProfileId: "local" } } },
        parameters: { resources: ["r1"] },
      },
      {
        step: {
          id: "remote-agent",
          type: "agent",
          configuration: { provider: "codex" },
        },
        target,
        command: { program: { kind: "api", model: "gpt" } },
        localSource: {
          agent: { connectionId: "c", connectionName: "Local name" },
        },
      },
      {
        step: {
          id: "remote-script-fallback",
          type: "script",
          interpreterProfileId: "own",
        },
        target,
        command: { program: { kind: "script" } },
      },
    ],
  });
}

it("captures local agent, script and remote executions with fresh attempt ids", () => {
  const source = mixedSource();
  const run = runOf([result("a", "waiting")]);
  const captured = capturePlanExecution(run, source);
  const steps = captured.snapshot.execution?.steps ?? [];
  expect(steps.map((entry) => entry.stepId)).toEqual([
    "a",
    "plain",
    "s",
    "skipped-remote",
    "remote-script",
    "remote-agent",
    "remote-script-fallback",
  ]);
  expect(new Set(steps.map((entry) => entry.attemptId)).size).toBe(
    steps.length,
  );
  expect(steps[0]).toMatchObject({
    runId: "run",
    planRevision: 4,
    target: { kind: "local" },
    workspace: { id: "dir", path: "/work/dir", revision: 3 },
    modelAccess: { connectionId: "connection", model: "model" },
  });
  expect(steps[1]).toMatchObject({
    target,
    workspace: { id: "plan" },
    modelAccess: { connectionId: null, connectionName: "" },
  });
  expect(steps[2]).toMatchObject({
    interpreterProfileId: "profile",
    modelAccess: { provider: "script" },
  });
  expect(steps[3]).toMatchObject({
    modelAccess: {
      connectionName: "Remote host",
      provider: "openrouter",
      model: "m",
      reasoningEffort: "low",
    },
  });
  expect(steps[4]).toMatchObject({
    interpreterProfileId: "local",
    resources: ["r1"],
    modelAccess: { provider: "script", model: "", reasoningEffort: null },
  });
  expect(steps[5]).toMatchObject({
    modelAccess: {
      connectionName: "Local name",
      provider: "codex",
      model: "gpt",
      reasoningEffort: null,
    },
  });
  expect(steps[6]).toMatchObject({ interpreterProfileId: "own" });
  expect(captured.run.steps[0]?.execution?.stepId).toBe("a");
  expect(source.execution).toBeUndefined();
});

it("keeps the execution of a succeeded step and leaves unrelated results alone", () => {
  const previous = capturePlanExecution(
    runOf([]),
    snapshotOf({ steps: [agentStep("a")] }),
  ).snapshot.execution?.steps[0];
  const run = runOf([
    result("a", "succeeded", { execution: previous }),
    result("unrelated", "waiting"),
  ]);
  const captured = capturePlanExecution(
    run,
    snapshotOf({ steps: [agentStep("a")] }),
  );
  expect(captured.snapshot.execution?.steps[0]).toBe(previous);
  expect(captured.run.steps[1]).toBe(run.steps[1]);
});

it("returns a resume without remote steps unchanged", () => {
  const run = runOf([]);
  const snapshot = snapshotOf({ steps: [agentStep("a")] });
  const continued = continueRemotePlanExecution(run, snapshot, snapshot);
  expect(continued.run).toBe(run);
  expect(continued.snapshot).toBe(snapshot);
});

it("pins fresh attempts on resume and retains finished ones", () => {
  const remoteSteps = [
    {
      step: { id: "r", type: "agent" },
      target,
      command: { program: { kind: "cli", model: "m", reasoningEffort: null } },
    },
  ];
  const snapshot = snapshotOf({
    steps: [
      agentStep("done"),
      agentStep("live"),
      agentStep("again"),
      agentStep("orphan"),
    ],
    remoteSteps,
  });
  const first = capturePlanExecution(runOf([]), snapshot);
  const old = first.snapshot.execution?.steps ?? [];
  const run = runOf([
    result("done", "succeeded", { execution: old[0] }),
    result("live", "running", { execution: old[1] }),
    result("again", "failed", { execution: old[2] }),
    result("r", "waiting"),
  ]);
  const continued = continueRemotePlanExecution(run, snapshot, snapshot);
  const steps = continued.run.steps;
  expect(steps[0]).toBe(run.steps[0]);
  expect(steps[1]).toBe(run.steps[1]);
  expect(steps[2]?.execution?.attemptId).not.toBe(old[2]?.attemptId);
  expect(continued.snapshot.execution?.steps[0]).toBe(old[0]);
  expect(continued.snapshot.execution?.steps.map((e) => e.stepId)).toEqual([
    "done",
    "live",
    "again",
    "orphan",
    "r",
  ]);
});

it("pins a resume whose previous snapshot alone had remote steps", () => {
  const snapshot = snapshotOf({ steps: [agentStep("a")] });
  const previous = snapshotOf({
    remoteSteps: [
      {
        step: { id: "r", type: "agent" },
        target,
        command: { program: { kind: "api", model: "m" } },
      },
    ],
  });
  const run = runOf([result("a", "waiting")]);
  const continued = continueRemotePlanExecution(run, previous, snapshot);
  expect(continued.snapshot.execution?.steps.map((e) => e.stepId)).toEqual([
    "a",
  ]);
});
