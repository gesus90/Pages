import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { RunnerPlanEventService } from "./RunnerPlanEventService";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { RunnerPlanEventRepository } from "@/backend/database/repositories/runner/RunnerPlanEventRepository";
import type { AgentPlanAccess } from "@/backend/service/agents/AgentPlanAccess";
import type { AgentPlanRemoteTargets } from "@/backend/service/agents/AgentPlanRemoteTargets";
import type { AgentProfileService } from "@/backend/service/agents/AgentProfileService";
import type { AgentPlanRunRepository } from "@/backend/database/repositories/agent/AgentPlanRunRepository";
import type {
  RunnerJob,
  RunnerMessage,
  RunnerPlanBinding,
  RunnerReply,
  RunnerState,
} from "@/definition/RunnerProtocol";

const mocks = vi.hoisted(() => ({
  restore: vi.fn(),
  recoveryOptions: vi.fn(),
  project: vi.fn(),
  fence: vi.fn(),
  modelResources: vi.fn(),
  stale: vi.fn(),
  reconciled: vi.fn(),
  stopped: vi.fn(),
  applyEvent: vi.fn(),
  emitRunLog: vi.fn(),
  logEvent: vi.fn(),
}));

vi.mock("./RunnerHistoryRecovery", () => ({
  RunnerHistoryRecovery: class {
    public restore = mocks.restore;
    public constructor(history: unknown, options: unknown) {
      mocks.recoveryOptions(history, options);
    }
  },
}));
vi.mock("./RunnerManagedProjection", () => ({
  projectManagedRunnerJob: mocks.project,
}));
vi.mock("@/backend/agents/AgentPlanDispatchFence", () => ({
  requirePlanDispatchFence: mocks.fence,
}));
vi.mock("@/backend/service/agents/AgentPlanModel", () => ({
  requirePlanModelResources: mocks.modelResources,
}));
vi.mock("@/backend/agents/AgentPlanContentDigest", () => ({
  planContentDigest: () => "digest",
}));
vi.mock("./RunnerProtocol", () => ({
  isStaleTerminalRunnerEvent: mocks.stale,
  reconciledRunnerReply: mocks.reconciled,
}));
vi.mock("./RunnerStopState", () => ({ runnerStoppedRun: mocks.stopped }));
vi.mock("./RunnerPlanEvents", () => ({
  applyRunnerPlanEvent: mocks.applyEvent,
}));
vi.mock("@/backend/logging/RunLogSink", () => ({
  emitRunLog: mocks.emitRunLog,
}));
vi.mock("@/backend/logging/Logger", () => ({ logEvent: mocks.logEvent }));

type Plain = Record<string, unknown>;

const USER = "user-1";
const CONNECTION = "conn-1";
const TRANSACTION = cast<DatabaseTransaction>({ tx: true });
const BINDING: RunnerPlanBinding = cast({
  planId: "plan-1",
  runId: "run-1",
  stepId: "s1",
  attemptId: "a1",
  planRevision: 1,
  managed: true,
});

function cast<T>(value: unknown): T {
  return value as T;
}

type MockFunction = ReturnType<typeof vi.fn>;

interface RepositoryDouble {
  readonly history: Record<string, MockFunction>;
  readonly receipt: MockFunction;
  readonly append: MockFunction;
  readonly apply: MockFunction;
  readonly changeRun: MockFunction;
  readonly requireDispatchFence: MockFunction;
  readonly fenceStoppedRuns: MockFunction;
  readonly retireOrphanedJobs: MockFunction;
  readonly hasRun: MockFunction;
}

interface Doubles {
  readonly service: RunnerPlanEventService;
  readonly repository: RepositoryDouble;
  readonly history: Record<string, ReturnType<typeof vi.fn>>;
  readonly plans: { readonly require: ReturnType<typeof vi.fn> };
  readonly runs: Record<string, ReturnType<typeof vi.fn>>;
  readonly targets: { readonly list: ReturnType<typeof vi.fn> };
}

