import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import {
  planContainedEdges,
  planEdgeBranch,
} from "@/definition/AgentPlanBranching";
import {
  connectPlanBranching,
  disconnectPlanEdge,
  setPlanDecisionCondition,
  setPlanDecisionInput,
} from "@/definition/AgentPlanBranchingEdit";
import { findPlanDecision } from "@/definition/AgentPlanDecisionEdit";
import { planConnectionIssues } from "@/definition/AgentPlanGraph";
import {
  connectPlanFlow,
  findPlanBindingTarget,
  replacePlanNode,
} from "@/definition/AgentPlanGroupEdit";
import { isPlanJumpOut, planPortType } from "@/definition/AgentPlanJump";
import { joinPlanStack } from "@/definition/AgentPlanStackEdit";

import { applyPlanPortConnection } from "./AgentPlanPortConnections";

vi.mock("@/definition/AgentPlanBranching", async (original) => ({
  ...(await original<object>()),
  planContainedEdges: vi.fn(),
  planEdgeBranch: vi.fn(),
}));
vi.mock("@/definition/AgentPlanBranchingEdit", () => ({
  connectPlanBranching: vi.fn(),
  disconnectPlanEdge: vi.fn(),
  setPlanDecisionCondition: vi.fn(),
  setPlanDecisionInput: vi.fn(),
}));
vi.mock("@/definition/AgentPlanDecisionEdit", () => ({
  findPlanDecision: vi.fn(),
}));
vi.mock("@/definition/AgentPlanGraph", () => ({
  planConnectionIssues: vi.fn(),
}));
vi.mock("@/definition/AgentPlanGroupEdit", () => ({
  connectPlanFlow: vi.fn(),
  findPlanBindingTarget: vi.fn(),
  replacePlanNode: vi.fn(),
}));
vi.mock("@/definition/AgentPlanJump", async (original) => ({
  ...(await original<object>()),
  isPlanJumpOut: vi.fn(),
  planPortType: vi.fn(),
}));
vi.mock("@/definition/AgentPlanStackEdit", () => ({ joinPlanStack: vi.fn() }));

function loose(value: unknown): never {
  return value as never;
}

function plan(...nodes: object[]): never {
  return loose({ nodes });
}

interface PortLink {
  readonly action: "connect" | "disconnect";
  readonly from: string;
  readonly to: string;
  readonly ports: { readonly fromPort: string; readonly toPort: string };
}

function connection(
  action: "connect" | "disconnect",
  fromPort: string,
  toPort: string,
): PortLink {
  return { action, from: "a", to: "b", ports: { fromPort, toPort } };
}

function apply(
  source: never,
  link: PortLink,
): ReturnType<typeof applyPlanPortConnection> {
  return applyPlanPortConnection(source, link, []);
}

function expectRefusal(action: () => unknown, reason: string): void {
  try {
    action();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(AgentOperationError);
    expect(JSON.stringify(error)).toContain(reason);
    return;
  }
  throw new Error("expected a refusal");
}

const changed = loose({ nodes: [], changed: true });

function holderPlan(bindings?: object): never {
  return plan({ id: "b", type: "agent", bindings }, { id: "a" });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(planEdgeBranch).mockReturnValue(null);
  vi.mocked(planContainedEdges).mockReturnValue([]);
  vi.mocked(planConnectionIssues).mockReturnValue([]);
  vi.mocked(replacePlanNode).mockReturnValue(changed);
});

describe("applyPlanPortConnection value connections", () => {
  beforeEach(() => {
    vi.mocked(planPortType).mockReturnValue("text");
  });

  it("binds a value port to a named input of a step", () => {
    const holder = { id: "b", type: "agent" };
    vi.mocked(findPlanBindingTarget).mockReturnValue(holder as never);
    const result = apply(
      holderPlan(),
      connection("connect", "entry:x", "input:in"),
    );
    expect(result).toBe(changed);
    expect(replacePlanNode).toHaveBeenCalledWith(expect.anything(), {
      ...holder,
      bindings: { in: { kind: "port", nodeId: "a", port: "entry:x" } },
    });
  });

  it("binds the payload of a signal, an end or a calling jump", () => {
    for (const node of [
      { id: "b", type: "signal" },
      { id: "b", type: "end" },
      { id: "b", type: "jump" },
    ]) {
      vi.mocked(isPlanJumpOut).mockImplementation(
        (entry) => (entry as { type?: string })?.type === "jump",
      );
      const result = apply(
        plan(node),
        connection("connect", "payload-out", "payload-in"),
      );
      expect(result).toBe(changed);
    }
    expect(replacePlanNode).toHaveBeenLastCalledWith(expect.anything(), {
      id: "b",
      type: "jump",
      bindings: {
        payload: { kind: "port", nodeId: "a", port: "payload-out" },
      },
    });
  });

  it("ignores groups, loops and nodes without inputs", () => {
    vi.mocked(isPlanJumpOut).mockReturnValue(false);
    for (const type of ["group", "loop"]) {
      vi.mocked(findPlanBindingTarget).mockReturnValue(loose({ type }));
      expectRefusal(
        () => apply(holderPlan(), connection("connect", "entry:x", "input:in")),
        "type",
      );
    }
    vi.mocked(findPlanBindingTarget).mockReturnValue(null);
    expectRefusal(
      () =>
        apply(
          plan({ id: "b", type: "agent" }),
          connection("connect", "entry:x", "input:in"),
        ),
      "type",
    );
  });

  it("ignores unknown source ports", () => {
    vi.mocked(planPortType).mockReturnValue(null);
    vi.mocked(findPlanBindingTarget).mockReturnValue(
      loose({
        type: "agent",
      }),
    );
    expectRefusal(
      () => apply(holderPlan(), connection("connect", "bogus", "input:in")),
      "type",
    );
  });
});

