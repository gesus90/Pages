import type {
  AgentPlanEdge,
  AgentPlanNode,
  AgentPlanStepResult,
} from "@/definition/AgentPlan";
import type { ActivePlanRun } from "../AgentPlanRunState";

/** One execution edge between two nodes of a test plan. */
export function flowEdge(from: string, to: string): AgentPlanEdge {
  return { from, to, fromPort: "flow-out", toPort: "flow-in" };
}

/** An edge that returns the text result of an agent to the event input of another. */
export function eventEdge(from: string, to: string): AgentPlanEdge {
  return {
    from,
    to,
    fromPort: "value-out",
    toPort: "event-in",
  };
}

/** An edge from one output port of a node to the flow input of another. */
export function portEdge(
  from: string,
  fromPort: string,
  to: string,
): AgentPlanEdge {
  return { from, to, fromPort, toPort: "flow-in" };
}

/** An edge that feeds the boolean result of an agent into a decision. */
export function conditionEdge(from: string, to: string): AgentPlanEdge {
  return {
    from,
    to,
    fromPort: "passed-out",
    toPort: "condition-in",
  };
}

/** A node of a test plan; only its id and type matter to the scheduler. */
export function node(
  id: string,
  type: string = "step",
  extra: Record<string, unknown> = {},
): AgentPlanNode {
  return { id, type, ...extra } as unknown as AgentPlanNode;
}

/** The result of a node in a test run; it waits unless told otherwise. */
export function step(
  id: string,
  extra: Partial<AgentPlanStepResult> = {},
): AgentPlanStepResult {
  return {
    id,
    name: id,
    status: "waiting",
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
    ...extra,
  };
}

/** A run of the scheduler over the nodes, edges and results given. */
export function activeRun(
  plan: {
    readonly nodes: readonly AgentPlanNode[];
    readonly edges: readonly AgentPlanEdge[];
  },
  steps: readonly AgentPlanStepResult[],
): ActivePlanRun {
  return {
    view: { steps: [...steps] },
    snapshot: { plan, steps: [], groups: [] },
    controllers: new Map(),
    dispatched: new Set(),
    executions: new Set(),
  } as unknown as ActivePlanRun;
}

/** The result of a node in the run, as the view holds it now. */
export function stepOf(
  active: ActivePlanRun,
  id: string,
): AgentPlanStepResult | undefined {
  return active.view.steps.find((entry) => entry.id === id);
}

/** A partial value standing in for a large record whose other fields a test never reads. */
export function stub<T>(value: object): T {
  return value as T;
}
