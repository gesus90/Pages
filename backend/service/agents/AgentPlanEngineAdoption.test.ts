import { beforeEach, expect, it, vi } from "vitest";

import { SerialQueue } from "@/backend/concurrency/SerialQueue";
import { LOCAL_RUNNER_CONNECTION_ID } from "@/backend/service/runner/LocalRunnerIdentity";

import { adoptLocalPlanRun } from "./AgentPlanEngineAdoption";

import type { LocalSessions } from "@/backend/agents/local/LocalSessions";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanNode } from "@/definition/AgentPlan";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { AgentDefinitionFiles } from "./AgentDefinitionFiles";
import type { EngineDependencies } from "./AgentPlanEngineDependencies";
import type { ActivePlanRun } from "./AgentPlanRunState";
import type { PlanSessionTurn } from "@/backend/agents/AgentPlanExecution";

const mocks = vi.hoisted(() => ({
  restoreClaims: vi.fn(),
  suspendedOpenCode: vi.fn(),
  pause: vi.fn(),
  bindBranch: vi.fn(),
  restoreInstruction: vi.fn(),
  adoptedView: vi.fn(),
  withSession: vi.fn(),
  reconcile: vi.fn(),
  setCodexPaused: vi.fn(),
  suspendedCodex: vi.fn(),
  usesCodexPause: vi.fn(),
}));

vi.mock("@/backend/service/runner/RunnerManagedRecovery", () => ({
  restoreManagedRunnerClaims: mocks.restoreClaims,
}));
vi.mock("./AgentPlanRunState", () => ({
  suspendedOpenCodeSessions: mocks.suspendedOpenCode,
}));
vi.mock("./AgentPlanPauseGate", () => ({
  planPauseGate: () => ({ pause: mocks.pause }),
}));
vi.mock("./branching/AgentPlanBranchPersistence", () => ({
  bindPlanBranchState: mocks.bindBranch,
}));
vi.mock("./AgentPlanInstructionControl", () => ({
  restorePlanInstruction: mocks.restoreInstruction,
}));
vi.mock("./AgentPlanAdoptedView", () => ({
  adoptedPlanView: mocks.adoptedView,
  withAdoptedSession: mocks.withSession,
  reconcileAdoptedRun: mocks.reconcile,
}));
vi.mock("./AgentPlanImmediatePause", () => ({
  setCodexRunPaused: mocks.setCodexPaused,
  suspendedCodexRun: mocks.suspendedCodex,
  usesImmediateCodexPause: mocks.usesCodexPause,
}));

function isRun(value: unknown): value is AgentPlanRun {
  return typeof value === "object" && value !== null;
}

function isLocalSessions(value: unknown): value is LocalSessions {
  return typeof value === "object" && value !== null;
}

function isFiles(value: unknown): value is AgentDefinitionFiles {
  return typeof value === "object" && value !== null;
}

function isRecord(value: unknown): value is AgentPlanSessionRecord {
  return typeof value === "object" && value !== null;
}

function runOf(
  extra: object = {},
  steps: readonly object[] = [],
): AgentPlanRun {
  const value: unknown = {
    id: "run",
    planId: "plan",
    planName: "Plan",
    planRevision: 1,
    userId: "user",
    startedAt: "2026-01-01T00:00:00Z",
    status: "running",
    stopRequested: false,
    steps: steps.map((step) => ({
      name: "n",
      isBlocked: false,
      cancellation: "none",
      output: null,
      error: null,
      ...step,
    })),
    ...extra,
  };
  if (!isRun(value)) throw new Error("fixture");
  return value;
}

function localSessions(
  hasRun: boolean,
  unresolved: readonly string[],
): LocalSessions {
  const value: unknown = {
    hasRun: () => hasRun,
    unverified: () => new Set(unresolved),
  };
  if (!isLocalSessions(value)) throw new Error("fixture");
  return value;
}