describe("applyPlanPortConnection value bindings", () => {
  beforeEach(() => {
    vi.mocked(planPortType).mockReturnValue("text");
  });

  it("refuses a filled input and checks new findings only", () => {
    vi.mocked(findPlanBindingTarget).mockReturnValue(
      loose({
        id: "b",
        type: "agent",
        bindings: { in: { kind: "text" } },
      }),
    );
    expectRefusal(
      () => apply(holderPlan(), connection("connect", "entry:x", "input:in")),
      "element_exists",
    );
  });

  it("refuses a connection that adds a finding", () => {
    vi.mocked(findPlanBindingTarget).mockReturnValue(
      loose({
        id: "b",
        type: "agent",
      }),
    );
    vi.mocked(planConnectionIssues)
      .mockReturnValueOnce([{ nodeId: null, port: null, reason: "start" }])
      .mockReturnValueOnce([
        { nodeId: null, port: null, reason: "start" },
        { nodeId: "b", port: "input:in", reason: "type" },
      ]);
    expectRefusal(
      () => apply(holderPlan(), connection("connect", "entry:x", "input:in")),
      "type",
    );
  });

  it("removes a matching binding and refuses another", () => {
    const matching = { kind: "port", nodeId: "a", port: "entry:x" };
    vi.mocked(findPlanBindingTarget).mockReturnValue(
      loose({
        id: "b",
        type: "agent",
        bindings: { in: matching, keep: { kind: "text" } },
      }),
    );
    expect(
      apply(holderPlan(), connection("disconnect", "entry:x", "input:in")),
    ).toBe(changed);
    expect(replacePlanNode).toHaveBeenCalledWith(expect.anything(), {
      id: "b",
      type: "agent",
      bindings: { keep: { kind: "text" } },
    });
    for (const current of [
      undefined,
      { kind: "text" },
      { ...matching, nodeId: "z" },
      { ...matching, port: "other" },
    ]) {
      vi.mocked(findPlanBindingTarget).mockReturnValue(
        loose({
          id: "b",
          type: "agent",
          bindings: current ? { in: current } : {},
        }),
      );
      expectRefusal(
        () =>
          apply(holderPlan(), connection("disconnect", "entry:x", "input:in")),
        "element_missing",
      );
    }
  });
});

