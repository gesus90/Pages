import { beforeEach, describe, expect, it, vi } from "vitest";

import { planRunStructure } from "./AgentPlanRunStructure";

const flowOrder = vi.hoisted(() => vi.fn<() => string[]>());
const flowStages = vi.hoisted(() => vi.fn());
const loopMembers = vi.hoisted(() => vi.fn());
const loopStages = vi.hoisted(() => vi.fn());
const loopStacks = vi.hoisted(() => vi.fn());

vi.mock("@/definition/AgentPlanLoop", () => ({ planLoopMembers: loopMembers }));
vi.mock("@/definition/AgentPlanLoopStages", () => ({
  planLoopStages: loopStages,
}));
vi.mock("@/definition/AgentPlanSequence", () => ({
  planFlowSequence: () => ({ order: flowOrder() }),
  planFlowStages: flowStages,
}));
vi.mock("@/definition/AgentPlanStack", () => ({ planLoopStacks: loopStacks }));

type Snapshot = Parameters<typeof planRunStructure>[0];

function snapshotOf(
  nodes: readonly object[],
  steps: readonly object[] = [],
  remoteSteps?: readonly object[],
): Snapshot {
  return {
    plan: { nodes, edges: [] },
    steps,
    remoteSteps,
  } as unknown as Snapshot;
}

describe("planRunStructure", () => {
  beforeEach(() => {
    flowOrder.mockReset().mockReturnValue([]);
    flowStages.mockReset().mockReturnValue([]);
    loopMembers.mockReset().mockReturnValue([]);
    loopStages.mockReset().mockReturnValue([]);
    loopStacks.mockReset().mockReturnValue([]);
  });

  it("names and numbers every kind of node", () => {
    const nodes = [
      { id: "start", type: "start" },
      { id: "local", type: "agent" },
      { id: "remote", type: "agent" },
      { id: "remote-script", type: "agent" },
      { id: "unnamed", type: "agent" },
      { id: "dec", type: "decision", name: "Check" },
      { id: "dec2", type: "decision" },
      { id: "jin", type: "jump", direction: "in", name: "In" },
      { id: "jout", type: "jump", direction: "out" },
      { id: "sig", type: "signal", name: "Named", signalName: "x" },
      { id: "sig2", type: "signal", signalName: "Fallback" },
      { id: "scr", type: "script", name: "Script" },
      { id: "git", type: "git_closeout", name: "Git" },
      { id: "stk", type: "stack", name: "Stack" },
      { id: "swarm", type: "swarm", name: "Swarm" },
      { id: "swarm2", type: "swarm" },
      { id: "grp", type: "group" },
      { id: "end", type: "end" },
    ];
    flowOrder.mockReturnValue(["start", "local"]);
    flowStages.mockReturnValue([
      ["start"],
      ["local", "remote", "remote-script", "unnamed", "gone", "grp"],
      ["dec", "dec2", "jin", "jout", "sig", "sig2"],
      ["scr", "git", "stk", "swarm", "swarm2"],
      ["grp"],
      ["end"],
    ]);
    const snapshot = snapshotOf(
      nodes,
      [{ step: { id: "local" }, name: "Local" }],
      [
        { step: { id: "remote", type: "agent", configuration: { name: "R" } } },
        { step: { id: "remote-script", type: "script" } },
        { step: { id: "unnamed", type: "agent" } },
      ],
    );
    const structure = planRunStructure(snapshot);
    expect(structure).toHaveLength(5);
    const flat = structure.flat();
    const byId = Object.fromEntries(flat.map((node) => [node.id, node]));
    expect(byId.start).toMatchObject({ number: 1, name: null, isStep: false });
    expect(byId.local).toMatchObject({
      number: 2,
      name: "Local",
      isStep: true,
    });
    expect(byId.remote.name).toBe("R");
    expect(byId["remote-script"].name).toBeNull();
    expect(byId.unnamed.name).toBeNull();
    expect(byId.remote.number).toBeNull();
    expect(byId.dec.name).toBe("Check");
    expect(byId.dec2.name).toBeNull();
    expect(byId.jin.name).toBe("In");
    expect(byId.jout.name).toBeNull();
    expect(byId.sig.name).toBe("Named");
    expect(byId.sig2.name).toBe("Fallback");
    expect(byId.scr.name).toBe("Script");
    expect(byId.stk).toMatchObject({ name: "Stack", isStep: false });
    expect(byId.swarm.name).toBe("Swarm");
    expect(byId.swarm2.name).toBeNull();
    expect(byId.end.kind).toBe("end");
  });

  it("works without remote steps", () => {
    flowStages.mockReturnValue([["a"]]);
    const result = planRunStructure(snapshotOf([{ id: "a", type: "agent" }]));
    expect(result[0][0].name).toBeNull();
  });

  it("carries the stages of one loop iteration", () => {
    const loop = { id: "loop", type: "loop", name: "Loop" };
    flowStages.mockReturnValue([["loop"]]);
    loopMembers.mockReturnValue([
      { id: "m1", type: "script", name: "M1" },
      { id: "m2", type: "group" },
    ]);
    loopStacks.mockReturnValue([{ id: "st", type: "stack", name: "S" }]);
    loopStages.mockReturnValue([["m1", "st"], ["unknown", "m2"], ["m2"]]);
    const [[node]] = planRunStructure(snapshotOf([loop]));
    expect(node).toMatchObject({ kind: "loop", isStep: true });
    expect(node.iteration).toEqual([
      [
        { id: "m1", kind: "script", number: null, name: "M1", isStep: false },
        { id: "st", kind: "stack", number: null, name: "S", isStep: false },
      ],
    ]);
  });
});
