import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  findPlanDecision,
  placePlanDecision,
} from "@/definition/AgentPlanDecisionEdit";
import {
  planFrameMoveNeedsRepair,
  planFrameUngroupNeedsRepair,
} from "@/definition/AgentPlanFrameSafety";
import {
  connectPlanFlow,
  disconnectPlanGroupFlow,
  findPlanBindingTarget,
  placePlanStep,
  replacePlanNode,
  ungroupPlanGroup,
} from "@/definition/AgentPlanGroupEdit";
import { planGroupEdges } from "@/definition/AgentPlanGroup";
import {
  allPlanLoops,
  placePlanLoopInGroup,
  planGroupContent,
} from "@/definition/AgentPlanGroupLoop";
import {
  disconnectLoopFlow,
  findPlanNodeLocation,
  placePlanLoopNode,
  ungroupPlanLoop,
} from "@/definition/AgentPlanLoopEdit";

import { applyPlanChanges } from "./AgentPlanStructureChanges";
import { applyPlanPortConnection } from "./AgentPlanPortConnections";

import type { AgentPlanInput } from "@/definition/AgentPlan";
import type { AgentPlanChange } from "./AgentPlanOperationInput";
import type { AgentPlanChangeContext } from "./AgentPlanStructureChanges";

vi.mock("@/definition/AgentPlanGroupLoop", () => ({
  allPlanLoops: vi.fn(),
  placePlanLoopInGroup: vi.fn(),
  planGroupContent: vi.fn(),
}));
vi.mock("@/definition/AgentPlanGroupEdit", () => ({
  connectPlanFlow: vi.fn(),
  disconnectPlanGroupFlow: vi.fn(),
  placePlanStep: vi.fn(),
  replacePlanNode: vi.fn(),
  ungroupPlanGroup: vi.fn(),
  findPlanBindingTarget: vi.fn(),
}));
vi.mock("@/definition/AgentPlanLoop", () => ({
  emptyPlanLoop: vi.fn(() => ({ kind: "loop" })),
}));
vi.mock("@/definition/AgentPlanBranchingEdit", () => ({
  emptyPlanDecision: vi.fn(() => ({ kind: "decision" })),
  setPlanDecisionInput: vi.fn(),
}));
vi.mock("@/definition/AgentPlanDecisionEdit", () => ({
  findPlanDecision: vi.fn(),
  placePlanDecision: vi.fn(),
}));
vi.mock("@/definition/AgentPlanFrameSafety", () => ({
  planFrameMoveNeedsRepair: vi.fn(),
  planFrameUngroupNeedsRepair: vi.fn(),
}));
vi.mock("@/definition/AgentPlanLoopEdit", () => ({
  disconnectLoopFlow: vi.fn(),
  findPlanNodeLocation: vi.fn(),
  placePlanLoopNode: vi.fn(),
  ungroupPlanLoop: vi.fn(),
}));
vi.mock("@/definition/AgentPlanGroup", () => ({ planGroupEdges: vi.fn() }));
vi.mock("@/definition/AgentPlanConfiguration", () => ({
  copyPlanConfiguration: vi.fn(),
  planConfigurationForModel: vi.fn(),
}));
vi.mock("@/definition/AgentPlanScript", () => ({
  PLAN_SCRIPT_TIMEOUT: { initial: 30 },
}));
vi.mock("@/definition/AgentPlanJump", () => ({ isPlanJumpOut: vi.fn() }));
vi.mock("@/backend/agents/AgentPlanInput", () => ({ readPlanNode: vi.fn() }));
vi.mock("@/definition/AgentPlanGraph", () => ({
  removePlanNode: vi.fn((plan: AgentPlanInput, id: string) => ({
    ...plan,
    nodes: plan.nodes.filter((node) => node.id !== id),
  })),
}));
vi.mock("./AgentPlanConfigurationChanges", () => ({
  patchPlanConfiguration: vi.fn(),
  selectedPlanModel: vi.fn(),
}));
vi.mock("./AgentPlanOperationInput", () => ({
  AGENT_PLAN_NODE_FIELDS: {
    agent: ["instruction", "agentId", "personalAgentId", "configuration"],
    script: ["inputs", "name"],
    parameter: ["name", "value"],
    group: ["name"],
    loop: ["name"],
    end: ["name", "configuration"],
  },
}));
vi.mock("./AgentPlanPortConnections", () => ({
  applyPlanPortConnection: vi.fn(),
}));

