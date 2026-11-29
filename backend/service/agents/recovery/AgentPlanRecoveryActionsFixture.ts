import { randomUUID } from "node:crypto";

import { vi } from "vitest";

import type { Mock, MockInstance } from "vitest";

import { AgentPlanRecoveryExecutionRepository } from "@/backend/database/repositories/agent/AgentPlanRecoveryExecutionRepository";
import { emptyAgentPlan } from "@/definition/AgentPlan";

import { AgentPlanRecoveryActions } from "./AgentPlanRecoveryActions";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type {
  AgentPlanRun,
  AgentPlanStepResult,
  AgentPlanView,
} from "@/definition/AgentPlan";
import type {
  AgentPlanCheckpoint,
  AgentPlanRecoveryResult,
} from "@/definition/AgentPlanRecovery";
import type { AgentPlanRunEngine } from "../AgentPlanRunEngine";
import type { AgentPlanRunJournal } from "../AgentPlanJournal";
import type { RecoveredRunStart } from "../AgentPlanRunStart";
import type { AgentPlanSnapshot } from "../AgentPlanSnapshot";
import type { RecoveryActionDependencies } from "./AgentPlanRecoveryActions";

/** A valid request digest. */
export const DIGEST = "a".repeat(64);

/** A step result in the given state, without a session or script. */
export function stepResult(
  id: string,
  status: AgentPlanStepResult["status"],
): AgentPlanStepResult {
  return {
    id,
    name: id,
    status,
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
  };
}

