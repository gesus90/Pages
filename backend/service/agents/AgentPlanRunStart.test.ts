import { beforeEach, describe, expect, it, vi } from "vitest";

import { withGroupResults } from "./AgentPlanGroupResults";
import {
  initialPlanRun,
  planStepRole,
  recoveredPlanRun,
} from "./AgentPlanRunStart";
import { initialLoopRuns } from "./loop/AgentPlanLoopRecord";

import type { AgentPlanNode } from "@/definition/AgentPlan";
import type { AgentPlanSnapshot } from "./AgentPlanSnapshot";

vi.mock("./AgentPlanGroupResults", () => ({ withGroupResults: vi.fn() }));
vi.mock("./loop/AgentPlanLoopRecord", () => ({ initialLoopRuns: vi.fn() }));
vi.mock("@/definition/AgentPlanGraph", () => ({
  isPlanFlowNode: (candidate: { flow?: boolean }) => candidate.flow !== false,
}));
vi.mock("@/definition/AgentPlanSequence", () => ({
  planFlowSequence: () => ({ order: [] }),
  inPlanSequence: (nodes: unknown[]) => nodes,
}));
vi.mock("@/definition/AgentPlanStack", () => ({
  isPlanOuterRunStep: (...args: [unknown, { outer?: boolean }]) =>
    args[1].outer !== false,
  planStacks: () => [{ id: "stack-1" }],
}));

function nodeOf(parts: object): AgentPlanNode {
  return { outer: true, flow: true, ...parts } as unknown as AgentPlanNode;
}

function snapshotOf(
  nodes: AgentPlanNode[],
  parts: object = {},
): AgentPlanSnapshot {
  return {
    plan: { id: "plan", name: "Plan", revision: 3, nodes },
    steps: [{ step: { id: "agent" }, groupId: "g", name: "Local agent" }],
    ...parts,
  } as unknown as AgentPlanSnapshot;
}

beforeEach(() => {
  vi.mocked(withGroupResults)
    .mockReset()
    .mockImplementation((run) => run);
  vi.mocked(initialLoopRuns).mockReset().mockReturnValue([]);
});

describe("planStepRole", () => {
  it("hands a role only to work nodes that have one", () => {
    expect(planStepRole(nodeOf({ type: "agent", role: "r" }))).toEqual({
      role: "r",
    });
    expect(planStepRole(nodeOf({ type: "script", role: "s" }))).toEqual({
      role: "s",
    });
    expect(planStepRole(nodeOf({ type: "git_closeout", role: "g" }))).toEqual({
      role: "g",
    });
    expect(planStepRole(nodeOf({ type: "agent" }))).toEqual({});
    expect(planStepRole(nodeOf({ type: "decision", role: "x" }))).toEqual({});
  });
});

describe("initialPlanRun", () => {
  it("lets every outer flow node wait and names it", () => {
    const snapshot = snapshotOf(
      [
        nodeOf({ id: "agent", type: "agent", role: "worker" }),
        nodeOf({ id: "remote", type: "agent" }),
        nodeOf({ id: "remote2", type: "agent" }),
        nodeOf({ id: "dec", type: "decision" }),
        nodeOf({ id: "dec2", type: "decision", name: "Choose" }),
        nodeOf({ id: "sw", type: "swarm" }),
        nodeOf({ id: "sw2", type: "swarm", name: "Swarm X" }),
        nodeOf({ id: "j1", type: "jump", direction: "in", name: "In" }),
        nodeOf({ id: "j2", type: "jump", direction: "out", name: "Out" }),
        nodeOf({
          id: "j3",
          type: "jump",
          direction: "out",
          target: { planName: "Target" },
        }),
        nodeOf({ id: "j4", type: "jump", direction: "out" }),
        nodeOf({ id: "sig", type: "signal", signalName: "Sig" }),
        nodeOf({ id: "sig2", type: "signal", name: "Named", signalName: "S" }),
        nodeOf({ id: "loop", type: "loop", name: "Loop" }),
        nodeOf({ id: "start", type: "start" }),
        nodeOf({ id: "inner", type: "agent", outer: false }),
        nodeOf({ id: "side", type: "agent", flow: false }),
      ],
      {
        remoteSteps: [
          {
            step: {
              id: "remote",
              type: "agent",
              configuration: { name: "Remote agent" },
            },
          },
          { step: { id: "remote2", type: "agent" } },
        ],
      },
    );
    const run = initialPlanRun("user", snapshot);
    expect(run).toMatchObject({
      planId: "plan",
      planName: "Plan",
      planRevision: 3,
      userId: "user",
      status: "running",
      stopRequested: false,
    });
    expect(run.steps.map((step) => [step.id, step.name])).toEqual([
      ["agent", "Local agent"],
      ["remote", "Remote agent"],
      ["remote2", "agent"],
      ["dec", "Decision"],
      ["dec2", "Choose"],
      ["sw", "Swarm"],
      ["sw2", "Swarm X"],
      ["j1", "In"],
      ["j2", "Out"],
      ["j3", "Target"],
      ["j4", "Jump"],
      ["sig", "Sig"],
      ["sig2", "Named"],
      ["loop", "Loop"],
      ["start", "start"],
    ]);
    expect(run.steps[0]).toMatchObject({
      groupId: "g",
      role: "worker",
      status: "waiting",
    });
    expect(run).not.toHaveProperty("loops");
    expect(run).not.toHaveProperty("invocation");
  });
});

