import { beforeEach, describe, expect, it, vi } from "vitest";

import { RunnerService } from "./RunnerService";

import type { RunnerCancellation } from "./RunnerCancellation";
import type { RunnerIdentityService } from "./RunnerIdentityService";
import type { RunnerJobQueue } from "./RunnerJobQueue";
import type {
  RunnerStore,
  RunnerConnectionAccess,
} from "./RunnerServiceSupport";
import type { RunnerPlanEventService } from "./RunnerPlanEventService";
import type { RunnerRecord } from "@/backend/database/repositories/runner/RunnerRepository";
import type { RemoteConnectionView } from "@/definition/RemoteConnection";
import type { RunnerMessage, RunnerReply } from "@/definition/RunnerProtocol";
import type { RunnerExecution } from "@/definition/RunnerExecution";
import type { RunnerJob, RunnerPlanBinding } from "@/definition/RunnerProtocol";

const mocks = vi.hoisted(() => {
  const captured: {
    identity?: ConstructorParameters<typeof RunnerIdentityService>[0];
    cancellation?: ConstructorParameters<typeof RunnerCancellation>[0];
    queue?: ConstructorParameters<typeof RunnerJobQueue>[0];
  } = {};
  return {
    captured,
    identity: { authorize: vi.fn(), authenticate: vi.fn(), forget: vi.fn() },
    cancellation: { request: vi.fn(), replay: vi.fn() },
    queue: { enqueue: vi.fn(), enqueueRetry: vi.fn() },
    queuedPause: { request: vi.fn(), deliver: vi.fn() },
    executionPause: { request: vi.fn(), deliver: vi.fn() },
    observation: {
      configure: vi.fn(),
      attach: vi.fn(),
      detach: vi.fn(),
      observe: vi.fn(),
    },
    parse: vi.fn(),
    checkpoint: vi.fn(),
    remember: vi.fn(),
    provision: vi.fn(),
    tools: vi.fn(),
    view: vi.fn(),
    output: vi.fn(),
    progress: vi.fn(),
    planProgress: vi.fn(),
    availability: vi.fn(),
    isCurrent: vi.fn(),
    compatible: vi.fn(),
  };
});

