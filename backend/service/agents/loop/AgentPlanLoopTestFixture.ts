import type {
  AgentPlanNode,
  AgentPlanStepResult,
} from "@/definition/AgentPlan";
import type { AgentPlanLoop } from "@/definition/AgentPlanLoop";
import type {
  AgentPlanLoopIteration,
  AgentPlanLoopRun,
} from "@/definition/AgentPlanLoopRun";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";

/** Builds a plan node from the few fields a test cares about. */
export function planNode(
  fields: { readonly id: string; readonly type: string } & Record<
    string,
    unknown
  >,
): AgentPlanNode {
  return fields as unknown as AgentPlanNode;
}

/** Builds a session record from the few fields a test cares about. */
export function sessionRecord(
  fields: Partial<AgentPlanSessionRecord>,
): AgentPlanSessionRecord {
  return {
    instanceId: "instance-1",
    sessionId: "acp-1",
    closeout: "pending",
    events: [],
    ...fields,
  } as unknown as AgentPlanSessionRecord;
}

/** A node result with defaults for everything a test does not set. */
export function nodeResult(
  fields: Partial<AgentPlanStepResult> & { readonly id: string },
): AgentPlanStepResult {
  return {
    name: fields.id,
    status: "succeeded",
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
    ...fields,
  };
}

/** An iteration with defaults for everything a test does not set. */
export function iterationOf(
  number: number,
  nodes: readonly AgentPlanStepResult[],
): AgentPlanLoopIteration {
  return {
    id: `loop-1#${number}`,
    number,
    status: "succeeded",
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: null,
    nodes,
    condition: { state: "not_evaluated", reason: "incomplete" },
    error: null,
  };
}

/** A running loop record with defaults for everything a test does not set. */
export function loopRecord(
  fields: Partial<AgentPlanLoopRun> = {},
): AgentPlanLoopRun {
  return {
    id: "loop-1",
    name: "Loop",
    status: "running",
    count: null,
    sessionPolicy: "reuse",
    condition: null,
    iterations: [],
    sessions: [],
    completion: null,
    cleanup: "not_needed",
    startedAt: null,
    endedAt: null,
    error: null,
    ...fields,
  };
}

/** A frozen loop with defaults for everything a test does not set. */
export function frozenLoop(fields: Partial<AgentPlanLoop> = {}): AgentPlanLoop {
  return {
    id: "loop-1",
    type: "loop",
    name: "Loop",
    x: 0,
    y: 0,
    steps: [],
    edges: [],
    runs: 3,
    runsSource: "value",
    bindings: {},
    countMode: "max",
    sessionPolicy: "reuse",
    condition: null,
    ...fields,
  };
}