const snapshotValue = {
  plan: {
    id: "plan",
    nodes: [
      { id: "s1", type: "agent" },
      { id: "j", type: "jump", direction: "out", workspace: "shared" },
      { id: "j2", type: "jump", direction: "out", workspace: "own" },
    ],
    edges: [],
  },
  steps: [{ step: { agentId: "agent-1" } }],
};

const update = vi.fn(async () => {});
const snapshot = vi.fn();
const engineState = vi.fn();
const restore = vi.fn();
const hold = vi.fn();
const pauseRun = vi.fn();
const start =
  vi.fn<(a: ActivePlanRun, n: AgentPlanNode, c: AbortController) => void>();
const track = vi.fn<(a: ActivePlanRun, p: Promise<void>) => void>();
const pump = vi.fn(async () => {});
const instruction = vi.fn(async (): Promise<PlanSessionTurn> =>
  Promise.reject(new Error("unused")),
);

interface Setup {
  readonly localSessions?: LocalSessions;
  readonly withSnapshot?: boolean;
  readonly withFiles?: boolean;
  readonly withRestore?: boolean;
}

function contextOf(
  active: Map<string, ActivePlanRun>,
  setup: Setup = {},
): Parameters<typeof adoptLocalPlanRun>[1] {
  const files: unknown = { hold };
  const dependencies: EngineDependencies = {
    runs: {
      insert: vi.fn(),
      create: vi.fn(),
      update,
      find: vi.fn(),
      snapshot: setup.withSnapshot === false ? undefined : snapshot,
      engineState,
    },
    start: { control: vi.fn() },
    steps: {
      run: vi.fn(),
      closeGroups: vi.fn(),
      restore: setup.withRestore === false ? undefined : restore,
    },
    localSessions: setup.localSessions,
    files: setup.withFiles === false || !isFiles(files) ? undefined : files,
    resources: { pauseRun, resumeRun: vi.fn() },
  };
  return {
    dependencies,
    active,
    writes: new SerialQueue(),
    start,
    track,
    pump,
    instruction,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.restoreClaims.mockImplementation((run: AgentPlanRun) => run);
  mocks.suspendedOpenCode.mockReturnValue(new Map([["s1", "instance"]]));
  mocks.bindBranch.mockReturnValue(undefined);
  mocks.usesCodexPause.mockReturnValue(false);
  mocks.adoptedView.mockImplementation((run: AgentPlanRun) => run);
  mocks.reconcile.mockImplementation(async (run: AgentPlanRun) => run);
  mocks.withSession.mockImplementation((run: AgentPlanRun) => run);
  snapshot.mockResolvedValue(snapshotValue);
  hold.mockResolvedValue(vi.fn());
  engineState.mockResolvedValue(undefined);
});

const runningAgent = {
  id: "s1",
  status: "running",
  session: { instanceId: "i" },
};

it("reports an already adopted run without touching it", async () => {
  const active = new Map<string, ActivePlanRun>();
  const first = await adoptLocalPlanRun(
    runOf({}, [runningAgent]),
    contextOf(active, { localSessions: localSessions(true, []) }),
  );
  expect(first).toBe(true);
  expect(await adoptLocalPlanRun(runOf(), contextOf(active))).toBe(true);
  expect(snapshot).toHaveBeenCalledTimes(1);
});

it("refuses to adopt a run that has no live owner", async () => {
  const context = contextOf(new Map(), {
    localSessions: localSessions(false, []),
  });
  expect(await adoptLocalPlanRun(runOf({}, [runningAgent]), context)).toBe(
    false,
  );
  expect(
    await adoptLocalPlanRun(
      runOf({}, [runningAgent]),
      contextOf(new Map(), { withSnapshot: false }),
    ),
  ).toBe(false);
});

