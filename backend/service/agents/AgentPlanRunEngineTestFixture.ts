import { vi } from "vitest";

import { captureLogContext, withLogContext } from "@/backend/logging/Logger";

import {
  drainPlanExecutions,
  shutdownPlanEngine,
} from "./AgentPlanEngineShutdown";
import { capturePlanExecution } from "./AgentPlanExecutionSnapshot";
import { planNodeOutcome } from "./AgentPlanNodeOutcome";
import { AgentPlanRunEngine } from "./AgentPlanRunEngine";
import { acquirePlanWriters } from "./AgentPlanRunLifecycle";
import { sharedAgentPlanRunObservers } from "./AgentPlanRunObservers";
import { canFinalize, canSchedule, readySteps } from "./AgentPlanRunState";
import { initialPlanRun, recoveredPlanRun } from "./AgentPlanRunStart";
import { unstartedChanges } from "./branching/AgentPlanBranchSettle";

import type { EngineDependencies } from "./AgentPlanRunEngine";

/** Types a loose test double as the collaborator a call expects. */
export function cast<Target>(value: unknown): Target {
  return value as Target;
}

const hoisted = vi.hoisted(() => ({
  starts: { run: vi.fn(), prepare: vi.fn(), reconcile: vi.fn() },
  startArguments: [] as Record<string, (...input: unknown[]) => unknown>[],
  commands: {
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    interrupt: vi.fn(),
  },
  commandArguments: [] as Record<string, (...input: unknown[]) => unknown>[],
  loopArguments: [] as unknown[][],
}));

export const engineSpies = hoisted;

vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: (origin: string, work: () => unknown) => work(),
}));
vi.mock("@/backend/logging/DatabaseLogMetrics", () => ({
  withDatabaseLogMetrics: (work: (metrics: unknown) => unknown) =>
    work({ finish: () => ({ queries: 1 }) }),
}));
vi.mock("@/backend/logging/Logger", () => ({
  captureLogContext: vi.fn(),
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
  logEvent: vi.fn(),
  withLogContext: vi.fn(),
}));
vi.mock("@/definition/AgentPlanRunState", () => ({
  isPlanWriterWaitActive: vi.fn(),
}));
vi.mock("./AgentPlanBlockerRules", () => ({ planNodeStop: vi.fn() }));
vi.mock("./AgentPlanContinuation", () => ({
  planWritingWorkspaces: () => ["workspace"],
}));
vi.mock("./AgentPlanDrain", () => ({ completePlanDrain: vi.fn() }));
vi.mock("./AgentPlanEngineAdoption", () => ({ adoptLocalPlanRun: vi.fn() }));
vi.mock("./AgentPlanEngineShutdown", () => ({
  drainPlanExecutions: vi.fn(),
  shutdownPlanEngine: vi.fn(),
}));
vi.mock("./AgentPlanEngineStarts", () => ({
  AgentPlanEngineStarts: class {
    public run = hoisted.starts.run;
    public prepare = hoisted.starts.prepare;
    public reconcile = hoisted.starts.reconcile;
    public constructor(
      input: Record<string, (...input: unknown[]) => unknown>,
    ) {
      hoisted.startArguments.push(input);
    }
  },
}));
vi.mock("./AgentPlanExecutionSnapshot", () => ({
  capturePlanExecution: vi.fn(),
}));
vi.mock("./AgentPlanExecutionTargets", () => ({
  hasRemotePlanTarget: vi.fn(),
}));
vi.mock("./AgentPlanGroupCloseout", () => ({ closeIdlePlanGroups: vi.fn() }));
vi.mock("./AgentPlanInstructionControl", () => ({
  runPlanInstruction: vi.fn(),
}));
vi.mock("./AgentPlanNodeOutcome", () => ({ planNodeOutcome: vi.fn() }));
vi.mock("./AgentPlanRunCommands", () => ({
  AgentPlanRunCommands: class {
    public stop = hoisted.commands.stop;
    public pause = hoisted.commands.pause;
    public resume = hoisted.commands.resume;
    public interrupt = hoisted.commands.interrupt;
    public constructor(
      input: Record<string, (...input: unknown[]) => unknown>,
    ) {
      hoisted.commandArguments.push(input);
    }
  },
}));
vi.mock("./AgentPlanRunLifecycle", () => ({
  acquirePlanWriters: vi.fn(),
  finalizeScheduledPlanRun: vi.fn(),
  retireActivePredecessor: vi.fn(),
}));
vi.mock("./AgentPlanRunObservers", () => ({
  sharedAgentPlanRunObservers: vi.fn(),
}));
vi.mock("./AgentPlanRunState", () => ({
  canFinalize: vi.fn(),
  canSchedule: vi.fn(),
  countRunningPlanRequests: vi.fn(),
  isRequestStep: vi.fn(),
  patchStep: vi.fn(),
  readySteps: vi.fn(),
  updateBlocked: vi.fn(),
}));
vi.mock("./AgentPlanRunSettle", () => ({ settlePlanRun: vi.fn() }));
vi.mock("./AgentPlanRunStart", () => ({
  initialPlanRun: vi.fn(),
  recoveredPlanRun: vi.fn(),
}));
vi.mock("./AgentPlanRunnerDetach", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  canDetachLocalRunnerRun: vi.fn(),
}));
vi.mock("./AgentPlanSessionPersistence", () => ({ savePlanSession: vi.fn() }));
vi.mock("./AgentPlanStartFailure", () => ({ settleFailedPlanStart: vi.fn() }));
vi.mock("./AgentPlanWorkDispatch", () => ({
  completedPlanWorkCheckpoint: vi.fn(),
}));
vi.mock("./branching/AgentPlanBranchPersistence", () => ({
  readPlanBranchState: vi.fn(),
}));
vi.mock("./branching/AgentPlanBranchSettle", () => ({
  isStaleStart: vi.fn(),
  settleEventPrompt: vi.fn(),
  settlePlanBranching: vi.fn(),
  startedStep: vi.fn(),
  unstartedChanges: vi.fn(),
}));
vi.mock("./loop/AgentPlanLoopRunner", () => ({
  AgentPlanLoopRunner: class {
    public constructor(...input: unknown[]) {
      hoisted.loopArguments.push(input);
    }
  },
}));
vi.mock("./resources/PlanResourceWait", () => ({
  persistPlanResourceWaits: vi.fn(),
}));