vi.mock("./LocalRunnerIdentity", () => ({
  LOCAL_RUNNER_CONNECTION_ID: "local",
  provisionLocalRunner: mocks.provision,
}));
vi.mock("./RunnerIdentityService", () => ({
  RunnerIdentityService: class {
    public authorize = mocks.identity.authorize;
    public authenticate = mocks.identity.authenticate;
    public forget = mocks.identity.forget;
    public constructor(
      options: ConstructorParameters<typeof RunnerIdentityService>[0],
    ) {
      mocks.captured.identity = options;
    }
  },
}));
vi.mock("./RunnerCancellation", () => ({
  RunnerCancellation: class {
    public request = mocks.cancellation.request;
    public replay = mocks.cancellation.replay;
    public constructor(
      options: ConstructorParameters<typeof RunnerCancellation>[0],
    ) {
      mocks.captured.cancellation = options;
    }
  },
}));
vi.mock("./RunnerJobQueue", () => ({
  RunnerJobQueue: class {
    public enqueue = mocks.queue.enqueue;
    public enqueueRetry = mocks.queue.enqueueRetry;
    public constructor(
      options: ConstructorParameters<typeof RunnerJobQueue>[0],
    ) {
      mocks.captured.queue = options;
    }
  },
}));
vi.mock("./RunnerQueuedPause", () => ({
  RunnerQueuedPause: class {
    public request = mocks.queuedPause.request;
    public constructor(
      repository: unknown,
      writes: unknown,
      deliver: (connectionId: string, reply: RunnerReply) => void,
    ) {
      mocks.queuedPause.deliver.mockImplementation(deliver);
    }
  },
}));
vi.mock("./RunnerExecutionPause", () => ({
  RunnerExecutionPause: class {
    public request = mocks.executionPause.request;
    public constructor(
      repository: unknown,
      writes: unknown,
      deliver: (connectionId: string, reply: RunnerReply) => void,
    ) {
      mocks.executionPause.deliver.mockImplementation(deliver);
    }
  },
}));
vi.mock("./RunnerObservation", () => ({
  RunnerObservation: class {
    public configure = mocks.observation.configure;
    public attach = mocks.observation.attach;
    public detach = mocks.observation.detach;
    public observe = mocks.observation.observe;
  },
}));
vi.mock("./RunnerMessageIntake", () => ({
  parseRunnerMessage: mocks.parse,
}));
vi.mock("./RunnerMessageCheckpoint", () => ({
  checkpointRunnerMessage: mocks.checkpoint,
}));
vi.mock("./RunnerReconcileCapabilities", () => ({
  rememberReconcileCapabilities: mocks.remember,
}));
vi.mock("./RunnerConnectionFacts", () => ({
  runnerTools: mocks.tools,
  runnerConnectionView: mocks.view,
}));
vi.mock("./RunnerOutputCapabilities", () => ({
  requireRunnerOutputExecutor: mocks.output,
}));
vi.mock("./RunnerServiceSupport", () => ({
  readRunnerProgress: mocks.progress,
  readRunnerPlanProgress: mocks.planProgress,
  readRunnerAvailability: mocks.availability,
}));
vi.mock("./RunnerCatalog", () => ({
  isRunnerCatalogCurrent: mocks.isCurrent,
  compatibleRunnerCatalog: mocks.compatible,
}));
vi.mock("./RunnerProtocol", () => ({
  runnerWireState: (state: unknown) => ({ wire: state }),
}));

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

function record(
  overrides: Partial<RunnerRecord> = {},
  state: Record<string, unknown> = {},
): RunnerRecord {
  return {
    connectionId: "c1",
    runnerId: "runner",
    tokenHash: "hash",
    connectionRevision: 1,
    state: { sessionId: SESSION_ID, jobs: [], ...state },
    ...overrides,
  } as unknown as RunnerRecord;
}

function job(overrides: Partial<RunnerJob> = {}): RunnerJob {
  return {
    jobId: "job-1",
    sessionId: SESSION_ID,
    status: "queued",
    ...overrides,
  };
}

interface Harness {
  readonly service: RunnerService;
  readonly repository: {
    readonly find: ReturnType<typeof vi.fn>;
    readonly remove: ReturnType<typeof vi.fn>;
    readonly reconnected: ReturnType<typeof vi.fn> | undefined;
  };
  readonly connections: {
    readonly scope: ReturnType<typeof vi.fn>;
    readonly scopeForRunner: ReturnType<typeof vi.fn>;
    readonly requireUsable: ReturnType<typeof vi.fn>;
  };
  readonly events: {
    readonly expireStop: ReturnType<typeof vi.fn>;
    readonly restoreHistory: ReturnType<typeof vi.fn>;
    readonly historyPending: ReturnType<typeof vi.fn>;
    readonly attachRunOwnership: ReturnType<typeof vi.fn>;
  };
}

function connectionView(overrides: object = {}): RemoteConnectionView {
  return { id: "c1", ...overrides } as unknown as RemoteConnectionView;
}

