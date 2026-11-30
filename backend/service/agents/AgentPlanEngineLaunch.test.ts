import { beforeEach, expect, it, vi } from "vitest";

import { SerialQueue } from "@/backend/concurrency/SerialQueue";

import { failPlanRunStart, launchPlanRun } from "./AgentPlanEngineLaunch";
import { readPlanSnapshot } from "./AgentPlanSnapshot";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanRunRepository } from "@/backend/database/repositories/agent/AgentPlanRunRepository";
import type { AgentPlanRunRecording } from "./AgentPlanRunRecording";
import type { AgentPlanSnapshot } from "./AgentPlanSnapshot";
import type { AgentDefinitionFiles } from "./AgentDefinitionFiles";
import type { AgentPlanRemoteExecution } from "./AgentPlanRemoteExecution";
import type { EngineDependencies } from "./AgentPlanEngineDependencies";
import type { ActivePlanRun } from "./AgentPlanRunState";
import type { PlanEngineLaunchHost } from "./AgentPlanEngineLaunch";

const mocks = vi.hoisted(() => ({
  capture: vi.fn(),
  hasRemote: vi.fn(),
  writing: vi.fn(),
  retire: vi.fn(),
  notifyStarted: vi.fn(),
  cancellation: vi.fn(),
  ended: vi.fn(),
  logEvent: vi.fn(),
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: (unusedOrigin: string, work: () => unknown) =>
    work(),
}));
vi.mock("@/backend/logging/Logger", () => ({
  captureLogContext: () => ({ requestId: "request" }),
  logCaughtError: mocks.logCaughtError,
  logDiagnostic: mocks.logDiagnostic,
  logEvent: mocks.logEvent,
  withLogContext: (unusedFacts: object, work: () => unknown) => work(),
}));
vi.mock("./AgentPlanExecutionSnapshot", () => ({
  capturePlanExecution: mocks.capture,
}));
vi.mock("./AgentPlanExecutionTargets", () => ({
  hasRemotePlanTarget: mocks.hasRemote,
}));
vi.mock("./AgentPlanContinuation", () => ({
  planWritingWorkspaces: mocks.writing,
}));
vi.mock("./AgentPlanRunLifecycle", () => ({
  retireActivePredecessor: mocks.retire,
}));
vi.mock("./AgentPlanRunObservers", () => ({
  sharedAgentPlanRunObservers: () => ({ notifyStarted: mocks.notifyStarted }),
}));
vi.mock("./AgentPlanRunState", () => ({
  endedPlanRun: mocks.ended,
  requestCancellation: mocks.cancellation,
}));

function isRun(value: unknown): value is AgentPlanRun {
  return typeof value === "object" && value !== null;
}

function runOf(extra: object = {}): AgentPlanRun {
  const value: unknown = {
    id: "run",
    planId: "plan",
    planName: "Plan",
    planRevision: 1,
    userId: "user",
    startedAt: "2026-01-01T00:00:00Z",
    status: "running",
    stopRequested: false,
    steps: [{ id: "s1", status: "waiting" }],
    ...extra,
  };
  if (!isRun(value)) throw new Error("fixture");
  return value;
}

function snapshotOf(steps: readonly object[] = []): AgentPlanSnapshot {
  return readPlanSnapshot({
    plan: { id: "plan", nodes: [], edges: [] },
    steps: steps.map((step) => ({ step: { agentId: "agent" }, ...step })),
  });
}

const insert = vi.fn(async () => {});
const create = vi.fn(async () => {});
const update = vi.fn<AgentPlanRunRepository["update"]>(async () => {});
const find = vi.fn();
const prepareSnapshot = vi.fn(async () => {});
const pump = vi.fn(async () => {});
const hold = vi.fn();

function isRemote(value: unknown): value is AgentPlanRemoteExecution {
  return typeof value === "object" && value !== null;
}

function isFiles(value: unknown): value is AgentDefinitionFiles {
  return typeof value === "object" && value !== null;
}

