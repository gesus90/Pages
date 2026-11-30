import { beforeEach, describe, expect, it, vi } from "vitest";

import { readPlanNode } from "@/backend/agents/AgentPlanInput";
import {
  copyPlanConfiguration,
  planConfigurationForModel,
} from "@/definition/AgentPlanConfiguration";
import { setPlanDecisionInput } from "@/definition/AgentPlanBranchingEdit";
import { allPlanLoops } from "@/definition/AgentPlanGroupLoop";
import { findPlanDecision } from "@/definition/AgentPlanDecisionEdit";
import {
  findPlanBindingTarget,
  replacePlanNode,
} from "@/definition/AgentPlanGroupEdit";
import { isPlanJumpOut } from "@/definition/AgentPlanJump";

import { applyPlanChanges } from "./AgentPlanStructureChanges";
import {
  patchPlanConfiguration,
  selectedPlanModel,
} from "./AgentPlanConfigurationChanges";

import type { AgentPlanInput } from "@/definition/AgentPlan";
import type { AgentPlanChange } from "./AgentPlanOperationInput";
import type { AgentPlanChangeContext } from "./AgentPlanStructureChanges";

vi.mock("@/definition/AgentPlanGroupLoop", () => ({
  allPlanLoops: vi.fn(),
  placePlanLoopInGroup: vi.fn(),
  planGroupContent: vi.fn(),
}));
vi.mock("@/definition/AgentPlanSwarm", () => ({
  newPlanSwarm: vi.fn((node: object) => ({ ...node, kind: "swarm" })),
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
    workspaceId: "workspace",
    nodes,
    edges: [],
    ...extra,
  } as unknown as AgentPlanInput;
}

function change(value: Item): AgentPlanChange {
  return value as unknown as AgentPlanChange;
}

const context: AgentPlanChangeContext = {
  agents: [{ id: "agent-1" }] as never,
};

function apply(
  plan: AgentPlanInput,
  value: Item,
  override: AgentPlanChangeContext = context,
): ReturnType<typeof applyPlanChanges> {
  return applyPlanChanges(plan, [change(value)], override);
}

function refusal(reason: string): object {
  return { code: "INVALID_REQUEST", details: { reason } };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readPlanNode).mockImplementation((raw) => raw as never);
  vi.mocked(allPlanLoops).mockReturnValue([]);
  vi.mocked(findPlanBindingTarget).mockReturnValue(undefined as never);
  vi.mocked(findPlanDecision).mockReturnValue(undefined as never);
  vi.mocked(isPlanJumpOut).mockReturnValue(false);
  vi.mocked(replacePlanNode).mockImplementation(((
    plan: AgentPlanInput,
    node: { id: string },
  ) => ({
    ...plan,
    nodes: plan.nodes.map((entry) => (entry.id === node.id ? node : entry)),
  })) as never);
});

const added = (type: string, fields: Item = {}, extra: Item = {}): Item => ({
  action: "addNode",
  type,
  id: "new",
  fields,
  ...extra,
});

const update = (nodeId: string, fields: Item): Item => ({
  action: "updateNode",
  nodeId,
  fields,
});