/** Narrows a deliberately partial test double to the type the code under test expects. */
function cast<T>(value: unknown): T {
  return value as T;
}

type Item = Record<string, unknown>;

function planOf(nodes: Item[] = [], extra: Item = {}): AgentPlanInput {
  return {
    workspaceId: "w",
    nodes,
    edges: [],
    ...extra,
  } as unknown as AgentPlanInput;
}

const context: AgentPlanChangeContext = { agents: [{ id: "agent" }] as never };

function apply(
  plan: AgentPlanInput,
  value: Item,
  override: AgentPlanChangeContext = context,
): ReturnType<typeof applyPlanChanges> {
  return applyPlanChanges(
    plan,
    [value as unknown as AgentPlanChange],
    override,
  );
}

function reason(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return (error as { details?: { reason?: string } }).details?.reason;
  }
  return undefined;
}

const nodes = [
  { id: "a", type: "end" },
  { id: "b", type: "end" },
  { id: "group", type: "group", steps: [{ id: "s1" }, { id: "s2" }] },
  { id: "loop", type: "loop", steps: [{ id: "l1" }] },
];

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(allPlanLoops).mockReturnValue([]);
  vi.mocked(findPlanBindingTarget).mockReturnValue(undefined as never);
  vi.mocked(findPlanDecision).mockReturnValue(undefined as never);
  vi.mocked(planGroupEdges).mockReturnValue([]);
  vi.mocked(replacePlanNode).mockImplementation(((
    plan: AgentPlanInput,
    node: { id: string },
  ) => ({
    ...plan,
    nodes: plan.nodes.map((entry) => (entry.id === node.id ? node : entry)),
  })) as never);
});

const link = (action: string, extra: Item = {}): Item => ({
  action,
  from: "a",
  to: "b",
  ...extra,
});

const place = (
  action: string,
  nodeId: string,
  groupId: string | null,
): Item => ({
  action,
  nodeId,
  groupId,
  x: 7,
  y: 8,
});

describe("connect and disconnect", () => {
  it("refuses unknown endpoints", () => {
    expect(
      reason(() => apply(planOf(nodes), { ...link("connect"), from: "x" })),
    ).toBe("element_missing");
    expect(
      reason(() => apply(planOf(nodes), { ...link("connect"), to: "x" })),
    ).toBe("element_missing");
  });

  it("connects through ports", () => {
    vi.mocked(applyPlanPortConnection).mockReturnValue(
      cast<never>({
        ported: true,
      }),
    );
    const ports = { from: "x", to: "y" };
    expect(apply(planOf(nodes), link("connect", { ports })).plan).toEqual({
      ported: true,
    });
    expect(applyPlanPortConnection).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ ports }),
      context.agents,
    );
  });

  it("connects a free pair", () => {
    vi.mocked(connectPlanFlow).mockReturnValue(
      cast<never>({ connected: true }),
    );
    expect(apply(planOf(nodes), link("connect")).plan).toEqual({
      connected: true,
    });
  });

  it("refuses a connection that is refused or exists", () => {
    vi.mocked(connectPlanFlow).mockReturnValue("cycle" as never);
    expect(reason(() => apply(planOf(nodes), link("connect")))).toBe(
      "graph_invalid",
    );
    const edges = [{ from: "a", to: "b" }];
    expect(reason(() => apply(planOf(nodes, { edges }), link("connect")))).toBe(
      "element_exists",
    );
  });

  it("sees the edges of loops and groups", () => {
    vi.mocked(allPlanLoops).mockReturnValue([
      { id: "l", edges: [{ from: "a", to: "b" }] },
    ] as never);
    expect(reason(() => apply(planOf(nodes), link("connect")))).toBe(
      "element_exists",
    );
    vi.mocked(allPlanLoops).mockReturnValue([]);
    vi.mocked(planGroupEdges).mockReturnValue([
      { from: "a", to: "b" },
    ] as never);
    expect(reason(() => apply(planOf(nodes), link("connect")))).toBe(
      "element_exists",
    );
  });
});

