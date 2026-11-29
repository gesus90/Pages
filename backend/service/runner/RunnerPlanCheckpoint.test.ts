import { describe, expect, it } from "vitest";

import { runnerPlanCheckpoint } from "./RunnerPlanCheckpoint";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";

type Fields = Record<string, unknown>;

function stepWith(fields: Fields = {}): AgentPlanStepResult {
  return {
    id: "target",
    status: "running",
    output: "result text",
    execution: {
      attemptId: "attempt",
      workspace: { id: "workspace" },
      modelAccess: { connectionId: "model-c", provider: "p", model: "m" },
    },
    remote: { jobId: "job", sessionId: "s1", closeout: "confirmed" },
    ...fields,
  } as unknown as AgentPlanStepResult;
}

function runWith(target: AgentPlanStepResult): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    planRevision: 4,
    steps: [
      { id: "done", status: "succeeded" },
      target,
      { id: "other", status: "failed" },
    ],
  } as unknown as AgentPlanRun;
}

const snapshot = {
  plan: {
    edges: [
      { from: "done", to: "target" },
      { from: "gone", to: "target" },
      { from: "other", to: "elsewhere" },
    ],
  },
  steps: [
    {
      revision: 7,
      step: {
        id: "target",
        agentId: "agent",
        bindings: {
          a: { kind: "literal" },
          b: { kind: "source", nodeId: "node" },
          c: { kind: "result", stepId: "done" },
          d: { kind: "previous" },
        },
      },
    },
  ],
};

describe("runnerPlanCheckpoint", () => {
  it("rejects a step without execution identity", () => {
    const target = stepWith({ execution: undefined });
    expect(() =>
      runnerPlanCheckpoint(runWith(target), snapshot, target),
    ).toThrow("Runner execution identity missing");
    const noRemote = stepWith({ remote: undefined });
    expect(() =>
      runnerPlanCheckpoint(runWith(noRemote), snapshot, noRemote),
    ).toThrow("Runner execution identity missing");
  });

  it("builds the checkpoint from the pinned snapshot", () => {
    const target = stepWith({
      groupId: "group",
      report: "report",
      remote: {
        jobId: "job",
        sessionId: "s1",
        closeout: "confirmed",
        endedAt: "2026-01-01T00:00:00.000Z",
        terminal: { sessionId: "terminal" },
      },
      session: { dispatchedPromptDigest: "digest", acceptance: "accepted" },
    });
    const checkpoint = runnerPlanCheckpoint(runWith(target), snapshot, target);
    expect(checkpoint).toMatchObject({
      schemaVersion: 1,
      runId: "run",
      planId: "plan",
      planRevision: 4,
      stepId: "target",
      completedAt: "2026-01-01T00:00:00.000Z",
      completedStepIds: ["done"],
      pendingStepIds: ["target", "other"],
      dependencies: [
        { stepId: "done", status: "succeeded" },
        { stepId: "gone", status: "unknown" },
      ],
      inputs: [
        { name: "a", kind: "literal", reference: null },
        { name: "b", kind: "source", reference: "node" },
        { name: "c", kind: "result", reference: "done" },
        { name: "d", kind: "previous", reference: null },
      ],
      context: {
        groupId: "group",
        agentId: "agent",
        agentRevision: 7,
        connectionId: "model-c",
        provider: "p",
        model: "m",
        workspaceIds: ["workspace"],
      },
      dispatchedPromptDigest: "digest",
      result: {
        report: "report",
        output: "result text",
        isOutputReduced: false,
        technical: { resultCode: 0, closeout: "confirmed" },
        acceptance: "accepted",
      },
      session: {
        attemptId: "attempt",
        instanceId: "job",
        sessionId: "terminal",
        capabilities: null,
      },
    });
  });

  it("falls back for missing optional facts and finds remote steps", () => {
    const target = stepWith({
      execution: {
        attemptId: "attempt",
        workspace: { id: "workspace" },
        modelAccess: { connectionId: "c", provider: "p", model: "" },
      },
    });
    const checkpoint = runnerPlanCheckpoint(
      runWith(target),
      {
        remoteSteps: [{ step: { id: "target", agentId: "" } }],
      },
      target,
    );
    expect(checkpoint.completedAt).toEqual(expect.any(String));
    expect(checkpoint.dependencies).toEqual([]);
    expect(checkpoint.inputs).toEqual([]);
    expect(checkpoint.context).toMatchObject({
      groupId: null,
      agentId: null,
      agentRevision: null,
      model: null,
    });
    expect(checkpoint.dispatchedPromptDigest).toBeNull();
    expect(checkpoint.result).not.toHaveProperty("report");
    expect(checkpoint.result.acceptance).toBeNull();
    expect(checkpoint.session?.sessionId).toBe("s1");
  });
});

describe("runnerPlanCheckpoint malformed snapshots", () => {
  it("tolerates a snapshot that is not an object", () => {
    const target = stepWith();
    const checkpoint = runnerPlanCheckpoint(runWith(target), "nothing", target);
    expect(checkpoint.context.agentId).toBeNull();
  });

  it("ignores an agent id that is not text", () => {
    const target = stepWith();
    const checkpoint = runnerPlanCheckpoint(
      runWith(target),
      { steps: [{ step: { id: "target", agentId: 5 } }] },
      target,
    );
    expect(checkpoint.context.agentId).toBeNull();
  });

  it("rejects a dependency edge without a text origin", () => {
    const target = stepWith();
    expect(() =>
      runnerPlanCheckpoint(
        runWith(target),
        { plan: { edges: [{ from: 1, to: "target" }] } },
        target,
      ),
    ).toThrow("Invalid runner dependency");
  });

  it("rejects an input binding of an unknown kind", () => {
    const target = stepWith();
    expect(() =>
      runnerPlanCheckpoint(
        runWith(target),
        {
          steps: [
            { step: { id: "target", bindings: { x: { kind: "mystery" } } } },
          ],
        },
        target,
      ),
    ).toThrow("Invalid runner input");
  });
});