function build(
  options: { hasEvents?: boolean; hasReconnected?: boolean } = {},
): Harness {
  const repository = {
    find: vi.fn(async (): Promise<RunnerRecord | null> => null),
    remove: vi.fn(async () => undefined),
    reconnected:
      options.hasReconnected === false ? undefined : vi.fn(async () => {}),
  };
  const connections = {
    scope: vi.fn(async () => ({ canManage: true, connections: [] })),
    scopeForRunner: vi.fn(async () => 1),
    requireUsable: vi.fn(async () => ({ revision: 1 })),
  };
  const events = {
    expireStop: vi.fn(async () => {}),
    restoreHistory: vi.fn(
      (connectionId: string, message: unknown, reply: unknown) => reply,
    ),
    historyPending: vi.fn(async () => 4),
    attachRunOwnership: vi.fn(),
  };
  const service = new RunnerService(
    repository as unknown as RunnerStore,
    connections as unknown as RunnerConnectionAccess,
    options.hasEvents === false
      ? undefined
      : (events as unknown as RunnerPlanEventService),
  );
  return { service, repository, connections, events };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  mocks.captured.identity = undefined;
  mocks.captured.cancellation = undefined;
  mocks.captured.queue = undefined;
  mocks.parse.mockImplementation(
    (connectionId: string, input: unknown) => input,
  );
  mocks.checkpoint.mockResolvedValue({
    state: { jobs: [] },
    reply: { version: 1, type: "heartbeat", sessionId: SESSION_ID },
  });
  mocks.compatible.mockImplementation((catalog: unknown) => catalog);
  mocks.isCurrent.mockReturnValue(true);
});

function sentMessage(overrides: object = {}): RunnerMessage {
  return {
    version: 1,
    type: "heartbeat",
    sessionId: SESSION_ID,
    ...overrides,
  } as unknown as RunnerMessage;
}

function reconcileMessage(overrides: object = {}): RunnerMessage {
  return sentMessage({ type: "reconcile", ...overrides });
}

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("fixture missing");
  return value;
}

function replyOf(type: string): RunnerReply {
  return { version: 1, type } as unknown as RunnerReply;
}

function attached(harness: Harness, connectionId = "c1"): RunnerReply[] {
  const replies: RunnerReply[] = [];
  harness.service.attach(connectionId, (reply) => replies.push(reply));
  return replies;
}

const plan = { planId: "plan" } as unknown as RunnerPlanBinding;
const execution = { program: { kind: "cli" } } as unknown as RunnerExecution;

function announcing(names: readonly string[], pagesVersion = 3): void {
  mocks.remember.mockImplementation(
    (
      sets: Record<string, Set<string> | Map<string, unknown>> & {
        hostFeatures: { remember: (id: string, message: unknown) => void };
      },
      connectionId: string,
      message: unknown,
    ) => {
      sets.hostFeatures.remember(connectionId, message);
      for (const name of names) {
        const target = sets[name];
        if (target instanceof Set) target.add(connectionId);
        else
          target?.set(
            connectionId,
            name === "pagesExecutors" ? pagesVersion : [name],
          );
      }
    },
  );
}

describe("constructor wiring of identity and cancellation", () => {
  it("hands the identity service the setup and revision checks", async () => {
    const harness = build();
    const identity = required(mocks.captured.identity);

    await expect(identity.requireSetup("user", "c1")).rejects.toThrow(
      "Stable SSH connection without runner required",
    );
    await expect(identity.requireRevision(record())).resolves.toBeUndefined();
    harness.connections.scopeForRunner.mockResolvedValue(2);
    await expect(identity.requireRevision(record())).rejects.toThrow(
      "Runner connection revoked or changed",
    );
  });

  it("delivers cancellations over the attached channel", () => {
    const harness = build();
    const replies = attached(harness);

    required(mocks.captured.cancellation).deliver("c1", replyOf("cancel"));

    expect(replies).toEqual([replyOf("cancel")]);
  });

  it("expires a stop through the plan events when they exist", async () => {
    const withEvents = build();
    const stopped = job();

    await required(mocks.captured.cancellation).expire("c1", stopped);
    expect(withEvents.events.expireStop).toHaveBeenCalledWith("c1", stopped);

    build({ hasEvents: false });
    await expect(
      required(mocks.captured.cancellation).expire("c1", stopped),
    ).resolves.toBeUndefined();
  });
});