function createService(
  options: { readonly shouldRecoverHistory?: boolean } = {},
): Doubles {
  const history = {
    isPending: vi.fn(async () => false),
    pendingCount: vi.fn(async () => 5),
    prepare: vi.fn(async () => undefined),
    retain: vi.fn(async () => undefined),
    hasTarget: vi.fn(async () => true),
  };
  const repository = {
    history,
    receipt: vi.fn(async () => null),
    append: vi.fn(async () => undefined),
    apply: vi.fn(
      async (
        transaction: unknown,
        runId: string,
        callback: (run: unknown, snapshot: unknown) => unknown,
      ) => callback({ id: runId }, "snapshot"),
    ),
    changeRun: vi.fn(
      async (runId: string, callback: (run: unknown) => unknown) =>
        callback({ id: runId }),
    ),
    requireDispatchFence: vi.fn(async () => undefined),
    fenceStoppedRuns: vi.fn(async (state: unknown) => state),
    retireOrphanedJobs: vi.fn(async (state: unknown) => state),
    hasRun: vi.fn(async () => true),
  };
  const plans = { require: vi.fn() };
  const runs = { find: vi.fn(), resources: vi.fn(async () => "resources") };
  const targets = { list: vi.fn(async () => []) };
  const profiles = cast<AgentProfileService>({});
  const service = new RunnerPlanEventService(
    cast<RunnerPlanEventRepository>(repository),
    {
      plans: cast<AgentPlanAccess>(plans),
      profiles,
      runs: cast<AgentPlanRunRepository>(runs),
      targets: cast<AgentPlanRemoteTargets>(targets),
    },
    options,
  );
  return { service, repository, history, plans, runs, targets };
}

function makeJob(over: Plain = {}): RunnerJob {
  return cast<RunnerJob>({
    jobId: "job-1",
    sessionId: "sess-1",
    status: "running",
    plan: { ...BINDING, managed: false },
    ...over,
  });
}

function makeState(jobs: readonly RunnerJob[] = []): RunnerState {
  return cast<RunnerState>({ sessionId: "sess-1", sequence: 5, jobs });
}

