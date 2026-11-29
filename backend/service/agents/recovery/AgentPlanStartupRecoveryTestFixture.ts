import { vi } from "vitest";

import { AgentPlanStartupRecovery } from "./AgentPlanStartupRecovery";

import type { Mock } from "vitest";
import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";

/** The recorded writes and doubles of one startup recovery composition. */
export interface StartupHarness {
  readonly recovery: AgentPlanStartupRecovery;
  readonly interrupt: Mock<(run: AgentPlanRun) => Promise<void>>;
  readonly revoke: Mock<
    (runId: string, stepId: string | null) => Promise<number>
  >;
  readonly interrupted: AgentPlanRun[];
}

/** Optional doubles of a startup recovery composition. */
export interface StartupOptions {
  readonly unfinished: readonly AgentPlanRun[];
  readonly adopt?: (run: AgentPlanRun) => Promise<boolean>;
  readonly unverifiedLocal?: ReadonlySet<string>;
  readonly snapshot?: (runId: string) => Promise<unknown>;
  readonly withoutSessions?: boolean;
  readonly endSession?: (
    step: AgentPlanStepResult,
    startedAt: string,
  ) => Promise<AgentPlanStepResult>;
}

/** One waiting step; the fields are overridden per case. */
export function stepOf(
  id: string,
  changes: Partial<AgentPlanStepResult> = {},
): AgentPlanStepResult {
  return {
    id,
    name: id,
    status: "waiting",
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
    ...changes,
  };
}

/** One run of an executor that has not ended. */
export function runOf(
  id: string,
  changes: Partial<AgentPlanRun> = {},
): AgentPlanRun {
  return {
    id,
    planId: "plan",
    planName: "Plan",
    planRevision: 1,
    userId: "executor",
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "running",
    stopRequested: false,
    steps: [],
    ...changes,
  };
}

/** A session record of an agent node whose cleanup has the given state. */
export function sessionOf(
  instanceId: string,
  closeout: AgentPlanSessionRecord["closeout"],
): AgentPlanSessionRecord {
  return {
    runner: "api",
    mode: "interactive",
    instanceId,
    sessionId: null,
    processId: null,
    startedAt: null,
    turnEndedAt: null,
    endedAt: null,
    exit: null,
    closeout,
    leftoverProcesses: null,
    resultCode: null,
    requested: {
      runner: "api",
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
  };
}

/** A step bound to a remote target. */
export function remoteStep(
  id: string,
  changes: Partial<AgentPlanStepResult> = {},
): AgentPlanStepResult {
  return stepOf(id, {
    execution: {
      schemaVersion: 1,
      planId: "plan",
      runId: "run",
      stepId: id,
      attemptId: "00000000-0000-4000-8000-000000000001",
      planRevision: 1,
      target: {
        kind: "remote",
        connectionId: "connection",
        connectionRevision: 1,
        connectionName: "Connection",
        workspaceId: "workspace",
        workspaceRevision: 1,
        workspaceName: "Workspace",
        path: "/work",
      },
      workspace: { id: "workspace", path: "/work", revision: 1 },
      modelAccess: {
        connectionId: null,
        connectionName: "Connection",
        provider: "api",
        model: "model",
        reasoningEffort: null,
      },
    },
    ...changes,
  });
}

/** Builds the recovery with recording doubles around the given unfinished runs. */
export function startupHarness(options: StartupOptions): StartupHarness {
  const interrupted: AgentPlanRun[] = [];
  const interrupt = vi.fn(async (run: AgentPlanRun): Promise<void> => {
    interrupted.push(run);
  });
  const revoke = vi.fn<
    (runId: string, stepId: string | null) => Promise<number>
  >(async () => 0);
  const { snapshot } = options;
  const recovery = new AgentPlanStartupRecovery({
    adopt: options.adopt,
    unverifiedLocal: options.unverifiedLocal,
    runs: {
      unfinished: async () => options.unfinished,
      interrupt,
      ...(snapshot ? { snapshot: async (id: string) => snapshot(id) } : {}),
    },
    ...(options.withoutSessions ? {} : { sessions: { revoke } }),
    endSession: options.endSession,
  });
  return { recovery, interrupt, revoke, interrupted };
}