describe("constructor wiring of the job queue", () => {
  it("checks usability of remote and local connections", async () => {
    const harness = build();
    const queue = required(mocks.captured.queue);

    await expect(queue.requireUsable("user", "c1")).resolves.toEqual({
      revision: 1,
    });
    expect(harness.connections.requireUsable).toHaveBeenCalledWith(
      "user",
      "c1",
    );
    await expect(queue.requireUsable("user", "local")).rejects.toThrow(
      "Local runner not installed",
    );
    vi.stubEnv("PAGES_LOCAL_RUNNER_CONFIG", "/config");
    await expect(queue.requireUsable("user", "local")).resolves.toEqual({
      revision: 1,
    });
    await expect(queue.requireRevision(record())).resolves.toBeUndefined();
  });

  it("passes the live capabilities of a connection to the output check", async () => {
    const harness = build();
    harness.repository.find.mockResolvedValue(record());
    announcing([
      "communicationExecutors",
      "liveExecutors",
      "exactPayloadExecutors",
    ]);
    const queue = required(mocks.captured.queue);
    const target = record({}, { executionLeaseVersion: 1, runnerVersion: "9" });

    queue.checkOutput(target, undefined);
    expect(mocks.output).toHaveBeenLastCalledWith({
      execution: undefined,
      executionLeaseVersion: 1,
      isOnline: false,
      hasCommunication: false,
      hasExactPayload: false,
      hasOutputJournal: false,
      hasLiveHistory: false,
      runnerVersion: "9",
    });

    await harness.service.receive(
      "c1",
      reconcileMessage({ outputJournalVersion: 2 }),
    );
    queue.checkOutput(target, undefined);
    expect(mocks.output).toHaveBeenLastCalledWith(
      expect.objectContaining({
        isOnline: true,
        hasCommunication: true,
        hasExactPayload: true,
        hasOutputJournal: true,
        hasLiveHistory: true,
      }),
    );
    expect(queue.hasLiveHistory("c1")).toBe(true);
    expect(queue.hasLiveHistory("other")).toBe(false);
  });

  it("dispatches a job or a reconciliation to the attached channel", () => {
    const harness = build();
    const replies = attached(harness);
    const queue = required(mocks.captured.queue);
    const state = { jobs: [] } as unknown as Parameters<
      typeof queue.dispatch
    >[2];

    queue.dispatch("c1", job());
    queue.dispatch("c1", job(), state);

    expect(replies[0]).toEqual({ version: 1, type: "dispatch", job: job() });
    expect(replies[1]).toEqual({
      version: 1,
      type: "reconcile",
      state: { wire: state },
      outputJournalVersion: 2,
      communicationVersion: 1,
      planControlVersion: 1,
    });
  });

  it("configures observation and attaches it only to a live channel", () => {
    const harness = build();
    const queue = required(mocks.captured.queue);

    queue.observe("c1", [job()]);
    expect(mocks.observation.configure).toHaveBeenLastCalledWith(
      "c1",
      [job()],
      false,
    );
    expect(mocks.observation.attach).not.toHaveBeenCalled();

    const replies = attached(harness);
    mocks.observation.attach.mockClear();
    queue.observe("c1", [job()]);
    const send = mocks.observation.attach.mock.calls[0]?.[1] as (
      reply: RunnerReply,
    ) => void;
    send(replyOf("observation"));
    expect(replies).toContainEqual(replyOf("observation"));
  });
});