describe("addNode", () => {
  it("starts each node type with the editor defaults", () => {
    const expectations: [string, Item][] = [
      ["decision", { kind: "decision" }],
      ["swarm", { kind: "swarm" }],
      ["loop", { kind: "loop" }],
      ["group", { steps: [], edges: [], parameters: [], bindings: {} }],
      ["script", { inputs: [], timeoutSeconds: 30, bindings: {} }],
      ["end", {}],
    ];
    for (const [type, expected] of expectations) {
      const result = apply(planOf(), added(type));
      expect(result.plan.nodes[0]).toMatchObject({
        ...expected,
        id: "new",
        type,
      });
      expect(result.createdNodeIds).toEqual(["new"]);
    }
  });

  it("takes the format of a parameter from its value", () => {
    const formatOf = (value: unknown): unknown =>
      (
        apply(planOf(), added("parameter", { name: "p", value })).plan
          .nodes[0] as unknown as Item
      ).format;
    expect(formatOf({ type: "number" })).toBe("number");
    expect(formatOf({ type: "text" })).toBe("string");
    expect(formatOf({})).toBe("string");
    expect(formatOf(null)).toBe("string");
    expect(formatOf("x")).toBe("string");
  });

  it("generates an id and positions nodes in the three-column layout", () => {
    const plan = planOf(
      Array.from({ length: 4 }, (_, index) => ({
        id: `n${index}`,
        type: "end",
      })),
    );
    const result = apply(plan, { action: "addNode", type: "end", fields: {} });
    const node = result.plan.nodes[4] as unknown as Item;
    expect(node.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(node).toMatchObject({ x: 360, y: 380 });
    const far = apply(
      planOf(
        Array.from({ length: 60 }, (_, index) => ({
          id: `m${index}`,
          type: "end",
        })),
      ),
      added("end"),
    );
    expect(far.plan.nodes[60]).toMatchObject({ y: 6000 });
  });

  it("refuses an id that exists", () => {
    const plan = planOf([{ id: "new", type: "end" }]);
    expect(() => apply(plan, added("end"))).toThrow();
    try {
      apply(plan, added("end"));
    } catch (error) {
      expect(error).toMatchObject(refusal("element_exists"));
    }
    vi.mocked(findPlanBindingTarget).mockReturnValue(
      cast<never>({ id: "new" }),
    );
    expect(() => apply(planOf(), added("end"))).toThrow();
  });

  it("refuses a second parameter of the same name", () => {
    const plan = planOf([{ id: "other", type: "parameter", name: "p" }]);
    expect(() => apply(plan, added("parameter", { name: "p" }))).toThrow();
    const free = apply(plan, added("parameter", { name: "q" }));
    expect(free.plan.nodes).toHaveLength(2);
    const endNode = apply(plan, added("end", { name: "p" }));
    expect(endNode.plan.nodes).toHaveLength(2);
  });
});

describe("updateNode", () => {
  it("refuses a missing node and fields the type does not take", () => {
    expect(() => apply(planOf(), update("x", {}))).toThrow();
    const plan = planOf([{ id: "n", type: "end" }]);
    expect(() => apply(plan, update("n", { bogus: 1 }))).toThrow();
  });

  it("finds nodes through bindings and decisions", () => {
    vi.mocked(findPlanBindingTarget).mockReturnValue(
      cast<never>({
        id: "m",
        type: "end",
      }),
    );
    expect(() =>
      apply(planOf(), update("m", { name: "a", x: 1, y: 2 })),
    ).not.toThrow();
    vi.mocked(findPlanBindingTarget).mockReturnValue(undefined as never);
    vi.mocked(findPlanDecision).mockReturnValue(
      cast<never>({
        decision: { id: "d", type: "end" },
      }),
    );
    expect(() => apply(planOf(), update("d", { name: "a" }))).not.toThrow();
  });

  it("keeps the bindings of the inputs a script still declares", () => {
    const script = {
      id: "s",
      type: "script",
      inputs: [{ name: "keep" }],
      bindings: { keep: 1, drop: 2 },
    };
    const result = apply(planOf([script]), update("s", { name: "n" }));
    expect((result.plan.nodes[0] as unknown as Item).bindings).toEqual({
      keep: 1,
    });
  });

  it("keeps the bindings of the parameters an agent still declares", () => {
    const agent = {
      id: "a",
      type: "agent",
      agentId: "agent-1",
      bindings: { keep: 1, drop: 2 },
      configuration: { template: { parameters: [{ name: "keep" }] } },
    };
    const result = apply(planOf([agent]), update("a", { instruction: "i" }));
    expect((result.plan.nodes[0] as unknown as Item).bindings).toEqual({
      keep: 1,
    });
  });

  it("leaves nodes without declared inputs alone", () => {
    const agent = {
      id: "a",
      type: "agent",
      agentId: "agent-1",
      bindings: { x: 1 },
    };
    const result = apply(planOf([agent]), update("a", { instruction: "i" }));
    expect((result.plan.nodes[0] as unknown as Item).bindings).toEqual({
      x: 1,
    });
    const parameter = {
      id: "p",
      type: "parameter",
      name: "p",
      format: "string",
    };
    expect(() =>
      apply(planOf([parameter]), update("p", { value: 1 })),
    ).not.toThrow();
  });

  it("refuses to rename a parameter onto another one", () => {
    const plan = planOf([
      { id: "p", type: "parameter", name: "p" },
      { id: "q", type: "parameter", name: "q" },
    ]);
    expect(() => apply(plan, update("p", { name: "q" }))).toThrow();
    expect(() => apply(plan, update("p", { name: "p" }))).not.toThrow();
  });
});

describe("bind and unbind", () => {
  const bind = (action: string, nodeId: string, parameter: string): Item => ({
    action,
    nodeId,
    parameter,
    binding: { kind: "source", nodeId: "src" },
  });

  describe("decisions", () => {
    beforeEach(() => {
      vi.mocked(findPlanDecision).mockReturnValue(
        cast<never>({
          decision: { id: "d", input: { kind: "source" } },
        }),
      );
      vi.mocked(setPlanDecisionInput).mockReturnValue(
        cast<never>({
          changed: true,
        }),
      );
    });

    it("binds and unbinds the one input", () => {
      expect(apply(planOf(), bind("bind", "d", "input")).plan).toEqual({
        changed: true,
      });
      expect(setPlanDecisionInput).toHaveBeenLastCalledWith(
        expect.anything(),
        "d",
        { kind: "source", nodeId: "src" },
      );
      apply(planOf(), bind("unbind", "d", "input"));
      expect(setPlanDecisionInput).toHaveBeenLastCalledWith(
        expect.anything(),
        "d",
        null,
      );
    });

    it("refuses another parameter and an unbound input", () => {
      expect(() => apply(planOf(), bind("bind", "d", "other"))).toThrow();
      vi.mocked(findPlanDecision).mockReturnValue(
        cast<never>({
          decision: { id: "d" },
        }),
      );
      expect(() => apply(planOf(), bind("unbind", "d", "input"))).toThrow();
    });
  });

  it("binds and unbinds the inputs of nodes that take them", () => {
    const script = {
      id: "s",
      type: "script",
      inputs: [],
      bindings: { a: 1, b: 2 },
    };
    const bound = apply(planOf([script]), bind("bind", "s", "c"));
    expect((bound.plan.nodes[0] as unknown as Item).bindings).toMatchObject({
      a: 1,
      b: 2,
      c: { kind: "source" },
    });
    const unbound = apply(planOf([script]), bind("unbind", "s", "a"));
    expect((unbound.plan.nodes[0] as unknown as Item).bindings).toEqual({
      b: 2,
    });
    expect(() => apply(planOf([script]), bind("unbind", "s", "zzz"))).toThrow();
  });

  it("accepts every input node type and an end without bindings", () => {
    vi.mocked(isPlanJumpOut).mockImplementation(
      (node) => cast<Item>(node).type === "jump",
    );
    const nodes = [
      { id: "j", type: "jump" },
      { id: "sig", type: "signal" },
      { id: "e", type: "end" },
      { id: "a", type: "agent" },
      { id: "g", type: "git_closeout" },
      { id: "l", type: "loop" },
    ];
    for (const node of nodes)
      expect(() =>
        apply(planOf(nodes), bind("bind", node.id, "x")),
      ).not.toThrow();
  });

  it("refuses a node that takes no inputs", () => {
    const plan = planOf([{ id: "p", type: "parameter" }]);
    expect(() => apply(plan, bind("bind", "p", "x"))).toThrow();
  });
});

describe("agents", () => {
  const configuration = (
    parameters: Item[] = [],
    directoryParameter: string | null = null,
  ): Item => ({ template: { parameters, directoryParameter } });

  it("adds a plain agent when the workspace does not offer it", () => {
    const result = apply(planOf(), added("agent"));
    expect(result.plan.nodes).toHaveLength(1);
    expect(result.plan.nodes[0]).toMatchObject({ agentId: "new" });
  });

  it("binds the defaults and the workspace through value nodes", () => {
    vi.mocked(copyPlanConfiguration).mockReturnValue(
      configuration(
        [
          { name: "count", defaultValue: { type: "number" } },
          { name: "text", defaultValue: { type: "text" } },
          { name: "dir" },
          { name: "skipped" },
        ],
        "dir",
      ) as never,
    );
    const result = apply(
      planOf(),
      added("agent", { agentId: "agent-1", bindings: {} }),
    );
    const [step, ...values] = result.plan.nodes as unknown as Item[];
    expect(values.map((node) => [node.name, node.format])).toEqual([
      ["count", "number"],
      ["text", "string"],
      ["dir", "string"],
    ]);
    expect(values[2].value).toEqual({
      type: "workspace",
      workspaceId: "workspace",
    });
    expect(Object.keys(step.bindings as object)).toEqual([
      "count",
      "text",
      "dir",
    ]);
    expect(values[1].y).toBe((values[0].y as number) + 160);
  });

  it("uses the configuration of the node itself", () => {
    const own = configuration([]);
    const result = apply(
      planOf(),
      added("agent", { agentId: "unknown", configuration: undefined }),
    );
    expect(copyPlanConfiguration).not.toHaveBeenCalled();
    expect(result.plan.nodes).toHaveLength(1);
    vi.mocked(readPlanNode).mockImplementation((raw) =>
      cast<never>({ ...(raw as Item), configuration: own }),
    );
    const withOwn = apply(planOf(), added("agent", { agentId: "unknown" }));
    expect(withOwn.plan.nodes[0]).toMatchObject({ configuration: own });
  });

  it("builds the configuration of a chosen model and patches it", () => {
    vi.mocked(selectedPlanModel).mockReturnValue("model" as never);
    vi.mocked(planConfigurationForModel).mockReturnValue(
      configuration([]) as never,
    );
    vi.mocked(patchPlanConfiguration).mockReturnValue(
      configuration([{ name: "patched" }]),
    );
    const result = apply(planOf(), added("agent", { configuration: { m: 1 } }));
    expect(planConfigurationForModel).toHaveBeenCalledWith("model");
    expect(patchPlanConfiguration).toHaveBeenCalled();
    expect(result.plan.nodes[0]).toMatchObject({
      configuration: { template: { parameters: [{ name: "patched" }] } },
    });
  });

  it("does not choose a model when the agent is named", () => {
    apply(planOf(), added("agent", { agentId: "agent-1", configuration: {} }));
    expect(selectedPlanModel).not.toHaveBeenCalled();
  });
});

describe("agent reassignment", () => {
  const agent = (overrides: Item = {}): Item => ({
    id: "a",
    type: "agent",
    agentId: "agent-1",
    personalAgentId: null,
    bindings: {},
    ...overrides,
  });

  it("copies the configuration of a new agent when the workspace offers it", () => {
    vi.mocked(copyPlanConfiguration).mockReturnValue(
      cast<never>({
        copied: true,
      }),
    );
    const result = apply(
      planOf([agent()]),
      update("a", { agentId: "agent-1-new" }),
      { agents: [{ id: "agent-1-new" }] as never },
    );
    expect(result.plan.nodes[0]).toMatchObject({
      configuration: { copied: true },
    });
  });

  it("drops the configuration of an agent the workspace does not offer", () => {
    const result = apply(
      planOf([agent({ configuration: { template: { parameters: [] } } })]),
      update("a", { agentId: "other" }),
    );
    expect(
      (result.plan.nodes[0] as unknown as Item).configuration,
    ).toBeUndefined();
  });

  it("follows a changed personal agent in the model profile", () => {
    const result = apply(
      planOf([agent({ configuration: { template: { parameters: [] } } })]),
      update("a", { personalAgentId: "mine" }),
    );
    expect(result.plan.nodes[0]).toMatchObject({
      configuration: { modelProfileId: "mine" },
    });
    const cleared = apply(
      planOf([
        agent({
          personalAgentId: "mine",
          configuration: { template: { parameters: [] } },
        }),
      ]),
      update("a", { personalAgentId: null }),
    );
    expect(cleared.plan.nodes[0]).toMatchObject({
      configuration: { modelProfileId: "" },
    });
  });

  it("keeps a changed personal agent without configuration", () => {
    const result = apply(
      planOf([agent()]),
      update("a", { personalAgentId: "mine" }),
    );
    expect(
      (result.plan.nodes[0] as unknown as Item).configuration,
    ).toBeUndefined();
  });

  it("patches the configuration of an agent only", () => {
    vi.mocked(patchPlanConfiguration).mockReturnValue({
      patched: true,
    });
    const result = apply(
      planOf([agent()]),
      update("a", { configuration: { m: 1 } }),
    );
    expect(result.plan.nodes[0]).toMatchObject({
      configuration: { patched: true },
    });
    vi.mocked(patchPlanConfiguration).mockClear();
    apply(
      planOf([{ id: "e", type: "end" }]),
      update("e", { configuration: { m: 1 } }),
    );
    expect(patchPlanConfiguration).not.toHaveBeenCalled();
  });
});
