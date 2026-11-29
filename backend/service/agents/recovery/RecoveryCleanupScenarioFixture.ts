import { emptyAgentPlan } from "@/definition/AgentPlan";

import type {
  AgentPlanRun,
  AgentPlanStepResult,
  AgentPlanView,
} from "@/definition/AgentPlan";
import type {
  AgentPlanLoopIteration,
  AgentPlanLoopRun,
  AgentPlanLoopSession,
} from "@/definition/AgentPlanLoopRun";
import type { AgentPlanScriptRun } from "@/definition/AgentPlanScript";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { AgentPlanStepExecution } from "@/definition/AgentPlanExecution";

/** A run of the user "executor" in the given state, without steps. */
export function scenarioRun(
  overrides: Partial<AgentPlanRun> = {},
): AgentPlanRun {
  return {
    id: "run-1",
    planId: "plan-1",
    planName: "Fixture",
    planRevision: 1,
    userId: "executor",
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "failed",
    stopRequested: false,
    steps: [],
    ...overrides,
  };
}

/** A plan the user "owner" owns. */
export function scenarioPlan(
  overrides: Partial<AgentPlanView> = {},
): AgentPlanView {
  return {
    ...emptyAgentPlan(),
    id: "plan-1",
    ownerId: "owner",
    projectId: "project-1",
    revision: 1,
    canEdit: true,
    projectName: "Fixture",
    github: null,
    ...overrides,
  };
}

/** A failed step result; overrides set the state under test. */
export function scenarioStep(
  id: string,
  overrides: Partial<AgentPlanStepResult> = {},
): AgentPlanStepResult {
  return {
    id,
    name: id,
    status: "failed",
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
    ...overrides,
  };
}

/** A local session of a native runner that has not closed out. */
export function scenarioSession(
  instanceId: string,
  overrides: Partial<AgentPlanSessionRecord> = {},
): AgentPlanSessionRecord {
  return {
    runner: "codex_cli",
    mode: "interactive",
    instanceId,
    sessionId: null,
    processId: null,
    startedAt: null,
    turnEndedAt: null,
    endedAt: null,
    exit: null,
    closeout: "pending",
    leftoverProcesses: null,
    resultCode: null,
    requested: {
      runner: "codex_cli",
      connectionId: "c",
      connectionName: "c",
      model: "m",
      reasoningEffort: null,
      options: null,
      unattended: "yes",
      mcp: false,
      directory: null,
    },
    effective: null,
    definition: null,
    contract: null,
    acceptance: null,
    events: [],
    ...overrides,
  };
}

/** A local script process that has not closed out. */
export function scenarioScript(
  instanceId: string,
  overrides: Partial<AgentPlanScriptRun> = {},
): AgentPlanScriptRun {
  return {
    attemptId: "attempt-1",
    instanceId,
    interpreterProfileId: "profile",
    directory: "/work",
    userId: "executor",
    uid: 1000,
    gid: 1000,
    processId: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: null,
    exitCode: null,
    signal: null,
    failure: null,
    closeout: "pending",
    stdout: null,
    stderr: "",
    ...overrides,
  };
}

/** The execution record of a step that ran on the given target. */
export function scenarioExecution(
  target: AgentPlanStepExecution["target"],
  provider = "codex_cli",
): AgentPlanStepExecution {
  return {
    schemaVersion: 1,
    planId: "plan-1",
    runId: "run-1",
    stepId: "step",
    attemptId: "00000000-0000-4000-8000-000000000001",
    planRevision: 1,
    target,
    workspace: { id: "workspace", path: "/work", revision: 1 },
    modelAccess: {
      connectionId: null,
      connectionName: "c",
      provider,
      model: "m",
      reasoningEffort: null,
    },
  };
}

/** One iteration of a loop; the members are the given results. */
export function scenarioIteration(
  number: number,
  status: AgentPlanLoopIteration["status"],
  nodes: readonly AgentPlanStepResult[],
): AgentPlanLoopIteration {
  return {
    id: `loop#${number}`,
    number,
    status,
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:01:00.000Z",
    nodes,
    condition: { state: "not_evaluated", reason: "disabled" },
    error: "failed",
  };
}

/** The retained session of one loop member. */
export function scenarioLoopSession(
  instanceId: string | null,
  overrides: Partial<AgentPlanLoopSession> = {},
): AgentPlanLoopSession {
  return {
    nodeId: "member",
    key: "run-1/loop/member",
    policy: "reuse",
    state: "open",
    createdInIteration: 1,
    turns: 1,
    instanceId,
    acpSessionId: null,
    nativeSessionId: null,
    closeout: "pending",
    ...overrides,
  };
}

/** A loop that resolved its count of two iterations. */
export function scenarioLoop(
  id: string,
  iterations: readonly AgentPlanLoopIteration[],
  overrides: Partial<AgentPlanLoopRun> = {},
): AgentPlanLoopRun {
  return {
    id,
    name: id,
    status: "failed",
    count: { source: "value", parameterId: null, effective: 2, mode: "max" },
    sessionPolicy: "reuse",
    condition: null,
    iterations,
    sessions: [],
    completion: "count_reached",
    cleanup: "pending",
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:02:00.000Z",
    error: "failed",
    ...overrides,
  };
}