describe("overview", () => {
  it("lists the remote connections when no local runner exists", async () => {
    const harness = build();
    harness.connections.scope.mockResolvedValue({
      canManage: true,
      connections: [connectionView()],
    });
    mocks.view.mockReturnValue({ connectionId: "c1" });
    mocks.provision.mockResolvedValue(null);

    await expect(harness.service.overview("user")).resolves.toEqual([
      { connectionId: "c1" },
    ]);
    expect(mocks.view).toHaveBeenCalledWith(connectionView(), null, {
      outputJournalVersion: null,
      isOnline: false,
      tools: undefined,
    });
  });

  it("requires runner administration", async () => {
    const harness = build();
    harness.connections.scope.mockResolvedValue({
      canManage: false,
      connections: [],
    });

    await expect(harness.service.overview("user")).rejects.toThrow(
      "Runner administration required",
    );
  });

  it("prepends the local runner with defaults for unreported facts", async () => {
    const harness = build();
    mocks.provision.mockResolvedValue(record({ runnerId: "local-id" }));
    mocks.tools.mockReturnValue(null);

    const [local] = await harness.service.overview("user");

    expect(local).toEqual({
      connectionId: "local",
      name: "",
      endpoint: "127.0.0.1",
      isLocal: true,
      departmentName: null,
      isStable: true,
      runnerId: "local-id",
      isOnline: false,
      checkedAt: null,
      tools: null,
      runnerVersion: null,
      communicationVersion: null,
      outputJournalVersion: null,
      canFreezeExecution: false,
    });
  });

  it("reports the recorded and live facts of the local runner", async () => {
    const harness = build();
    const reported = {
      runnerVersion: "2",
      communicationVersion: 1,
      cgroupVersion: 1,
      lastContactAt: "2026-01-01T00:00:00.000Z",
    };
    mocks.provision.mockResolvedValue(
      record({ connectionId: "local" }, reported),
    );
    harness.repository.find.mockResolvedValue(
      record({ connectionId: "local" }, reported),
    );
    mocks.tools.mockReturnValue([]);

    const [stored] = await harness.service.overview("user");
    expect(stored).toMatchObject({
      checkedAt: reported.lastContactAt,
      runnerVersion: "2",
      communicationVersion: 1,
      canFreezeExecution: true,
    });

    await harness.service.receive(
      "local",
      reconcileMessage({ outputJournalVersion: 2 }),
    );
    const [live] = await harness.service.overview("user");
    expect(live).toMatchObject({ isOnline: true, outputJournalVersion: 2 });
    expect(live?.checkedAt).toMatch(/^\d{4}-/u);
    expect(live?.checkedAt).not.toBe(reported.lastContactAt);
  });
});

describe("authorization delegation", () => {
  it("delegates pairing, authentication and enqueueing", async () => {
    const harness = build();
    mocks.identity.authorize.mockResolvedValue({ grant: "g", expiresAt: "e" });
    mocks.identity.authenticate.mockResolvedValue({ token: "t" });
    mocks.queue.enqueue.mockResolvedValue(job());
    mocks.queue.enqueueRetry.mockResolvedValue(job());

    await expect(harness.service.authorize("u", "c1")).resolves.toEqual({
      grant: "g",
      expiresAt: "e",
    });
    await expect(harness.service.authenticate("c1", "secret")).resolves.toEqual(
      {
        token: "t",
      },
    );
    await expect(harness.service.enqueue("u", "c1")).resolves.toEqual(job());
    await expect(
      harness.service.enqueueRetry("u", "c1", plan, execution),
    ).resolves.toEqual(job());
    expect(mocks.identity.authorize).toHaveBeenCalledWith("u", "c1");
    expect(mocks.identity.authenticate).toHaveBeenCalledWith("c1", "secret");
  });
});

describe("plan progress and pending history", () => {
  it("reads many attempts in one call", async () => {
    const harness = build();
    const jobs = new Map();
    mocks.planProgress.mockResolvedValue(jobs);

    await expect(harness.service.planProgress("r", [])).resolves.toBe(jobs);
    expect(mocks.planProgress).toHaveBeenCalledWith(
      harness.repository,
      "r",
      [],
    );
  });

  it("reports pending history of the event service or zero without it", async () => {
    await expect(build().service.historyPending("j")).resolves.toBe(4);
    await expect(
      build({ hasEvents: false }).service.historyPending("j"),
    ).resolves.toBe(0);
  });
});