function hostOf(
  active: Map<string, ActivePlanRun>,
  options: {
    readonly files?: boolean;
    readonly remoteExecution?: boolean;
  } = {},
): PlanEngineLaunchHost {
  const files: unknown = { hold };
  const remoteExecution: unknown = {};
  const dependencies: EngineDependencies = {
    runs: { insert, create, update, find, prepareSnapshot },
    start: { control: vi.fn() },
    steps: { run: vi.fn(), closeGroups: vi.fn() },
    files: options.files === false || !isFiles(files) ? undefined : files,
    remoteExecution:
      options.remoteExecution === true && isRemote(remoteExecution)
        ? remoteExecution
        : undefined,
  };
  return { dependencies, active, writes: new SerialQueue(), pump };
}

function activeOf(extra: Partial<ActivePlanRun> = {}): ActivePlanRun {
  return {
    groupCloseout: "open",
    hasPersistenceFailure: false,
    dispatched: new Set(),
    controllers: new Map(),
    executions: new Set(),
    snapshot: snapshotOf(),
    view: runOf(),
    ...extra,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.hasRemote.mockReturnValue(false);
  mocks.writing.mockReturnValue(["workspace"]);
  mocks.retire.mockResolvedValue(undefined);
  mocks.capture.mockImplementation(
    (run: AgentPlanRun, snapshot: AgentPlanSnapshot) => ({
      run,
      snapshot,
    }),
  );
  mocks.ended.mockImplementation((run: AgentPlanRun, status: string) => ({
    ...run,
    status,
  }));
  hold.mockResolvedValue(vi.fn(async () => {}));
});

it("persists a run, retires its predecessor and registers it before scheduling", async () => {
  const active = new Map<string, ActivePlanRun>();
  const stored = runOf({ status: "succeeded" });
  find.mockResolvedValue(stored);
  const result = await launchPlanRun(hostOf(active), runOf(), snapshotOf(), {
    journal: undefined,
  });
  expect(result).toBe(stored);
  expect(create).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    ["workspace"],
    undefined,
  );
  expect(prepareSnapshot).toHaveBeenCalledTimes(1);
  expect(mocks.notifyStarted).toHaveBeenCalledTimes(1);
  expect(mocks.retire).toHaveBeenCalledTimes(1);
  expect(active.get("run")?.groupCloseout).toBe("open");
  expect(pump).toHaveBeenCalledTimes(1);
});

function isTransaction(value: unknown): value is DatabaseTransaction {
  return typeof value === "object" && value !== null;
}

it("records the run through a recording and falls back to the launched view", async () => {
  const active = new Map<string, ActivePlanRun>();
  find.mockResolvedValue(undefined);
  const transaction: unknown = {};
  const recording: AgentPlanRunRecording = async (work) => {
    if (isTransaction(transaction)) await work(transaction);
  };
  const result = await launchPlanRun(hostOf(active), runOf(), snapshotOf(), {
    recording,
  });
  expect(insert).toHaveBeenCalledWith(
    transaction,
    expect.anything(),
    expect.anything(),
    ["workspace"],
  );
  expect(create).not.toHaveBeenCalled();
  expect(result.id).toBe("run");
});

it("refuses a remote plan without a remote dispatcher", async () => {
  mocks.hasRemote.mockReturnValue(true);
  await expect(
    launchPlanRun(hostOf(new Map()), runOf(), snapshotOf(), {}),
  ).rejects.toMatchObject({ code: "plan_remote_unavailable" });
  await expect(
    launchPlanRun(
      hostOf(new Map()),
      runOf(),
      snapshotOf([{ remoteTarget: { kind: "remote" } }]),
      {},
    ),
  ).rejects.toMatchObject({ code: "plan_remote_unavailable" });
  mocks.hasRemote.mockReturnValue(false);
  await expect(
    launchPlanRun(
      hostOf(new Map()),
      runOf(),
      snapshotOf([{ remoteTarget: { kind: "remote" } }]),
      {},
    ),
  ).rejects.toMatchObject({ code: "plan_remote_unavailable" });
  find.mockResolvedValue(undefined);
  await expect(
    launchPlanRun(
      hostOf(new Map(), { remoteExecution: true }),
      runOf(),
      snapshotOf([{ remoteTarget: { kind: "remote" } }]),
      {},
    ),
  ).resolves.toMatchObject({ id: "run" });
});