it("adopts a frontier made only of stored waits and remote work", async () => {
  const frontier = [
    { id: "s1", status: "succeeded" },
    { id: "a", status: "running", remote: {} },
    { id: "b", status: "running", jump: {} },
    { id: "c", status: "running", script: { closeout: "pending" } },
    { id: "loop", status: "running" },
    {
      id: "d",
      status: "running",
      execution: {
        target: { kind: "remote", connectionId: LOCAL_RUNNER_CONNECTION_ID },
      },
    },
  ];
  const run = runOf({ loops: [{ id: "loop", iterations: [] }] }, frontier);
  expect(await adoptLocalPlanRun(run, contextOf(new Map()))).toBe(true);
  for (const blocked of [
    { id: "x", status: "running", script: { closeout: "none" } },
    {
      id: "y",
      status: "running",
      execution: { target: { kind: "remote", connectionId: "other" } },
    },
    { id: "z", status: "running", execution: { target: { kind: "local" } } },
  ])
    expect(
      await adoptLocalPlanRun(runOf({}, [blocked]), contextOf(new Map())),
    ).toBe(false);
});

it("adopts a paused run even when nothing runs locally", async () => {
  expect(
    await adoptLocalPlanRun(
      runOf({ status: "paused" }, [runningAgent]),
      contextOf(new Map()),
    ),
  ).toBe(true);
});

it("checks the runner jobs of the running steps before adopting", async () => {
  const jobs = {
    runnerJobs: [{ id: "job" }],
    loops: [{ id: "loop", iterations: [] }],
  };
  const adoptable = [
    { id: "s1", status: "running", session: { runnerJob: {} } },
    { id: "a", status: "running", script: { runnerJob: {} } },
    { id: "b", status: "running", jump: {} },
    { id: "loop", status: "running" },
    { id: "done", status: "succeeded" },
  ];
  expect(
    await adoptLocalPlanRun(runOf(jobs, adoptable), contextOf(new Map())),
  ).toBe(true);
  expect(
    await adoptLocalPlanRun(
      runOf({ runnerJobs: [{ id: "job" }] }, [{ id: "s1", status: "running" }]),
      contextOf(new Map()),
    ),
  ).toBe(false);
});

it("fails when a runner-job run has no stored snapshot reader", async () => {
  const context = contextOf(new Map(), { withSnapshot: false });
  await expect(
    adoptLocalPlanRun(runOf({ runnerJobs: [{ id: "job" }] }), context),
  ).rejects.toThrow();
});

it("adopts a runner protocol run as it was stored", async () => {
  snapshot.mockResolvedValue({ ...snapshotValue, runnerProtocolVersion: 1 });
  const active = new Map<string, ActivePlanRun>();
  const previous = runOf({}, [runningAgent]);
  expect(
    await adoptLocalPlanRun(
      previous,
      contextOf(active, { localSessions: localSessions(true, ["i"]) }),
    ),
  ).toBe(true);
  const adopted = active.get("run");
  expect(adopted?.view).toBe(previous);
  expect(adopted?.hasPersistenceFailure).toBe(false);
  expect(mocks.adoptedView).not.toHaveBeenCalled();
});

it("reconciles local sessions and marks unverified owners as uncertain", async () => {
  const reconciled = runOf({ id: "run" }, [runningAgent]);
  mocks.adoptedView.mockReturnValue(reconciled);
  const active = new Map<string, ActivePlanRun>();
  await adoptLocalPlanRun(
    runOf({}, [runningAgent]),
    contextOf(active, { localSessions: localSessions(true, ["i"]) }),
  );
  expect(active.get("run")?.hasPersistenceFailure).toBe(true);
  expect(active.get("run")?.view).toBe(reconciled);
  const verified = new Map<string, ActivePlanRun>();
  await adoptLocalPlanRun(
    runOf({}, [runningAgent]),
    contextOf(verified, { localSessions: localSessions(true, []) }),
  );
  expect(verified.get("run")?.hasPersistenceFailure).toBe(false);
});

it("treats a step without a session as verified", async () => {
  const active = new Map<string, ActivePlanRun>();
  await adoptLocalPlanRun(
    runOf({}, [{ id: "s1", status: "running", remote: {} }]),
    contextOf(active, { localSessions: localSessions(true, ["i"]) }),
  );
  expect(active.get("run")?.hasPersistenceFailure).toBe(false);
});