describe("initialPlanRun (calls and loops)", () => {
  it("names the remaining nodes by their own name and keeps loops and calls", () => {
    vi.mocked(initialLoopRuns).mockReturnValue([{ id: "l" }] as never);
    const snapshot = snapshotOf(
      [
        nodeOf({ id: "s", type: "script", name: "Script" }),
        nodeOf({ id: "r", type: "agent" }),
      ],
      {
        remoteSteps: [{ step: { id: "s", type: "script" } }],
        invocation: {
          id: "inv",
          entryNodeId: "e",
          sourcePlanId: "sp",
          sourceRunId: "sr",
          sourceNodeId: "sn",
          wait: true,
        },
      },
    );
    const run = initialPlanRun("user", snapshot);
    expect(run.steps.map((step) => step.name)).toEqual(["Script", "agent"]);
    expect(run.loops).toEqual([{ id: "l" }]);
    expect(run.invocation).toEqual({
      invocationId: "inv",
      entryNodeId: "e",
      sourcePlanId: "sp",
      sourceRunId: "sr",
      sourceNodeId: "sn",
      wait: true,
    });
  });
});

describe("recoveredPlanRun", () => {
  const snapshot = snapshotOf(
    [
      nodeOf({ id: "a", type: "agent" }),
      nodeOf({ id: "b", type: "agent" }),
      nodeOf({ id: "c", type: "agent" }),
      nodeOf({ id: "d", type: "agent" }),
      nodeOf({ id: "e", type: "agent" }),
    ],
    { invocation: { id: "inv" } },
  );
  const reused = { id: "a", status: "succeeded" };

  it("takes over reused results and carries pending history", () => {
    vi.mocked(initialLoopRuns).mockReturnValue([
      { id: "l1" },
      { id: "l2" },
    ] as never);
    const run = recoveredPlanRun("user", snapshot, {
      origin: { kind: "resume" } as unknown as never,
      reused: [reused as never],
      loops: [{ id: "l2", state: "kept" } as unknown as never],
      stacks: [{ id: "stack-1" }, { id: "gone" }] as never,
      pending: [
        {
          id: "b",
          status: "failed",
          activation: 3,
          history: ["h"],
          trigger: "t",
        },
        { id: "c", status: "running", activation: 1 },
        { id: "d", status: "cancelled" },
        { id: "e", status: "waiting", activation: 2 },
      ] as never,
    });
    expect(run.steps[0]).toBe(reused);
    expect(run.steps[1]).toMatchObject({
      activation: 2,
      history: ["h"],
      trigger: "t",
    });
    expect(run.steps[2]?.activation).toBeUndefined();
    expect(run.steps[3]?.activation).toBeUndefined();
    expect(run.steps[4]?.activation).toBe(2);
    expect(run.invocation).toBeUndefined();
    expect(run.origin).toEqual({ kind: "resume" });
    expect(run.loops).toEqual([{ id: "l1" }, { id: "l2", state: "kept" }]);
    expect(run.stacks).toEqual([{ id: "stack-1" }]);
  });

  it("restarts without loops, stacks or pending nodes", () => {
    const run = recoveredPlanRun("user", snapshot, {
      origin: { kind: "restart" } as unknown as never,
      reused: [],
      loops: [],
    });
    expect(run.steps.every((step) => step.status === "waiting")).toBe(true);
    expect(run).not.toHaveProperty("loops");
    expect(run).not.toHaveProperty("stacks");
  });
});
