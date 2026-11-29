import { beforeEach, describe, expect, it, vi } from "vitest";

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

describe("RunnerPlanEventService.apply stop results", () => {
  const stopResult = (jobId = "job-1"): RunnerMessage =>
    cast<RunnerMessage>({
      type: "stop-result",
      jobId,
      cancellation: {},
    });

  async function applyStop(
    job: RunnerJob | undefined,
    message = stopResult(),
  ): Promise<Doubles> {
    const doubles = createService();
    await doubles.service.apply(TRANSACTION, CONNECTION, {
      previous: makeState(),
      state: makeState(job ? [job] : []),
      message,
    });
    return doubles;
  }

  it("projects a stopped managed job with its closeout", async () => {
    const job = makeJob({
      plan: BINDING,
      outcome: { output: "o", exitCode: 1, signal: "SIGTERM" },
    });

    const { repository } = await applyStop(job);

    expect(repository.apply).toHaveBeenCalledOnce();
    expect(mocks.project.mock.calls[0]?.[1]).toMatchObject({
      isDetached: false,
      result: {
        output: "o",
        closeout: "failed",
        exitCode: 1,
        signal: "SIGTERM",
        reason: "cancelled",
      },
    });
  });

  it("defaults the evidence of a stopped job without an outcome", async () => {
    const job = makeJob({ plan: BINDING });
    const message = cast<RunnerMessage>({
      type: "stop-result",
      jobId: "job-1",
      cancellation: { closeout: "confirmed" },
    });

    await applyStop(job, message);

    expect(cast<Plain>(mocks.project.mock.calls[0]?.[1]).result).toMatchObject({
      output: null,
      closeout: "confirmed",
      exitCode: null,
      signal: null,
    });
  });

  it("settles a stopped legacy job and ignores unknown or unbound ones", async () => {
    const legacy = await applyStop(makeJob());
    expect(mocks.stopped).toHaveBeenCalledOnce();
    expect(legacy.repository.apply).toHaveBeenCalledOnce();
    mocks.stopped.mockClear();
    const unknown = await applyStop(makeJob(), stopResult("other"));
    expect(unknown.repository.apply).not.toHaveBeenCalled();
    const unbound = await applyStop(makeJob({ plan: undefined }));
    expect(unbound.repository.apply).not.toHaveBeenCalled();
    expect(mocks.stopped).not.toHaveBeenCalled();
  });
});

describe("RunnerPlanEventService.apply events", () => {
  async function applyMessage(
    message: RunnerMessage,
    jobs: readonly RunnerJob[],
    previous = makeState(),
  ): Promise<Doubles> {
    const doubles = createService();
    await doubles.service.apply(TRANSACTION, CONNECTION, {
      previous,
      state: makeState(jobs),
      message,
    });
    return doubles;
  }

  it("records the receipt and history of an event", async () => {
    const message = makeEvent();

    const { repository, history } = await applyMessage(message, []);

    expect(repository.append).toHaveBeenCalledWith(TRANSACTION, CONNECTION, {
      event: message,
      digest: "digest",
    });
    expect(history.retain).toHaveBeenCalledWith(
      TRANSACTION,
      CONNECTION,
      message,
    );
  });

  it("stops after the receipt of a stale terminal event", async () => {
    mocks.stale.mockReturnValue(true);

    const { repository } = await applyMessage(makeEvent(), [makeJob()]);

    expect(repository.apply).not.toHaveBeenCalled();
  });

  it("skips jobs of other events, unbound jobs and unchanged statuses", async () => {
    const other = makeJob({ jobId: "job-2" });
    const first = await applyMessage(makeEvent(), [other]);
    expect(first.repository.apply).not.toHaveBeenCalled();
    const unbound = await applyMessage(cast<RunnerMessage>({ type: "state" }), [
      makeJob({ plan: undefined }),
    ]);
    expect(unbound.repository.apply).not.toHaveBeenCalled();
    const unchanged = await applyMessage(
      cast<RunnerMessage>({ type: "state" }),
      [makeJob()],
      makeState([makeJob()]),
    );
    expect(unchanged.repository.apply).not.toHaveBeenCalled();
  });

  it("projects changed jobs of a state message and logs failures as errors", async () => {
    const message = cast<RunnerMessage>({ type: "state" });
    const previous = makeState([makeJob({ status: "queued" })]);
    const job = makeJob({ status: "lost", plan: BINDING });

    const { repository } = await applyMessage(message, [job], previous);

    expect(mocks.emitRunLog).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "error",
        runId: "run-1",
        source: "runner",
        message: "Runner conn-1 reported job job-1 as lost",
      }),
    );
    expect(mocks.project.mock.calls[0]?.[1]).toMatchObject({
      result: undefined,
      isDetached: false,
    });
    expect(repository.apply.mock.calls[0]?.[3]).toBeUndefined();
  });

  it("projects a managed event result and skips live history of unversioned jobs", async () => {
    const result = { closeout: "confirmed" };
    const message = makeEvent({ result });
    const job = makeJob({ plan: BINDING, status: "failed" });

    const { repository } = await applyMessage(message, [job]);

    expect(mocks.emitRunLog.mock.calls[0]?.[0].level).toBe("error");
    expect(mocks.project.mock.calls[0]?.[1].result).toBe(result);
    expect(repository.apply.mock.calls[0]?.[3]).toBeUndefined();
  });
});

describe("RunnerPlanEventService.apply legacy jobs", () => {
  it("applies the event to the legacy projection and reserves live history", async () => {
    const message = makeEvent();
    const job = makeJob({ liveHistoryVersion: 1 });
    const doubles = createService();
    doubles.service.attachRunOwnership(() => false);

    await doubles.service.apply(TRANSACTION, CONNECTION, {
      previous: makeState(),
      state: makeState([job]),
      message,
    });

    expect(mocks.applyEvent).toHaveBeenCalledWith(
      { connectionId: CONNECTION, job, isDetached: true, event: message },
      { id: "run-1" },
      "snapshot",
    );
    expect(doubles.repository.apply.mock.calls[0]?.[3]).toEqual({
      stepId: "s1",
      events: [],
    });
    expect(mocks.emitRunLog.mock.calls[0]?.[0].level).toBe("info");
    expect(mocks.logEvent).not.toHaveBeenCalled();
  });

  it("reports facts of an already settled step", async () => {
    mocks.applyEvent.mockReturnValue({ run: "same", isSettled: true });
    const doubles = createService();

    await doubles.service.apply(TRANSACTION, CONNECTION, {
      previous: makeState(),
      state: makeState([makeJob()]),
      message: cast<RunnerMessage>({ type: "state" }),
    });

    expect(mocks.applyEvent.mock.calls[0]?.[0]).not.toHaveProperty("event");
    const logged = cast<Plain>(mocks.logEvent.mock.calls[0]?.[0]);
    expect(logged).toMatchObject({
      level: "warn",
      event: "runner.plan_event.settled_step",
    });
    expect(cast<Plain>(logged.metadata).connectionId).toBe(CONNECTION);
  });
});