it("restores a paused run, its sessions and instructions and pauses the resources", async () => {
  const saved = runOf({ status: "paused", saved: true }, []);
  mocks.withSession.mockReturnValue(saved);
  mocks.restoreInstruction.mockResolvedValue(undefined);
  restore.mockImplementation(
    async (unusedView, unusedSnapshot, save, hooks) => {
      const record: unknown = { instanceId: "i" };
      if (isRecord(record)) await save(record);
      hooks.instruction({ kind: "work" });
      hooks.trackInstruction("instance", Promise.resolve());
    },
  );
  const active = new Map<string, ActivePlanRun>();
  await adoptLocalPlanRun(
    runOf({ status: "paused" }, [runningAgent]),
    contextOf(active),
  );
  expect(mocks.pause).toHaveBeenCalledTimes(1);
  expect(pauseRun).toHaveBeenCalledWith("run");
  expect(active.get("run")?.view).toBe(saved);
  expect(update).toHaveBeenCalledTimes(2);
  expect(instruction).toHaveBeenCalledTimes(1);
  expect(track).toHaveBeenCalledTimes(1);
  expect(mocks.restoreInstruction).toHaveBeenCalledTimes(1);
  expect(active.get("run")?.suspended).toEqual(new Map([["s1", "instance"]]));
});

it("pauses a running Codex run immediately", async () => {
  mocks.usesCodexPause.mockReturnValue(true);
  const suspended = runOf({ status: "paused", codex: true });
  mocks.suspendedCodex.mockReturnValue(suspended);
  const active = new Map<string, ActivePlanRun>();
  await adoptLocalPlanRun(runOf({ status: "pausing" }, []), contextOf(active));
  expect(mocks.setCodexPaused).toHaveBeenCalledTimes(1);
  expect(active.get("run")?.view).toBe(suspended);
  mocks.setCodexPaused.mockClear();
  await adoptLocalPlanRun(
    runOf({ id: "other" }, [{ id: "s1", status: "running", remote: {} }]),
    contextOf(active),
  );
  expect(mocks.setCodexPaused).not.toHaveBeenCalled();
});

it("starts the running nodes again and aborts them when a stop was requested", async () => {
  const active = new Map<string, ActivePlanRun>();
  const steps = [
    { id: "s1", status: "running", remote: {} },
    { id: "j", status: "running", jump: {} },
    { id: "j2", status: "running", jump: {} },
    { id: "ghost", status: "running", remote: {} },
    { id: "idle", status: "waiting" },
  ];
  await adoptLocalPlanRun(
    runOf({ stopRequested: true }, steps),
    contextOf(active),
  );
  expect(start).toHaveBeenCalledTimes(3);
  const adopted = active.get("run");
  expect(adopted?.isHandingOver).toBe(false);
  expect(adopted?.dispatched).toEqual(new Set(["s1", "j", "j2"]));
  for (const [, , controller] of start.mock.calls)
    expect(controller.signal.aborted).toBe(true);
  expect(pauseRun).not.toHaveBeenCalled();
});

it("keeps the controllers of an unrequested stop running and hands the workspace over", async () => {
  const active = new Map<string, ActivePlanRun>();
  await adoptLocalPlanRun(
    runOf({}, [{ id: "j", status: "running", jump: {} }]),
    contextOf(active),
  );
  expect(active.get("run")?.isHandingOver).toBe(true);
  expect(start.mock.calls[0]?.[2].signal.aborted).toBe(false);
});

it("skips definition holds and restoration when the engine has none", async () => {
  const active = new Map<string, ActivePlanRun>();
  await adoptLocalPlanRun(
    runOf({}, [{ id: "s1", status: "running", remote: {} }]),
    contextOf(active, { withFiles: false, withRestore: false }),
  );
  expect(hold).not.toHaveBeenCalled();
  expect(active.get("run")?.releaseDefinition).toBeUndefined();
});