function makeEvent(over: Plain = {}): RunnerMessage {
  return cast<RunnerMessage>({
    type: "event",
    eventId: "event-1",
    sessionId: "sess-1",
    sequence: 3,
    job: { jobId: "job-1" },
    ...over,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.stale.mockReturnValue(false);
  mocks.project.mockReturnValue("projected");
  mocks.stopped.mockReturnValue("stopped");
  mocks.reconciled.mockReturnValue({ type: "reconcile" });
  mocks.applyEvent.mockReturnValue({ run: "applied" });
});

describe("RunnerPlanEventService construction", () => {
  it("passes the recovery option on and counts every run as owned", async () => {
    const { service, repository } = createService({
      shouldRecoverHistory: false,
    });

    expect(mocks.recoveryOptions).toHaveBeenCalledWith(repository.history, {
      shouldRecover: false,
    });
    await service.expireStop(CONNECTION, makeJob());
    expect(mocks.stopped).toHaveBeenCalledWith(
      { id: "run-1" },
      expect.anything(),
      false,
      CONNECTION,
    );
  });

  it("lets the plan engine take over run ownership", async () => {
    const { service } = createService();
    service.attachRunOwnership(() => false);

    await service.expireStop(CONNECTION, makeJob());

    expect(mocks.stopped.mock.calls[0]?.[2]).toBe(true);
  });
});

describe("RunnerPlanEventService.authorizeBinding access", () => {
  const rejected = new AgentError("plan_access_denied");

  async function authorize(
    plan: Plain,
    run: Plain | null,
    binding: Plain = {},
  ): Promise<void> {
    const doubles = createService();
    doubles.plans.require.mockResolvedValue({
      projectId: "p",
      nodes: [],
      ...plan,
    });
    doubles.runs.find.mockResolvedValue(run);
    await doubles.service.authorizeBinding(
      USER,
      CONNECTION,
      cast<RunnerPlanBinding>({ ...BINDING, ...binding }),
    );
  }

  it("rejects missing rights, runs and foreign runs", async () => {
    const run = { id: "run-1", userId: USER, steps: [] };
    await expect(authorize({ canEdit: false }, run)).rejects.toThrow(rejected);
    await expect(authorize({ canEdit: true }, null)).rejects.toThrow(rejected);
    await expect(
      authorize({ canEdit: true }, { ...run, userId: "x" }),
    ).rejects.toThrow(rejected);
    await expect(
      authorize({ canEdit: false, rights: { canRun: true } }, run),
    ).resolves.toBeUndefined();
    expect(mocks.fence).toHaveBeenCalledTimes(1);
  });

  it("accepts a managed binding and validates its shared workspace", async () => {
    const run = { id: "run-1", userId: USER, steps: [] };
    const nodes = [
      { type: "agent", id: "swarm-1" },
      { type: "swarm", id: "swarm-1" },
    ];
    const changed = new AgentError("plan_context_changed");
    await expect(authorize({ canEdit: true }, run)).resolves.toBeUndefined();
    const shared = { sharedWorkspaceId: "swarm-1", ownerStepId: "swarm-1" };
    await expect(
      authorize({ canEdit: true, nodes }, run, shared),
    ).resolves.toBeUndefined();
    await expect(
      authorize({ canEdit: true, nodes }, run, { ...shared, ownerStepId: "x" }),
    ).rejects.toThrow(changed);
    await expect(
      authorize({ canEdit: true, nodes: [nodes[0]] }, run, shared),
    ).rejects.toThrow(changed);
  });
});

describe("RunnerPlanEventService.authorizeBinding remote steps", () => {
  const changed = new AgentError("plan_context_changed");
  const target = {
    kind: "remote",
    connectionId: CONNECTION,
    workspaceId: "w",
    workspaceRevision: 1,
    connectionRevision: 2,
    path: "/p",
  };
  const choice = {
    workspaceId: "w",
    workspaceRevision: 1,
    connectionId: CONNECTION,
    connectionRevision: 2,
    path: "/p",
  };

  async function authorize(
    step: Plain | undefined,
    choices: readonly Plain[] = [choice],
  ): Promise<Doubles> {
    const doubles = createService();
    doubles.plans.require.mockResolvedValue({ canEdit: true, projectId: "p" });
    doubles.runs.find.mockResolvedValue({
      id: "run-1",
      userId: USER,
      steps: [{ id: "other" }, ...(step ? [{ id: "s1", ...step }] : [])],
    });
    doubles.targets.list.mockResolvedValue(choices);
    await doubles.service.authorizeBinding(
      USER,
      CONNECTION,
      cast<RunnerPlanBinding>({ ...BINDING, managed: false }),
    );
    return doubles;
  }

  const execution = (over: Plain = {}): Plain => ({
    status: "running",
    execution: {
      attemptId: "a1",
      target,
      modelAccess: { provider: "claude", connectionId: "c" },
      ...over,
    },
  });

  it("rejects steps that do not match the dispatch", async () => {
    await expect(authorize(undefined)).rejects.toThrow(changed);
    await expect(authorize({ status: "running" })).rejects.toThrow(changed);
    await expect(
      authorize({ ...execution(), status: "failed" }),
    ).rejects.toThrow(changed);
    for (const over of [
      { attemptId: "x" },
      { target: { ...target, kind: "local" } },
      { target: { ...target, connectionId: "x" } },
    ])
      await expect(authorize(execution(over))).rejects.toThrow(changed);
  });

  it("rejects targets that are no longer offered", async () => {
    await expect(authorize(execution(), [])).rejects.toThrow(changed);
    const stale = [
      { ...choice, workspaceId: "x" },
      { ...choice, workspaceRevision: 9 },
      { ...choice, connectionId: "x" },
      { ...choice, connectionRevision: 9 },
      { ...choice, path: "/x" },
    ];
    await expect(authorize(execution(), stale)).rejects.toThrow(changed);
  });

  it("checks model resources only for model access", async () => {
    const doubles = await authorize(execution());
    expect(mocks.modelResources).toHaveBeenCalledWith(
      expect.anything(),
      USER,
      "resources",
    );
    expect(doubles.runs.resources).toHaveBeenCalledWith("run-1");
    mocks.modelResources.mockClear();
    await authorize(execution({ modelAccess: { provider: "script" } }));
    await authorize(
      execution({ modelAccess: { provider: "claude", connectionId: null } }),
    );
    expect(mocks.modelResources).not.toHaveBeenCalled();
  });
});

describe("RunnerPlanEventService dispatch and history", () => {
  it("binds a managed job in the dispatch transaction only", async () => {
    const { service, repository } = createService();
    const job = makeJob({ plan: BINDING });

    await service.bindManaged(TRANSACTION, CONNECTION, makeJob());
    expect(repository.apply).not.toHaveBeenCalled();
    await service.bindManaged(TRANSACTION, CONNECTION, job);

    expect(mocks.project).toHaveBeenCalledWith(
      { id: "run-1" },
      { connectionId: CONNECTION, job, isDetached: false },
    );
    expect(repository.apply).toHaveBeenCalledOnce();
  });

  it("delegates fences, pending counts and history custody", async () => {
    const { service, repository, history } = createService();
    const state = makeState();

    await service.requireDispatchFence(TRANSACTION, BINDING);
    await expect(service.fenceStoppedRuns(state)).resolves.toBe(state);
    await expect(service.historyPending("job-1")).resolves.toBe(5);
    await service.prepareHistory(makeEvent());
    await service.prepareHistory(cast<RunnerMessage>({ type: "stop-result" }));

    expect(repository.requireDispatchFence).toHaveBeenCalledWith(
      TRANSACTION,
      BINDING,
    );
    expect(history.prepare).toHaveBeenCalledTimes(1);
  });

  it("expires a stop only while its cancellation is unconfirmed", async () => {
    const { service, repository } = createService();

    await service.expireStop(CONNECTION, makeJob({ plan: undefined }));
    await service.expireStop(
      CONNECTION,
      makeJob({ cancellation: { closeout: "confirmed" } }),
    );
    expect(repository.changeRun).not.toHaveBeenCalled();
    await service.expireStop(
      CONNECTION,
      makeJob({ cancellation: { closeout: "failed" } }),
    );
    expect(repository.changeRun).toHaveBeenCalledOnce();
  });
});

describe("RunnerPlanEventService.replay", () => {
  const receipt = {
    connectionId: CONNECTION,
    sessionId: "sess-1",
    sequence: 3,
    digest: "digest",
  };

  async function replay(
    stored: Plain | null,
    message: RunnerMessage = makeEvent(),
  ): Promise<RunnerReply | null> {
    const { service, repository } = createService();
    repository.receipt.mockResolvedValue(stored);
    return service.replay(CONNECTION, makeState(), message);
  }

  it("ignores other messages and unknown events", async () => {
    expect(
      await replay(receipt, cast<RunnerMessage>({ type: "stop-result" })),
    ).toBeNull();
    expect(await replay(null)).toBeNull();
  });

  it("rejects a receipt that conflicts with the event", async () => {
    const conflicts: [Plain, Plain][] = [
      [{ connectionId: "x" }, {}],
      [{ sessionId: "x" }, {}],
      [{}, { sessionId: "other" }],
      [{ sequence: 1 }, {}],
      [{}, { sequence: 9 }],
      [{ digest: "x" }, {}],
    ];
    for (const [stored, message] of conflicts)
      await expect(
        replay({ ...receipt, ...stored }, makeEvent(message)),
      ).rejects.toThrow("Conflicting runner event");
  });

  it("answers with the reconciliation, a deferral or an acknowledgement", async () => {
    mocks.stale.mockReturnValueOnce(true);
    expect(await replay(receipt)).toEqual({ type: "reconcile" });
    const { service, repository, history } = createService();
    repository.receipt.mockResolvedValue(receipt);
    history.isPending.mockResolvedValueOnce(true);
    const expected = { version: 1, eventId: "event-1", sequence: 3 };
    expect(await service.replay(CONNECTION, makeState(), makeEvent())).toEqual({
      ...expected,
      type: "history-deferred",
    });
    expect(await service.replay(CONNECTION, makeState(), makeEvent())).toEqual({
      ...expected,
      type: "ack",
    });
  });
});

describe("RunnerPlanEventService.restoreHistory", () => {
  const reply = (type: string): RunnerReply => cast<RunnerReply>({ type });

  it("restores history without delaying stop results or reconciliation", async () => {
    const { service } = createService();
    const stop = cast<RunnerMessage>({ type: "stop-result" });

    expect(
      await service.restoreHistory(CONNECTION, stop, reply("ack")),
    ).toEqual(reply("ack"));
    const reconcile = reply("reconcile");
    expect(
      await service.restoreHistory(CONNECTION, makeEvent(), reconcile),
    ).toBe(reconcile);
    expect(mocks.restore).toHaveBeenCalledTimes(2);
  });

  it("defers pending events and downgrades stale deferrals", async () => {
    const { service, history } = createService();
    history.isPending.mockResolvedValueOnce(true);
    expect(
      await service.restoreHistory(CONNECTION, makeEvent(), reply("ack")),
    ).toEqual({
      version: 1,
      type: "history-deferred",
      eventId: "event-1",
      sequence: 3,
    });
    const deferred = { ...reply("history-deferred"), eventId: "event-1" };
    expect(
      await service.restoreHistory(CONNECTION, makeEvent(), deferred),
    ).toEqual({ ...deferred, type: "ack" });
    const other = cast<RunnerMessage>({ type: "heartbeat" });
    const passed = reply("ack");
    expect(await service.restoreHistory(CONNECTION, other, passed)).toBe(
      passed,
    );
  });
});