it("releases the definition hold when the run cannot be stored", async () => {
  const release = vi.fn(async () => {});
  hold.mockResolvedValue(release);
  const failure = new Error("insert");
  create.mockRejectedValueOnce(failure);
  const active = new Map<string, ActivePlanRun>();
  await expect(
    launchPlanRun(hostOf(active), runOf(), snapshotOf(), {}),
  ).rejects.toBe(failure);
  expect(release).toHaveBeenCalledTimes(1);
  expect(active.size).toBe(0);
  create.mockRejectedValueOnce(failure);
  await expect(
    launchPlanRun(hostOf(active, { files: false }), runOf(), snapshotOf(), {}),
  ).rejects.toBe(failure);
});

it("finalizes a run whose first scheduling pass failed", async () => {
  const failure = new Error("pump");
  pump.mockRejectedValueOnce(failure);
  const release = vi.fn(async () => {});
  hold.mockResolvedValue(release);
  const active = new Map<string, ActivePlanRun>();
  await expect(
    launchPlanRun(hostOf(active), runOf(), snapshotOf(), {}),
  ).rejects.toBe(failure);
  expect(mocks.cancellation).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
  expect(active.size).toBe(0);
  expect(update).toHaveBeenCalledTimes(1);
  const [saved] = update.mock.calls[0] ?? [];
  expect(saved).toMatchObject({
    status: "failed",
    steps: [{ status: "cancelled", cancellation: "not_started" }],
  });
});

it("does nothing for a run that is no longer active", async () => {
  await failPlanRunStart(hostOf(new Map()), "gone");
  expect(mocks.cancellation).not.toHaveBeenCalled();
});

it("waits for running executions and the final pump instead of closing a started run", async () => {
  const controller = new AbortController();
  const entry = activeOf({
    controllers: new Map([["s1", controller]]),
    executions: new Set([Promise.resolve()]),
  });
  await failPlanRunStart(hostOf(new Map([["run", entry]])), "run");
  expect(controller.signal.aborted).toBe(true);
  expect(pump).toHaveBeenCalledTimes(1);
  expect(update).not.toHaveBeenCalled();
});

it("logs a pump failure while a started run is drained", async () => {
  pump.mockRejectedValueOnce(new Error("pump"));
  const entry = activeOf({
    view: runOf({ steps: [{ id: "s1", status: "running", session: {} }] }),
  });
  await failPlanRunStart(hostOf(new Map([["run", entry]])), "run");
  expect(mocks.logDiagnostic).toHaveBeenCalledTimes(1);
  expect(update).not.toHaveBeenCalled();
});

it("recognizes a session inside a loop iteration", async () => {
  const entry = activeOf({
    view: runOf({
      loops: [
        {
          id: "loop",
          iterations: [
            { nodes: [{ id: "n" }] },
            { nodes: [{ id: "m", session: {} }] },
          ],
        },
      ],
    }),
  });
  await failPlanRunStart(hostOf(new Map([["run", entry]])), "run");
  expect(pump).toHaveBeenCalledTimes(1);
  const quiet = activeOf({
    view: runOf({
      loops: [{ id: "loop", iterations: [{ nodes: [{ id: "n" }] }] }],
    }),
  });
  await failPlanRunStart(hostOf(new Map([["run", quiet]])), "run");
  expect(pump).toHaveBeenCalledTimes(1);
});

it("logs a failed run that could not be stored and keeps it out of the engine", async () => {
  update.mockRejectedValueOnce(new Error("update"));
  const active = new Map([["run", activeOf()]]);
  await failPlanRunStart(hostOf(active), "run");
  expect(active.size).toBe(0);
  expect(mocks.logDiagnostic).toHaveBeenCalledTimes(1);
});