export type Mock = ReturnType<typeof vi.fn>;
export type Dictionary = Record<string, unknown>;

export const notifyStarted = vi.fn();

/** The collaborators of the engine, with the overrides a scenario needs. */
export function dependenciesOf(overrides: Dictionary = {}): Dictionary & {
  readonly runs: Record<string, Mock>;
} {
  return {
    runs: {
      prepareSnapshot: vi.fn().mockResolvedValue(undefined),
      insert: vi.fn().mockResolvedValue(undefined),
      create: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue(undefined),
      find: vi.fn().mockResolvedValue(null),
    },
    steps: "steps",
    scripts: "scripts",
    decisions: "decisions",
    ...overrides,
  };
}

/** A minimal frozen plan snapshot. */
export function snapshotOf(overrides: Dictionary = {}): Dictionary {
  return {
    plan: { projectId: "project" },
    steps: [{ step: { agentId: "agent" } }],
    ...overrides,
  };
}

/** A minimal stored view of a running plan run. */
export function viewOf(overrides: Dictionary = {}): Dictionary {
  return {
    id: "run",
    userId: "user",
    status: "running",
    stopRequested: false,
    steps: [],
    ...overrides,
  };
}

export const scenario: {
  dependencies: ReturnType<typeof dependenciesOf>;
  view: Dictionary;
  snapshot: Dictionary;
} = {
  dependencies: dependenciesOf(),
  view: viewOf(),
  snapshot: snapshotOf(),
};

/** Builds an engine on a fresh set of collaborators, kept in the scenario. */
export function engineOf(overrides: Dictionary = {}): AgentPlanRunEngine {
  scenario.dependencies = dependenciesOf(overrides);
  return new AgentPlanRunEngine(
    scenario.dependencies as unknown as EngineDependencies,
  );
}

/** The runs the engine drives, by identifier. */
export function activeRuns(
  engine: AgentPlanRunEngine,
): Map<string, Dictionary> {
  return Reflect.get(engine, "active") as Map<string, Dictionary>;
}

/** Starts a run through the launch pipeline of the engine. */
export async function startRun(
  engine: AgentPlanRunEngine,
  extra: Dictionary = {},
): Promise<Dictionary> {
  await engine.start(
    "user",
    scenario.snapshot as never,
    extra.recording as never,
    extra.journal as never,
  );
  return activeRuns(engine).get("run") as Dictionary;
}

/** Triggers one pass of the scheduler. */
export async function pump(engine: AgentPlanRunEngine): Promise<void> {
  await engine.stopProject("nothing");
}

/** Puts every mocked collaborator back to a neutral default. */
export function resetEngineMocks(): void {
  vi.resetAllMocks();
  hoisted.startArguments.length = 0;
  hoisted.commandArguments.length = 0;
  hoisted.loopArguments.length = 0;
  scenario.view = viewOf();
  scenario.snapshot = snapshotOf();
  vi.mocked(initialPlanRun).mockImplementation((() => scenario.view) as never);
  vi.mocked(recoveredPlanRun).mockImplementation(
    (() => scenario.view) as never,
  );
  vi.mocked(capturePlanExecution).mockImplementation(((
    run: unknown,
    shot: unknown,
  ) => ({ run, snapshot: shot })) as never);
  vi.mocked(captureLogContext).mockReturnValue(cast<never>({ request: "r" }));
  vi.mocked(withLogContext).mockImplementation(
    (context: unknown, work: () => unknown) => work(),
  );
  vi.mocked(sharedAgentPlanRunObservers).mockReturnValue(
    cast<never>({
      notifyStarted,
    }),
  );
  hoisted.starts.run.mockImplementation(
    async (run: unknown, shot: unknown, launch: (run: unknown) => unknown) =>
      launch(run),
  );
  vi.mocked(canSchedule).mockReturnValue(false);
  vi.mocked(canFinalize).mockReturnValue(false);
  vi.mocked(readySteps).mockReturnValue([]);
  vi.mocked(acquirePlanWriters).mockResolvedValue(true);
  vi.mocked(drainPlanExecutions).mockResolvedValue(true);
  vi.mocked(shutdownPlanEngine).mockResolvedValue(undefined);
  vi.mocked(planNodeOutcome).mockResolvedValue(
    cast<never>({
      status: "succeeded",
    }),
  );
  vi.mocked(unstartedChanges).mockImplementation(
    ((a: unknown, n: unknown, changes: unknown) => changes) as never,
  );
}