describe("applyPlanPortConnection edges", () => {
  it("refuses an edge the plan already has and removes it on disconnect", () => {
    vi.mocked(planContainedEdges).mockReturnValue([
      { from: "x", to: "b", fromPort: "flow-out", toPort: "flow-in" },
      { from: "a", to: "x", fromPort: "flow-out", toPort: "flow-in" },
      { from: "a", to: "b", fromPort: "other", toPort: "flow-in" },
      { from: "a", to: "b", fromPort: "flow-out", toPort: "other" },
      { from: "a", to: "b", fromPort: "flow-out", toPort: "flow-in" },
    ] as never);
    expectRefusal(
      () => apply(plan(), connection("connect", "flow-out", "flow-in")),
      "element_exists",
    );
    vi.mocked(disconnectPlanEdge).mockReturnValue(changed);
    expect(apply(plan(), connection("disconnect", "flow-out", "flow-in"))).toBe(
      changed,
    );
  });

  it("refuses removing a missing edge", () => {
    expectRefusal(
      () => apply(plan(), connection("disconnect", "flow-out", "flow-in")),
      "element_missing",
    );
  });

  it("treats the bound decision input as an existing edge", () => {
    const decisionPlan = plan({ id: "a", type: "parameter" });
    for (const input of [
      { kind: "source", nodeId: "a" },
      { kind: "result", stepId: "a" },
    ]) {
      vi.mocked(findPlanDecision).mockReturnValue(
        loose({
          decision: { input },
        }),
      );
      vi.mocked(setPlanDecisionInput).mockReturnValue(changed);
      expect(
        apply(
          decisionPlan,
          connection("disconnect", "value-out", "condition-in"),
        ),
      ).toBe(changed);
      expect(setPlanDecisionInput).toHaveBeenLastCalledWith(
        decisionPlan,
        "b",
        null,
      );
    }
    expectRefusal(
      () =>
        apply(decisionPlan, connection("connect", "value-out", "condition-in")),
      "element_exists",
    );
  });

  it("does not read a decision input of another source or a decision without one", () => {
    vi.mocked(findPlanDecision).mockReturnValue(
      loose({
        decision: { input: { kind: "source", nodeId: "z" } },
      }),
    );
    expectRefusal(
      () =>
        apply(plan(), connection("disconnect", "value-out", "condition-in")),
      "element_missing",
    );
    vi.mocked(findPlanDecision).mockReturnValue(loose({ decision: {} }));
    expectRefusal(
      () =>
        apply(plan(), connection("disconnect", "value-out", "condition-in")),
      "element_missing",
    );
  });
});

describe("applyPlanPortConnection new edges", () => {
  it("connects a decision branch to a flow input", () => {
    vi.mocked(planEdgeBranch).mockReturnValue("true");
    vi.mocked(connectPlanBranching).mockReturnValue(changed);
    expect(apply(plan(), connection("connect", "true-out", "flow-in"))).toBe(
      changed,
    );
    expect(connectPlanBranching).toHaveBeenCalledWith(expect.anything(), {
      kind: "branch",
      from: "a",
      branch: "true",
      to: "b",
    });
  });

  it("sets the condition of a decision from a passed output", () => {
    vi.mocked(setPlanDecisionCondition).mockReturnValue(changed);
    expect(
      apply(plan(), connection("connect", "passed-out", "condition-in")),
    ).toBe(changed);
  });

  it("sets the data input of a decision", () => {
    vi.mocked(setPlanDecisionInput).mockReturnValue(changed);
    vi.mocked(findPlanDecision).mockReturnValueOnce(null);
    vi.mocked(findPlanDecision).mockReturnValueOnce(null);
    expectRefusal(
      () => apply(plan(), connection("connect", "value-out", "condition-in")),
      "type",
    );
    vi.mocked(findPlanDecision).mockReturnValue(loose({ decision: {} }));
    for (const type of ["parameter", "task", "agent"]) {
      apply(
        plan({ id: "a", type }),
        connection("connect", "value-out", "condition-in"),
      );
    }
    expect(setPlanDecisionInput).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      "b",
      { kind: "source", nodeId: "a" },
    );
    expect(setPlanDecisionInput).toHaveBeenNthCalledWith(
      3,
      expect.anything(),
      "b",
      { kind: "result", stepId: "a" },
    );
  });

  it("connects an event input", () => {
    vi.mocked(connectPlanBranching).mockReturnValue(changed);
    expect(apply(plan(), connection("connect", "value-out", "event-in"))).toBe(
      changed,
    );
  });

  it("joins a stack through a value output", () => {
    vi.mocked(joinPlanStack).mockReturnValueOnce(loose({ plan: changed }));
    expect(
      apply(
        plan({ id: "b", type: "stack" }),
        connection("connect", "value-out", "flow-in"),
      ),
    ).toBe(changed);
    vi.mocked(joinPlanStack).mockReturnValueOnce("refused" as never);
    expectRefusal(
      () =>
        apply(
          plan({ id: "b", type: "stack" }),
          connection("connect", "value-out", "flow-in"),
        ),
      "type",
    );
  });

  it("refuses ports that carry nothing", () => {
    expectRefusal(
      () => apply(plan(), connection("connect", "flow-out", "other-in")),
      "type",
    );
    expectRefusal(
      () => apply(plan(), connection("connect", "value-out", "flow-in")),
      "type",
    );
  });

  it("connects plain flow and reports its finding", () => {
    vi.mocked(connectPlanFlow).mockReturnValueOnce(changed);
    expect(apply(plan(), connection("connect", "flow-out", "flow-in"))).toBe(
      changed,
    );
    vi.mocked(connectPlanFlow).mockReturnValueOnce("cycle" as never);
    expectRefusal(
      () => apply(plan(), connection("connect", "flow-out", "flow-in")),
      "cycle",
    );
  });
});
