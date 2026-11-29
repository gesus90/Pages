import { describe, expect, it } from "vitest";

import {
  recoveredAgentContext,
  withRecoveredAgentContext,
} from "./AgentPlanRecoveryContext";
import {
  loopIteration,
  loopRun,
  planScript,
  planStep,
  runOf,
  savedPlan,
  sessionRecord,
  stepResult,
} from "./AgentPlanRecoveryTestFixture";

import type { RunnerExecution } from "@/definition/RunnerExecution";
import type { RemotePlanStep } from "../AgentPlanRemoteExecution";
import type {
  AgentPlanRecoveryDirective,
  AgentPlanSnapshot,
} from "../AgentPlanSnapshot";

function contextOf(
  run: ReturnType<typeof runOf>,
  ids: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(recoveredAgentContext(run, ids)).map(([id, text]) => [
      id,
      JSON.parse(text),
    ]),
  );
}

describe("recoveredAgentContext", () => {
  it("describes the earlier attempt of the requested steps only", () => {
    const failed = stepResult({
      id: "a",
      status: "failed",
      output: "partial",
      error: "plan_interrupted",
      session: sessionRecord({ sessionId: "native" }),
    });
    const other = stepResult({ id: "b", output: "other" });

    const context = contextOf(runOf({ id: "run-1", steps: [failed, other] }), [
      "a",
    ]);

    expect(Object.keys(context)).toEqual(["a"]);
    expect(context["a"]).toMatchObject({
      sourceRunId: "run-1",
      stepId: "a",
      previousOutput: "partial",
      isOutputExcerpt: false,
      error: "plan_interrupted",
      previousSessionId: "native",
      historyRetained: true,
    });
  });

  it("excerpts a very long output", () => {
    const long = stepResult({ id: "a", output: "x".repeat(16_001) });

    const context = contextOf(runOf({ steps: [long] }), ["a"]);

    expect(context["a"]).toMatchObject({ isOutputExcerpt: true });
    expect(context["a"]).toHaveProperty("previousOutput", "x".repeat(16_000));
  });

  it("reports missing output and session as null", () => {
    const context = contextOf(runOf({ steps: [stepResult({ id: "a" })] }), [
      "a",
    ]);

    expect(context["a"]).toMatchObject({
      previousOutput: null,
      isOutputExcerpt: false,
      previousSessionId: null,
    });
  });

  it("reads the members of loop iterations too", () => {
    const member = stepResult({ id: "member", output: "loop output" });
    const loop = loopRun({ iterations: [loopIteration({ nodes: [member] })] });

    const context = contextOf(runOf({ loops: [loop] }), ["member"]);

    expect(context["member"]).toMatchObject({ previousOutput: "loop output" });
  });
});

function remoteStep(kind: "api" | "script", stepId: string): RemotePlanStep {
  const command: RunnerExecution = {
    version: 1,
    revision: 1,
    workspace: "/workspace",
    timeoutSeconds: 60,
    outputBytes: 1024,
    input: "",
    program:
      kind === "script"
        ? {
            kind: "script",
            interpreter: {
              id: "profile",
              name: "Shell",
              path: "/bin/sh",
              digest: "a".repeat(64),
              version: "1",
            },
            source: "true",
          }
        : {
            kind: "api",
            provider: "openrouter",
            connectionId: "00000000-0000-4000-8000-000000000004",
            model: "model",
            path: "/chat",
          },
  };
  return {
    step:
      kind === "script" ? planScript({ id: stepId }) : planStep({ id: stepId }),
    target: {
      kind: "remote",
      connectionId: "00000000-0000-4000-8000-000000000002",
      connectionName: "Remote",
      connectionRevision: 1,
      workspaceId: "workspace",
      workspaceRevision: 1,
      workspaceName: "Workspace",
      path: "/workspace",
    },
    command,
    inputs: {},
  };
}

describe("withRecoveredAgentContext", () => {
  const recovery: AgentPlanRecoveryDirective = {
    sourceRunId: "source",
    mode: "new_session",
    retriedStepIds: ["agent"],
    loopIterations: {},
    resumeSessions: {},
  };

  it("attaches the recovery directive to the snapshot", () => {
    const snapshot: AgentPlanSnapshot = { plan: savedPlan(), steps: [] };

    const result = withRecoveredAgentContext(snapshot, recovery);

    expect(result.recovery).toBe(recovery);
    expect(result.remoteSteps).toBeUndefined();
  });

  it("adds the recovery note to a retried remote agent only", () => {
    const retried = remoteStep("api", "agent");
    const script = remoteStep("script", "agent");
    const untouched = remoteStep("api", "never-started");
    const snapshot: AgentPlanSnapshot = {
      plan: savedPlan(),
      steps: [],
      remoteSteps: [retried, script, untouched],
    };

    const result = withRecoveredAgentContext(snapshot, recovery);

    expect(result.remoteSteps?.[0]?.recoveryContext).toContain(
      "Pages recovery notice",
    );
    expect(result.remoteSteps?.[1]).toBe(script);
    expect(result.remoteSteps?.[2]).toBe(untouched);
  });
});
