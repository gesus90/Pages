import { emptyAgentPlan } from "@/definition/AgentPlan";

import type {
  AgentPlan,
  AgentPlanRun,
  AgentPlanStep,
  AgentPlanStepResult,
} from "@/definition/AgentPlan";
import type {
  AgentPlanScript,
  AgentPlanScriptRun,
} from "@/definition/AgentPlanScript";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type {
  AgentPlanLoopIteration,
  AgentPlanLoopRun,
  AgentPlanLoopSession,
} from "@/definition/AgentPlanLoopRun";
import type { AgentPlanStepExecution } from "@/definition/AgentPlanExecution";
import type { ResolvedAgentWorkspace } from "@/definition/AgentWorkspace";
import type { AgentPlanStepSnapshot } from "../AgentPlanSnapshot";

/** The time every fixture record starts, long before any test boot time. */
export const FIXTURE_START = "2026-01-01T00:00:00.000Z";

/** A waiting step with every required field and no recorded work. */
export function stepResult(
  overrides: Partial<AgentPlanStepResult> = {},
): AgentPlanStepResult {
  return {
    id: "step",
    name: "Step",
    status: "waiting",
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
    ...overrides,
  };
}

/** A failed run without any step or loop. */
export function runOf(overrides: Partial<AgentPlanRun> = {}): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    planName: "Plan",
    planRevision: 1,
    userId: "executor",
    startedAt: FIXTURE_START,
    status: "failed",
    stopRequested: false,
    steps: [],
    ...overrides,
  };
}

/** A session record of an ACP agent that started and ended without a problem. */
export function sessionRecord(
  overrides: Partial<AgentPlanSessionRecord> = {},
): AgentPlanSessionRecord {
  return {
    runner: "codex_cli",
    mode: "one_shot",
    instanceId: "instance",
    sessionId: "session",
    processId: null,
    startedAt: FIXTURE_START,
    turnEndedAt: null,
    endedAt: null,
    exit: null,
    closeout: "confirmed",
    leftoverProcesses: null,
    resultCode: null,
    requested: {
      runner: "codex_cli",
      connectionId: "connection",
      connectionName: "Connection",
      model: "model",
      reasoningEffort: null,
      options: null,
      unattended: "none",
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

/** The record of a local script process that started and ended cleanly. */
export function scriptRun(
  overrides: Partial<AgentPlanScriptRun> = {},
): AgentPlanScriptRun {
  return {
    attemptId: "attempt",
    instanceId: "instance",
    interpreterProfileId: "profile",
    directory: "/workspace",
    userId: "executor",
    uid: 1000,
    gid: 1000,
    processId: null,
    startedAt: FIXTURE_START,
    endedAt: null,
    exitCode: null,
    signal: null,
    failure: null,
    closeout: "confirmed",
    stdout: "printed",
    stderr: "",
    ...overrides,
  };
}

/** The execution record of a step that targets another host. */
export function remoteExecution(): AgentPlanStepExecution {
  return {
    schemaVersion: 1,
    planId: "plan",
    runId: "run",
    stepId: "step",
    attemptId: "00000000-0000-4000-8000-000000000001",
    planRevision: 1,
    target: {
      kind: "remote",
      connectionId: "00000000-0000-4000-8000-000000000002",
      connectionName: "Remote",
      connectionRevision: 1,
      workspaceId: "workspace",
      workspaceRevision: 1,
      workspaceName: "Workspace",
      path: "/workspace",
    },
    workspace: { id: "workspace", path: "/workspace", revision: 1 },
    modelAccess: {
      connectionId: null,
      connectionName: "Connection",
      provider: "codex_cli",
      model: "model",
      reasoningEffort: null,
    },
  };
}

/** One member session of a loop. */
export function loopSession(
  overrides: Partial<AgentPlanLoopSession> = {},
): AgentPlanLoopSession {
  return {
    nodeId: "member",
    key: "run/loop/member",
    policy: "reuse",
    state: "closed",
    createdInIteration: 1,
    turns: 1,
    instanceId: "instance",
    acpSessionId: null,
    nativeSessionId: null,
    closeout: "confirmed",
    ...overrides,
  };
}

/** One iteration of a loop that succeeded and holds the given member results. */
export function loopIteration(
  overrides: Partial<AgentPlanLoopIteration> = {},
): AgentPlanLoopIteration {
  return {
    id: "loop#1",
    number: 1,
    status: "succeeded",
    startedAt: FIXTURE_START,
    endedAt: null,
    nodes: [],
    condition: { state: "not_evaluated", reason: "disabled" },
    error: null,
    ...overrides,
  };
}

/** A succeeded loop that counted two iterations and owns no iteration yet. */
export function loopRun(
  overrides: Partial<AgentPlanLoopRun> = {},
): AgentPlanLoopRun {
  return {
    id: "loop",
    name: "Loop",
    status: "succeeded",
    count: {
      source: "stack",
      parameterId: null,
      effective: 2,
      mode: "expected",
    },
    sessionPolicy: "reuse",
    condition: null,
    iterations: [],
    sessions: [],
    completion: null,
    cleanup: "not_needed",
    startedAt: FIXTURE_START,
    endedAt: null,
    error: null,
    ...overrides,
  };
}

/** An agent node of a plan, with bindings given by the caller. */
export function planStep(
  overrides: Partial<AgentPlanStep> = {},
): AgentPlanStep {
  return {
    id: "step",
    type: "agent",
    x: 0,
    y: 0,
    agentId: "agent",
    personalAgentId: null,
    instruction: "",
    bindings: {},
    ...overrides,
  };
}

/** A script node of a plan, with bindings given by the caller. */
export function planScript(
  overrides: Partial<AgentPlanScript> = {},
): AgentPlanScript {
  return {
    id: "step",
    type: "script",
    x: 0,
    y: 0,
    name: "Script",
    interpreterProfileId: "profile",
    content: "",
    inputs: [],
    outputs: [],
    timeoutSeconds: 60,
    bindings: {},
    ...overrides,
  };
}

/** A resolved workspace with a fixed identity. */
export function workspace(id = "workspace"): ResolvedAgentWorkspace {
  return {
    id,
    path: `/workspaces/${id}`,
    directoryIdentity: "identity",
    revision: 1,
    projectId: "project",
    github: null,
  };
}

/** An empty saved plan that belongs to the executor. */
export function savedPlan(overrides: Partial<AgentPlan> = {}): AgentPlan {
  return {
    ...emptyAgentPlan(),
    id: "plan",
    ownerId: "executor",
    projectId: "project",
    revision: 1,
    workspaceId: "workspace",
    ...overrides,
  };
}

/** A resolved snapshot of an agent node with every required field. */
export function stepSnapshot(
  overrides: Partial<AgentPlanStepSnapshot> = {},
): AgentPlanStepSnapshot {
  return {
    step: planStep(),
    name: "Step",
    revision: 3,
    template: {
      markdown: "Do the work",
      parameters: [],
      directoryParameter: null,
    },
    provider: "codex_cli",
    model: "model",
    reasoningEffort: null,
    prepared: {
      parameters: {
        markdown: "Do the work",
        directory: null,
        values: {},
        wikiVersions: {},
        tickets: {},
        assetInputs: [],
      },
      workspace: workspace(),
      directory: null,
      references: [],
      wiki: {},
    },
    taskIds: [],
    taskVersions: {},
    ...overrides,
  };
}