/** An ended run of the executor. */
export function runOf(overrides: Partial<AgentPlanRun> = {}): AgentPlanRun {
  return {
    id: randomUUID(),
    planId: randomUUID(),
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

/** The plan view of a run, with or without administrator rights. */
export function viewOf(
  run: AgentPlanRun,
  isAdministrator = false,
): AgentPlanView {
  return {
    ...emptyAgentPlan(),
    id: run.planId,
    ownerId: run.userId,
    projectId: randomUUID(),
    revision: 1,
    canEdit: true,
    projectName: "Fixture",
    github: null,
    rights: {
      canRead: true,
      canEdit: true,
      canRun: true,
      canManageTeams: false,
      canChangeOwner: false,
      canDelete: false,
      isAdministrator,
      isAdminAccess: isAdministrator,
    },
  };
}

/** A verified completion of the step. */
export function checkpointOf(
  stepId: string,
  runId: string,
): AgentPlanCheckpoint {
  return {
    schemaVersion: 1,
    runId,
    planId: randomUUID(),
    planRevision: 1,
    stepId,
    completedAt: "2026-01-01T00:00:01.000Z",
    snapshotDigest: DIGEST,
    workflow: { engine: "pages", runId: null },
    completedStepIds: [stepId],
    pendingStepIds: [],
    dependencies: [],
    inputs: [],
    configurationDigest: DIGEST,
    workspaceDigest: DIGEST,
    context: {
      groupId: null,
      agentId: null,
      agentRevision: null,
      connectionId: null,
      provider: null,
      model: null,
      workspaceIds: [],
    },
    dispatchedPromptDigest: null,
    result: {
      output: null,
      isOutputReduced: false,
      outputDigest: DIGEST,
      technical: { resultCode: 0, closeout: null },
      acceptance: null,
    },
    session: null,
    version: 7,
    runRevision: 1,
  };
}

/** A transaction double that is never queried. */
export const transaction: DatabaseTransaction = {
  execute: async () => {},
  query: async () => [],
};

/** A database that fails on every use. */
export function unreachableDatabase(): ConstructorParameters<
  typeof AgentPlanRecoveryExecutionRepository
>[0] {
  const fail = async (): Promise<never> => {
    throw new Error("Database is outside this test");
  };
  return { query: fail, transaction: fail };
}

/** What the recovery harness is built from. */
export interface HarnessOptions {
  readonly run?: AgentPlanRun;
  readonly snapshot?: unknown;
  readonly isAdministrator?: boolean;
  readonly latest?: AgentPlanRun | null;
  readonly isReserved?: boolean;
  readonly checkpoints?: readonly AgentPlanCheckpoint[];
  readonly dependencies?: Partial<RecoveryActionDependencies>;
  readonly resetLogical?: (
    runId: string,
    record: () => Promise<AgentPlanRun>,
  ) => Promise<void>;
}

type Executions = AgentPlanRecoveryExecutionRepository;

/** The journaling methods of the repository, observed. */
export interface ExecutionSpies {
  readonly source: MockInstance<Executions["source"]>;
  readonly list: MockInstance<Executions["list"]>;
  readonly continued: MockInstance<Executions["continued"]>;
  readonly replay: MockInstance<Executions["replay"]>;
  readonly record: MockInstance<Executions["record"]>;
  readonly recordReset: MockInstance<Executions["recordReset"]>;
  readonly settleStopped: MockInstance<Executions["settleStopped"]>;
  readonly releaseChecked: MockInstance<Executions["releaseChecked"]>;
}

type ResumeRequest = Parameters<AgentPlanRecoveryActions["resume"]>[0];
type RestartRequest = Parameters<AgentPlanRecoveryActions["restart"]>[0];
type ReleaseRequest = Parameters<AgentPlanRecoveryActions["release"]>[0];

/** The actions and the doubles a test reads. */
export interface RecoveryHarness {
  readonly actions: AgentPlanRecoveryActions;
  readonly run: AgentPlanRun;
  readonly plan: AgentPlanView;
  readonly dependencies: RecoveryActionDependencies;
  readonly spies: ExecutionSpies;
  readonly prepare: Mock<() => Promise<AgentPlanSnapshot>>;
  readonly startRecovered: Mock<AgentPlanRunEngine["startRecovered"]>;
  readonly append: Mock<() => Promise<void>>;
}

/** Actions with controlled doubles around every boundary. */
export function harness(options: HarnessOptions = {}): RecoveryHarness {
  const run = options.run ?? runOf();
  const plan = viewOf(run, options.isAdministrator);
  const snapshot = options.snapshot ?? { plan, steps: [] };
  const executions = new AgentPlanRecoveryExecutionRepository(
    unreachableDatabase(),
  );
  const spies = {
    source: vi
      .spyOn(executions, "source")
      .mockResolvedValue({ run, revision: 3, snapshot }),
    list: vi.spyOn(executions, "list").mockResolvedValue([]),
    continued: vi.spyOn(executions, "continued").mockResolvedValue(null),
    replay: vi.spyOn(executions, "replay").mockResolvedValue(null),
    record: vi
      .spyOn(executions, "record")
      .mockImplementation(async (...args) => args[1].result),
    recordReset: vi.spyOn(executions, "recordReset").mockResolvedValue(run),
    settleStopped: vi.spyOn(executions, "settleStopped").mockResolvedValue(run),
    releaseChecked: vi.spyOn(executions, "releaseChecked").mockResolvedValue(),
  };
  const prepare = vi.fn(async (): Promise<AgentPlanSnapshot> => ({
    plan,
    steps: [],
  }));
  const startRecovered = vi.fn(
    async (
      ...[, , , journal]: [
        string,
        AgentPlanSnapshot,
        RecoveredRunStart,
        AgentPlanRunJournal,
      ]
    ): Promise<AgentPlanRun> => {
      const created = runOf({ id: "new-run", status: "running" });
      await journal(transaction, created);
      return created;
    },
  );
  const engine = {
    startRecovered,
    isActive: vi.fn(() => false),
    ...(options.resetLogical ? { resetLogical: options.resetLogical } : {}),
  };
  const append = vi.fn(async () => {});
  const dependencies: RecoveryActionDependencies = {
    workspaceLocks: { release: vi.fn(async () => {}) },
    runs: { run: vi.fn(async () => run) },
    access: { require: vi.fn(async () => plan) },
    preparation: { prepare },
    engine,
    planRuns: {
      latest: vi.fn(async () => options.latest ?? run),
      hasReservation: vi.fn(async () => options.isReserved ?? false),
      release: vi.fn(),
    },
    executions,
    checkpoints: {
      list: vi.fn(async () => options.checkpoints ?? []),
      append,
    },
    ...options.dependencies,
  };
  return {
    actions: new AgentPlanRecoveryActions(dependencies),
    run,
    plan,
    dependencies,
    spies,
    prepare,
    startRecovered,
    append,
  };
}

/** A resume request of the run's executor. */
export function resumeRequest(
  run: AgentPlanRun,
  extra: Partial<ResumeRequest["command"]> & { automaticAttempt?: number } = {},
): ResumeRequest {
  const { automaticAttempt, ...command } = extra;
  return {
    userId: run.userId,
    runId: run.id,
    requestDigest: DIGEST,
    ...(automaticAttempt === undefined ? {} : { automaticAttempt }),
    command: {
      action: "resume" as const,
      idempotencyKey: "resume-key",
      confirmContinue: true as const,
      ...command,
    },
  };
}

/** A restart request of the run's executor. */
export function restartRequest(
  run: AgentPlanRun,
  reviewedStepIds?: readonly string[],
): RestartRequest {
  return {
    userId: run.userId,
    runId: run.id,
    requestDigest: DIGEST,
    command: {
      action: "restart" as const,
      idempotencyKey: "restart-key",
      confirmRepeat: true as const,
      ...(reviewedStepIds ? { reviewedStepIds } : {}),
    },
  };
}

/** A release request of the run's executor. */
export function releaseRequest(run: AgentPlanRun): ReleaseRequest {
  return {
    userId: run.userId,
    runId: run.id,
    requestDigest: DIGEST,
    command: { action: "release" as const, idempotencyKey: "release-key" },
  };
}

/** A started result that a replay returns. */
export const STARTED: AgentPlanRecoveryResult = {
  commandId: "c1",
  revision: 0,
  outcome: "started",
  runId: "earlier",
};