describe("disconnect", () => {
  it("refuses to disconnect a pair that is not connected", () => {
    expect(reason(() => apply(planOf(nodes), link("disconnect")))).toBe(
      "element_missing",
    );
  });

  it("removes the edge from the plan, its loops, groups and loop nodes", () => {
    vi.mocked(allPlanLoops).mockReturnValue([{ id: "l1", edges: [] }] as never);
    vi.mocked(disconnectLoopFlow).mockImplementation(((plan: object) => ({
      ...plan,
      loops: 1,
    })) as never);
    vi.mocked(disconnectPlanGroupFlow).mockImplementation(((plan: object) => ({
      ...plan,
      groups: 1,
    })) as never);
    const edges = [
      { from: "a", to: "b" },
      { from: "a", to: "c" },
      { from: "c", to: "b" },
    ];
    const result = apply(planOf(nodes, { edges }), link("disconnect"))
      .plan as unknown as Item;
    expect(result.edges).toEqual([
      { from: "a", to: "c" },
      { from: "c", to: "b" },
    ]);
    expect(result).toMatchObject({ loops: 1, groups: 1 });
    expect(disconnectLoopFlow).toHaveBeenCalledWith(
      expect.anything(),
      "l1",
      expect.anything(),
    );
    expect(disconnectLoopFlow).toHaveBeenCalledWith(
      expect.anything(),
      "loop",
      expect.anything(),
    );
    expect(disconnectPlanGroupFlow).toHaveBeenCalledWith(
      expect.anything(),
      "group",
      expect.anything(),
    );
  });
});

describe("remove", () => {
  it("removes a node and refuses a missing one", () => {
    const result = apply(planOf(nodes), { action: "removeNode", nodeId: "a" });
    expect(result.plan.nodes.map((node) => node.id)).not.toContain("a");
    expect(
      reason(() => apply(planOf(nodes), { action: "removeNode", nodeId: "x" })),
    ).toBe("element_missing");
  });
});

describe("insertTemplate", () => {
  const insert = { action: "insertTemplate", x: 5, y: 6 };

  it("copies a template node to the position", () => {
    const template = { id: "t", type: "end" };
    const result = applyPlanChanges(planOf(), [insert as never], {
      ...context,
      templates: new Map([[insert as never, template as never]]),
    });
    expect(result.plan.nodes[0]).toEqual({ id: "t", type: "end", x: 5, y: 6 });
    expect(result.createdNodeIds).toEqual(["t"]);
  });

  it("reports the member steps of a template group", () => {
    const template = {
      id: "t",
      type: "group",
      steps: [{ id: "m1" }, { id: "m2" }],
    };
    const result = applyPlanChanges(planOf(), [insert as never], {
      ...context,
      templates: new Map([[insert as never, template as never]]),
    });
    expect(result.createdNodeIds).toEqual(["t", "m1", "m2"]);
  });

  it("refuses a template that is not offered", () => {
    expect(reason(() => apply(planOf(), insert))).toBe("element_missing");
    expect(
      reason(() =>
        applyPlanChanges(planOf(), [insert as never], {
          ...context,
          templates: new Map(),
        }),
      ),
    ).toBe("element_missing");
  });

  it("refuses an unknown membership action", () => {
    expect(reason(() => apply(planOf(), { action: "mystery" }))).toBe(
      "graph_invalid",
    );
  });
});

