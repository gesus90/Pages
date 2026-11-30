import { describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { planWorkContext, planWorkStep } from "./AgentPlanWorkContext";

vi.mock("@/backend/agents/AgentPlanInput", () => ({
  readPlanNode: (node: { type: string; parsedType?: string }) => ({
    ...node,
    type: node.parsedType ?? node.type,
  }),
}));

function loose(value: unknown): never {
  return value as never;
}

const gatedAgent = {
  id: "agent-1",
  type: "agent",
  agentId: "agent",
  name: "Agent",
  completionGate: { kind: "todos" },
};

function snapshotOf(nodes: readonly object[]): Record<string, unknown> {
  return { plan: { projectId: "project-1", nodes } };
}

describe("planWorkStep", () => {
  it("finds a top-level agent node", () => {
    expect(planWorkStep(snapshotOf([gatedAgent]), "agent-1")?.id).toBe(
      "agent-1",
    );
  });

  it("finds an agent nested in a group", () => {
    const snapshot = snapshotOf([
      { id: "group", type: "group", steps: [{ ...gatedAgent, id: "inner" }] },
    ]);
    expect(planWorkStep(snapshot, "inner")?.id).toBe("inner");
  });

  it("ignores non-agent matches and missing nodes", () => {
    const snapshot = snapshotOf([
      { id: "script-1", type: "script" },
      { id: "group", type: "group", steps: [{ id: "x", type: "script" }] },
    ]);
    expect(planWorkStep(snapshot, "script-1")).toBeNull();
    const reparsed = snapshotOf([
      { id: "odd", type: "agent", parsedType: "script" },
      {
        id: "group",
        type: "group",
        steps: [{ id: "m", parsedType: "script" }],
      },
    ]);
    expect(planWorkStep(reparsed, "odd")).toBeNull();
    expect(planWorkStep(reparsed, "m")).toBeNull();
    expect(planWorkStep(snapshot, "x")).toBeNull();
    expect(planWorkStep({ plan: {} }, "x")).toBeNull();
    expect(planWorkStep({}, "x")).toBeNull();
  });
});

describe("planWorkContext", () => {
  const snapshot = snapshotOf([gatedAgent]);

  it("resolves the live attempt of the session", () => {
    const run = loose({
      id: "run-1",
      steps: [{ id: "agent-1", session: { attemptId: "attempt-1" } }],
    });
    const context = planWorkContext({ run, snapshot }, "agent-1");
    expect(context.key).toEqual({
      runId: "run-1",
      stepId: "agent-1",
      attemptId: "attempt-1",
    });
    expect(context.projectId).toBe("project-1");
    expect(context.ticketIds).toEqual([]);
  });

  it("falls back to the execution and the instance", () => {
    const viaExecution = loose({
      id: "run-1",
      steps: [{ id: "agent-1", execution: { attemptId: "execution-1" } }],
    });
    expect(
      planWorkContext({ run: viaExecution, snapshot }, "agent-1").key.attemptId,
    ).toBe("execution-1");
    const viaInstance = loose({
      id: "run-1",
      steps: [{ id: "agent-1", session: { instanceId: "instance-1" } }],
    });
    expect(
      planWorkContext({ run: viaInstance, snapshot }, "agent-1").key.attemptId,
    ).toBe("instance-1");
  });

  it("refuses a missing gate, result or attempt", () => {
    const withAttempt = loose({
      id: "run-1",
      steps: [{ id: "agent-1", session: { attemptId: "a" } }],
    });
    expect(() =>
      planWorkContext(
        { run: withAttempt, snapshot: snapshotOf([]) },
        "agent-1",
      ),
    ).toThrow(AgentOperationError);
    expect(() =>
      planWorkContext(
        {
          run: withAttempt,
          snapshot: snapshotOf([{ ...gatedAgent, completionGate: undefined }]),
        },
        "agent-1",
      ),
    ).toThrow(AgentOperationError);
    expect(() =>
      planWorkContext(
        { run: loose({ id: "r", steps: [] }), snapshot },
        "agent-1",
      ),
    ).toThrow(AgentOperationError);
    expect(() =>
      planWorkContext(
        { run: loose({ id: "r", steps: [{ id: "agent-1" }] }), snapshot },
        "agent-1",
      ),
    ).toThrow(AgentOperationError);
  });
});
