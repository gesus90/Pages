import { randomUUID } from "node:crypto";

import { vi } from "vitest";

import { AgentPlanCheckpointRepository } from "@/backend/database/repositories/agent/AgentPlanCheckpointRepository";
import { AgentPlanRecoveryExecutionRepository } from "@/backend/database/repositories/agent/AgentPlanRecoveryExecutionRepository";
import { AgentPlanRecoveryRepository } from "@/backend/database/repositories/agent/AgentPlanRecoveryRepository";
import { emptyAgentPlan } from "@/definition/AgentPlan";
import { AgentPlanRecoveryService } from "./AgentPlanRecoveryService";

import type { AgentPlanRecoveryRecord } from "@/backend/database/repositories/agent/AgentPlanRecoveryRepository";
import type {
  AgentPlanRun,
  AgentPlanStepResult,
  AgentPlanView,
} from "@/definition/AgentPlan";
import type { AgentPlanRecoveryResult } from "@/definition/AgentPlanRecovery";
import type { ReadableRun } from "../diagnosis/AgentPlanRunTeamReader";
import type { RecoveryFacts } from "./AgentPlanRecoveryPlanning";

const RESULT: AgentPlanRecoveryResult = {
  commandId: "00000000-0000-4000-8000-000000000010",
  revision: 3,
  outcome: "started",
};

/** The stable result every controlled action answers. */
export function actionResult(): AgentPlanRecoveryResult {
  return RESULT;
}

/** A failed run of an executor with one failed step. */
export function failedRun(
  changes: Partial<AgentPlanRun> = {},
  step: Partial<AgentPlanStepResult> = {},
): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    planName: "Plan",
    planRevision: 1,
    userId: "executor",
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "failed",
    stopRequested: false,
    recovery: { state: "recoverable", requiresReconciliation: true },
    steps: [
      {
        id: "step",
        name: "Step",
        status: "failed",
        isBlocked: false,
        cancellation: "none",
        output: null,
        error: "provider_unavailable",
        ...step,
      },
    ],
    ...changes,
  };
}

/** The recovery record of a run, as the repository reads it. */
export function recordOf(
  run: AgentPlanRun,
  changes: Partial<AgentPlanRecoveryRecord> = {},
): AgentPlanRecoveryRecord {
  return {
    hasReservation: false,
    run,
    revision: 7,
    checkpoint: null,
    attempts: [],
    agentStepIds: ["step"],
    ...changes,
  };
}

/** A plan the executor may edit and run. */
export function planOf(changes: Partial<AgentPlanView> = {}): AgentPlanView {
  return {
    ...emptyAgentPlan(),
    id: "plan",
    ownerId: "executor",
    projectId: randomUUID(),
    revision: 2,
    canEdit: true,
    projectName: "Project",
    github: null,
    ...changes,
  };
}

/** The facts a controlled execution boundary answers with. */
export function factsOf(
  run: AgentPlanRun,
  changes: Partial<RecoveryFacts> = {},
): RecoveryFacts {
  return {
    run,
    isEngineActive: false,
    plan: planOf(),
    latest: run,
    isReserved: false,
    checkpoints: [],
    executions: [],
    agentStepIds: ["step"],
    groupIds: [],
    ...changes,
  };
}

/** A readable run as a team reader may see it. */
export function readableOf(
  run: AgentPlanRun,
  hiddenFields: readonly string[] = [],
): ReadableRun {
  return {
    run,
    startedBy: { id: run.userId, displayName: "Executor" },
    hiddenFields,
    hiddenSources: [],
  };
}

/** Refuses every use of a boundary no test may reach. */
export async function unavailable(): Promise<never> {
  throw new Error("Outside this test's boundary");
}

/** The execution repository over a database that no test may reach. */
export function unreachableExecutions(): AgentPlanRecoveryExecutionRepository {
  return new AgentPlanRecoveryExecutionRepository({
    query: unavailable,
    transaction: unavailable,
  });
}

/** The persistent repositories of one service composition, with controlled reads. */
export function repositories(record: AgentPlanRecoveryRecord): {
  readonly recovery: AgentPlanRecoveryRepository;
  readonly checkpoints: AgentPlanCheckpointRepository;
} {
  const recovery = new AgentPlanRecoveryRepository({
    transaction: unavailable,
  });
  vi.spyOn(recovery, "inspect").mockResolvedValue(record);
  vi.spyOn(recovery, "control").mockResolvedValue(RESULT);
  const checkpoints = new AgentPlanCheckpointRepository({
    query: unavailable,
  });
  vi.spyOn(checkpoints, "find").mockResolvedValue(null);
  return { recovery, checkpoints };
}

/** The execution boundary of a composition; every call outside the double is refused. */
export function executionBoundary(): NonNullable<
  ConstructorParameters<typeof AgentPlanRecoveryService>[0]["execution"]
> {
  return {
    workspaceLocks: { release: unavailable },
    access: { require: unavailable },
    preparation: { prepare: unavailable },
    engine: { startRecovered: unavailable },
    planRuns: {
      latest: unavailable,
      hasReservation: unavailable,
      release: unavailable,
    },
    executions: unreachableExecutions(),
  };
}

/** The service of an executor whose execution boundary is the controlled double. */
export function executingService(
  record: AgentPlanRecoveryRecord,
  options: {
    readonly run?: (userId: string, id: string) => Promise<AgentPlanRun>;
    readonly cleanupFailures?: ConstructorParameters<
      typeof AgentPlanRecoveryService
    >[0]["cleanupFailures"];
  } = {},
): AgentPlanRecoveryService {
  const { recovery, checkpoints } = repositories(record);
  return new AgentPlanRecoveryService({
    runs: {
      run: options.run ?? (async () => record.run),
      controlRun: async () => record.run,
    },
    recovery,
    checkpoints,
    cleanupFailures: options.cleanupFailures,
    execution: executionBoundary(),
  });
}