describe("ungroup", () => {
  const ungroup = (nodeId: string, ids: string[]): Item => ({
    action: "ungroup",
    nodeId,
    positions: ids.map((id, index) => ({ nodeId: id, x: index, y: index })),
  });

  beforeEach(() => {
    vi.mocked(planGroupContent).mockImplementation(
      ((group: { steps: unknown[] }) => group.steps) as never,
    );
  });

  it("refuses what is not a group or loop", () => {
    expect(reason(() => apply(planOf(nodes), ungroup("a", [])))).toBe(
      "element_missing",
    );
  });

  it.each([
    ["too few positions", ["s1"]],
    ["duplicate positions", ["s1", "s1"]],
    ["wrong positions", ["s1", "other"]],
  ])("refuses %s", (label, ids) => {
    expect(reason(() => apply(planOf(nodes), ungroup("group", ids)))).toBe(
      "element_missing",
    );
  });

  it("asks for a repair first", () => {
    vi.mocked(planFrameUngroupNeedsRepair).mockReturnValue(true);
    expect(
      reason(() => apply(planOf(nodes), ungroup("group", ["s1", "s2"]))),
    ).toBe("plan_frame_repair_required");
  });

  it("ungroups a group and places the members", () => {
    vi.mocked(ungroupPlanGroup).mockImplementation(((
      plan: object,
      id: string,
      placeStep: (step: object) => object,
    ) => {
      expect(placeStep({ id: "s2", x: 9, y: 9 })).toEqual({ x: 1, y: 1 });
      expect(placeStep({ id: "unknown", x: 9, y: 8 })).toEqual({
        x: 9,
        y: 8,
      });
      return { plan: { ...plan, nodes: [], ungrouped: true } };
    }) as never);
    const result = apply(planOf(nodes), ungroup("group", ["s1", "s2"]));
    expect(result.plan).toMatchObject({ ungrouped: true });
    expect(result.createdNodeIds).toEqual([]);
  });

  it("ungroups a loop", () => {
    vi.mocked(ungroupPlanLoop).mockReturnValue(
      cast<never>({
        plan: { nodes: [], loop: true },
      }),
    );
    expect(apply(planOf(nodes), ungroup("loop", ["l1"])).plan).toEqual({
      nodes: [],
      loop: true,
    });
  });

  it("refuses a result that keeps the group", () => {
    vi.mocked(ungroupPlanGroup).mockReturnValue(
      cast<never>({
        plan: planOf(nodes),
      }),
    );
    expect(
      reason(() => apply(planOf(nodes), ungroup("group", ["s1", "s2"]))),
    ).toBe("graph_invalid");
  });
});

describe("placing nodes", () => {
  it("refuses a node without a location", () => {
    expect(
      reason(() => apply(planOf(nodes), place("placeNode", "x", null))),
    ).toBe("element_missing");
  });
});

describe("loops", () => {
  beforeEach(() => {
    vi.mocked(allPlanLoops).mockReturnValue([{ id: "loop" }] as never);
  });

  it("moves a loop into a group", () => {
    vi.mocked(placePlanLoopInGroup).mockReturnValue(
      cast<never>({
        plan: { moved: true },
      }),
    );
    expect(
      apply(planOf(nodes), place("placeNode", "loop", "group")).plan,
    ).toEqual({ moved: true });
    expect(placePlanLoopInGroup).toHaveBeenCalledWith(
      expect.anything(),
      { loopId: "loop", groupId: "group", position: { x: 7, y: 8 } },
      context.agents,
    );
  });

  it("refuses a move that is rejected", () => {
    vi.mocked(placePlanLoopInGroup).mockReturnValue("nested" as never);
    expect(
      reason(() => apply(planOf(nodes), place("placeNode", "loop", "group"))),
    ).toBe("graph_invalid");
  });
});

describe("decisions", () => {
  beforeEach(() => {
    vi.mocked(findPlanDecision).mockReturnValue(
      cast<never>({
        decision: { id: "d" },
      }),
    );
  });

  it("moves a decision", () => {
    vi.mocked(placePlanDecision).mockReturnValue(
      cast<never>({
        plan: { placed: true },
        removedEdges: 0,
      }),
    );
    expect(apply(planOf(nodes), place("placeNode", "d", "group")).plan).toEqual(
      { placed: true },
    );
  });

  it("refuses a move that is rejected or drops connections", () => {
    vi.mocked(placePlanDecision).mockReturnValue(null);
    expect(
      reason(() => apply(planOf(nodes), place("placeLoopNode", "d", null))),
    ).toBe("element_missing");
    vi.mocked(placePlanDecision).mockReturnValue(
      cast<never>({
        plan: {},
        removedEdges: 2,
      }),
    );
    expect(
      reason(() => apply(planOf(nodes), place("placeNode", "d", null))),
    ).toBe("plan_frame_repair_required");
  });
});

describe("top-level moves out of loops", () => {
  it("repositions a free node", () => {
    vi.mocked(findPlanNodeLocation).mockReturnValue(
      cast<never>({
        node: { id: "a", type: "end" },
      }),
    );
    const result = apply(planOf(nodes), place("placeLoopNode", "a", null));
    expect(result.plan.nodes[0]).toMatchObject({ id: "a", x: 7, y: 8 });
  });

  it("takes a group member out through the step move", () => {
    vi.mocked(findPlanNodeLocation).mockReturnValue(
      cast<never>({
        node: { id: "s1" },
        group: { id: "group" },
      }),
    );
    vi.mocked(placePlanStep).mockReturnValue(
      cast<never>({
        plan: { out: true },
      }),
    );
    expect(
      apply(planOf(nodes), place("placeLoopNode", "s1", null)).plan,
    ).toEqual({ out: true });
    expect(placePlanStep).toHaveBeenCalledWith(
      expect.anything(),
      { stepId: "s1", groupId: null, position: { x: 7, y: 8 } },
      context.agents,
    );
  });
});

describe("steps and loop members", () => {
  it("places a step into a group", () => {
    vi.mocked(findPlanNodeLocation).mockReturnValue(
      cast<never>({
        node: { id: "a" },
      }),
    );
    vi.mocked(placePlanStep).mockReturnValue(
      cast<never>({
        plan: { placed: true },
      }),
    );
    expect(apply(planOf(nodes), place("placeNode", "a", "group")).plan).toEqual(
      { placed: true },
    );
    expect(planFrameMoveNeedsRepair).toHaveBeenCalledWith(
      expect.anything(),
      "a",
      "group",
      {
        plan: { placed: true },
      },
    );
  });

  it("places a node into a loop and detaches it from its group", () => {
    vi.mocked(findPlanNodeLocation).mockReturnValue(
      cast<never>({
        node: { id: "s1" },
        group: {},
      }),
    );
    vi.mocked(placePlanStep).mockReturnValue(
      cast<never>({
        plan: { detached: true },
      }),
    );
    vi.mocked(placePlanLoopNode).mockImplementation(((
      plan: object,
      move: object,
      options: {
        detachFromGroup: (
          plan: object,
          step: { id: string },
          position: object,
        ) => unknown;
      },
    ) => {
      expect(options.detachFromGroup({}, { id: "s1" }, { x: 1, y: 2 })).toEqual(
        { detached: true },
      );
      vi.mocked(placePlanStep).mockReturnValueOnce("refused" as never);
      expect(options.detachFromGroup({}, { id: "s1" }, { x: 1, y: 2 })).toBe(
        "refused",
      );
      return { plan: { inLoop: true } };
    }) as never);
    expect(
      apply(planOf(nodes), place("placeLoopNode", "s1", "loop")).plan,
    ).toEqual({ inLoop: true });
  });

  it("takes a loop member out before placing it elsewhere", () => {
    vi.mocked(findPlanNodeLocation).mockReturnValue(
      cast<never>({
        node: { id: "l1" },
        loop: {},
      }),
    );
    vi.mocked(placePlanLoopNode).mockReturnValue(
      cast<never>({
        plan: { out: true },
      }),
    );
    vi.mocked(placePlanStep).mockReturnValue(
      cast<never>({
        plan: { placed: true },
      }),
    );
    expect(
      apply(planOf(nodes), place("placeNode", "l1", "group")).plan,
    ).toEqual({ placed: true });
    expect(placePlanLoopNode).toHaveBeenCalledWith(
      expect.anything(),
      { nodeId: "l1", loopId: null, position: { x: 7, y: 8 } },
      expect.anything(),
    );
  });
});

describe("placement refusals", () => {
  it("refuses a rejected placement and one that needs a repair", () => {
    vi.mocked(findPlanNodeLocation).mockReturnValue(
      cast<never>({
        node: { id: "a" },
      }),
    );
    vi.mocked(placePlanStep).mockReturnValue("refused" as never);
    expect(
      reason(() => apply(planOf(nodes), place("placeNode", "a", "group"))),
    ).toBe("graph_invalid");
    vi.mocked(placePlanStep).mockReturnValue(cast<never>({ plan: {} }));
    vi.mocked(planFrameMoveNeedsRepair).mockReturnValue(true);
    expect(
      reason(() => apply(planOf(nodes), place("placeNode", "a", "group"))),
    ).toBe("plan_frame_repair_required");
  });
});
