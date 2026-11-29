import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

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
import type { RunnerJob } from "@/definition/RunnerProtocol";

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

function replyOf(type: string): RunnerReply {
  return { version: 1, type } as unknown as RunnerReply;
}

function attached(harness: Harness, connectionId = "c1"): RunnerReply[] {
  const replies: RunnerReply[] = [];
  harness.service.attach(connectionId, (reply) => replies.push(reply));
  return replies;
}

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

function online(harness: Harness, state: Record<string, unknown> = {}): void {
  harness.connections.scope.mockResolvedValue({
    canManage: true,
    connections: [connectionView()],
  });
  mocks.view.mockReturnValue({ connectionId: "c1", isOnline: true });
  mocks.provision.mockResolvedValue(null);
  harness.repository.find.mockResolvedValue(record({}, state));
  harness.service.heartbeat("c1");
}

describe("status", () => {
  it("reports an unregistered runner as neither paired nor ready", async () => {
    const { service } = build();

    await expect(service.status("c1")).resolves.toEqual({
      isPaired: false,
      isReady: false,
    });
  });

  it("separates pairing, liveness and executor attachment", async () => {
    const harness = build();
    harness.repository.find.mockResolvedValue(record());
    await expect(harness.service.status("c1")).resolves.toEqual({
      isPaired: true,
      isReady: false,
    });

    announcing(["interpreters"]);
    await harness.service.receive("c1", reconcileMessage());
    await expect(harness.service.status("c1")).resolves.toEqual({
      isPaired: true,
      isReady: true,
    });

    harness.connections.scopeForRunner.mockResolvedValue(2);
    await expect(harness.service.status("c1")).resolves.toEqual({
      isPaired: false,
      isReady: false,
    });
  });
});

describe("requireOnline", () => {
  it("accepts a ready local runner and refuses an unavailable one", async () => {
    const harness = build();
    vi.stubEnv("PAGES_LOCAL_RUNNER_CONFIG", "/config");
    harness.repository.find.mockResolvedValue(
      record({ connectionId: "local" }),
    );

    await expect(
      harness.service.requireOnline("user", "local"),
    ).rejects.toThrow("Local runner unavailable");

    announcing(["interpreters"]);
    await harness.service.receive("local", reconcileMessage());
    await expect(
      harness.service.requireOnline("user", "local"),
    ).resolves.toBeUndefined();
  });

  it("requires an online row of a remote runner", async () => {
    const harness = build();
    online(harness);
    mocks.view.mockReturnValue({ connectionId: "c1", isOnline: false });
    await expect(harness.service.requireOnline("user", "c1")).rejects.toThrow(
      "Online runner required",
    );

    mocks.view.mockReturnValue({ connectionId: "other", isOnline: true });
    await expect(harness.service.requireOnline("user", "c1")).rejects.toThrow(
      "Online runner required",
    );
  });

  it("rechecks the registration of an online runner", async () => {
    const harness = build();
    online(harness);
    await expect(
      harness.service.requireOnline("user", "c1"),
    ).resolves.toBeUndefined();

    harness.repository.find.mockResolvedValueOnce(record());
    harness.repository.find.mockResolvedValueOnce(null);
    await expect(harness.service.requireOnline("user", "c1")).rejects.toThrow(
      "Runner registration missing",
    );

    harness.repository.find.mockResolvedValue(record());
    harness.connections.scopeForRunner.mockResolvedValue(2);
    await expect(harness.service.requireOnline("user", "c1")).rejects.toThrow(
      "Runner connection revoked or changed",
    );
  });
});

describe("ready", () => {
  const catalog = {
    interpreters: [{ id: "a" }, { id: "b" }],
    removedInterpreterIds: ["b"],
    tools: [{ tool: "codex" }],
  };

  it("returns the non-removed interpreters of a current catalog", async () => {
    const harness = build();
    online(harness, { catalog });
    announcing(["communicationExecutors"]);
    await harness.service.receive("c1", reconcileMessage());

    await expect(harness.service.ready("user", "c1")).resolves.toEqual([
      { id: "a" },
    ]);
  });

  it("refuses a stale catalog and tolerates a missing one", async () => {
    const harness = build();
    online(harness, { catalog });
    announcing(["communicationExecutors"]);
    await harness.service.receive("c1", reconcileMessage());

    mocks.isCurrent.mockReturnValue(false);
    await expect(harness.service.ready("user", "c1")).rejects.toThrow(
      AgentError,
    );

    mocks.isCurrent.mockReturnValue(true);
    harness.repository.find.mockResolvedValue(record());
    await expect(harness.service.ready("user", "c1")).resolves.toEqual([]);
  });

  it("uses the reported interpreters of a runner without a catalog", async () => {
    const harness = build();
    online(harness);
    await expect(harness.service.ready("user", "c1")).rejects.toThrow(
      "Runner executor unavailable",
    );

    announcing(["interpreters"]);
    await harness.service.receive("c1", reconcileMessage());
    await expect(harness.service.ready("user", "c1")).resolves.toEqual([
      "interpreters",
    ]);
  });
});

describe("cliInventory", () => {
  it("reads the catalog tools of a communicating runner", async () => {
    const harness = build();
    online(harness, {
      catalog: {
        interpreters: [],
        removedInterpreterIds: [],
        tools: [{ tool: "codex" }],
      },
    });
    announcing(["communicationExecutors"]);
    await harness.service.receive("c1", reconcileMessage());

    await expect(harness.service.cliInventory("user", "c1")).resolves.toEqual([
      { tool: "codex" },
    ]);

    harness.repository.find.mockResolvedValue(record());
    await expect(harness.service.cliInventory("user", "c1")).resolves.toEqual(
      [],
    );
  });

  it("reports tools only of runners with CLI and output journal support", async () => {
    const harness = build();
    online(harness);
    announcing(["interpreters", "cliExecutors"]);
    await harness.service.receive("c1", reconcileMessage());
    await expect(harness.service.cliInventory("user", "c1")).resolves.toEqual(
      [],
    );

    announcing(["interpreters", "cliExecutors", "tools"]);
    await harness.service.receive(
      "c1",
      reconcileMessage({ outputJournalVersion: 2 }),
    );
    await expect(harness.service.cliInventory("user", "c1")).resolves.toEqual([
      "tools",
    ]);
  });

  it("reports nothing for a runner that announced no tools", async () => {
    const harness = build();
    online(harness);
    announcing(["interpreters", "cliExecutors"]);
    await harness.service.receive(
      "c1",
      reconcileMessage({ outputJournalVersion: 2 }),
    );

    await expect(harness.service.cliInventory("user", "c1")).resolves.toEqual(
      [],
    );
  });

  it("reports nothing for a runner without CLI execution", async () => {
    const harness = build();
    online(harness);
    announcing(["interpreters"]);
    await harness.service.receive(
      "c1",
      reconcileMessage({ outputJournalVersion: 2 }),
    );

    await expect(harness.service.cliInventory("user", "c1")).resolves.toEqual(
      [],
    );
  });
});

describe("pagesJob", () => {
  async function pagesRunner(state: Record<string, unknown>): Promise<Harness> {
    const harness = build();
    harness.repository.find.mockResolvedValue(record({}, state));
    announcing(["pagesExecutors"]);
    await harness.service.receive("c1", reconcileMessage());
    return harness;
  }

  const planned = {
    ...job({ status: "running" }),
    plan: { attemptId: "attempt" },
    execution: { pagesAccess: 1 },
  };

  it("returns an active job that asked for Pages access", async () => {
    const harness = await pagesRunner({ jobs: [planned] });

    await expect(harness.service.pagesJob("c1", "job-1")).resolves.toBe(
      planned,
    );
  });

  it("refuses a missing registration or a runner without Pages support", async () => {
    const harness = build();
    await expect(harness.service.pagesJob("c1", "job-1")).rejects.toThrow(
      "Pages runner unavailable",
    );

    harness.repository.find.mockResolvedValue(record());
    await expect(harness.service.pagesJob("c1", "job-1")).rejects.toThrow(
      "Pages runner unavailable",
    );
  });

  it("refuses a changed connection revision", async () => {
    const harness = await pagesRunner({ jobs: [planned] });
    harness.connections.scopeForRunner.mockResolvedValue(2);

    await expect(harness.service.pagesJob("c1", "job-1")).rejects.toThrow(
      "Runner connection revoked or changed",
    );
  });

  it("refuses unknown, planless, unrequested and finished jobs", async () => {
    const variants = [
      { ...planned, jobId: "other" },
      { ...planned, plan: undefined },
      { ...planned, execution: undefined },
      { ...planned, execution: { pagesAccess: 2 } },
      { ...planned, status: "completed" },
    ];

    for (const variant of variants) {
      const harness = await pagesRunner({ jobs: [variant] });
      await expect(harness.service.pagesJob("c1", "job-1")).rejects.toThrow(
        "Pages job unavailable",
      );
    }
  });
});

describe("availability and catalog", () => {
  const catalog = { generation: 1 };

  it("feeds the availability check with live facts", async () => {
    const harness = build();
    harness.repository.find.mockResolvedValue(record({}, { catalog }));
    mocks.availability.mockResolvedValue("remoteOffline");
    announcing(["communicationExecutors"]);
    await harness.service.receive("c1", reconcileMessage());

    await expect(harness.service.availability("c1")).resolves.toBe(
      "remoteOffline",
    );
    const input = mocks.availability.mock.calls[0]?.[0] as {
      status: () => Promise<unknown>;
      hasCommunication: boolean;
      record: () => Promise<unknown>;
      catalog: () => Promise<unknown>;
    };
    expect(input.hasCommunication).toBe(true);
    await expect(input.status()).resolves.toEqual({
      isPaired: true,
      isReady: false,
    });
    await expect(input.record()).resolves.toMatchObject({ connectionId: "c1" });
    await expect(input.catalog()).resolves.toEqual(catalog);
  });

  it("reads the catalog only for the current identity", async () => {
    const harness = build();
    await expect(harness.service.catalog("c1")).resolves.toBeUndefined();

    harness.repository.find.mockResolvedValue(
      record({}, { catalog, runnerVersion: "3" }),
    );
    await expect(harness.service.catalog("c1")).resolves.toEqual(catalog);
    expect(mocks.compatible).toHaveBeenCalledWith(catalog, "3");

    harness.connections.scopeForRunner.mockResolvedValue(2);
    await expect(harness.service.catalog("c1")).resolves.toBeUndefined();
  });
});

describe("job control delegation", () => {
  it("delegates cancellation, queued pauses and execution pauses", async () => {
    const harness = build();
    const replies = attached(harness);

    await harness.service.cancel("c1", "job-1");
    await harness.service.pauseQueued("c1", "job-1");
    await harness.service.pauseExecution("c1", "job-1", true);
    mocks.queuedPause.deliver("c1", replyOf("pause-queued"));
    mocks.executionPause.deliver("c1", replyOf("execution-pause"));

    expect(mocks.cancellation.request).toHaveBeenCalledWith("c1", "job-1");
    expect(mocks.queuedPause.request).toHaveBeenCalledWith("c1", "job-1");
    expect(mocks.executionPause.request).toHaveBeenCalledWith(
      "c1",
      "job-1",
      true,
    );
    expect(replies).toEqual([
      replyOf("pause-queued"),
      replyOf("execution-pause"),
    ]);
  });

  it("reads progress and history through the support helpers", async () => {
    const harness = build();
    mocks.progress.mockResolvedValue(job());

    await expect(
      harness.service.progress("c1", "run", "attempt"),
    ).resolves.toEqual(job());
    expect(mocks.progress).toHaveBeenCalledWith(
      harness.repository,
      "c1",
      "run",
      "attempt",
    );
    await expect(harness.service.historyPending("job-1")).resolves.toBe(4);
    await expect(
      build({ hasEvents: false }).service.historyPending("job-1"),
    ).resolves.toBe(0);
  });

  it("passes run ownership to the plan events when they exist", () => {
    const harness = build();
    const isOwned = (): boolean => true;

    harness.service.attachRunOwnership(isOwned);
    expect(harness.events.attachRunOwnership).toHaveBeenCalledWith(isOwned);
    expect(() =>
      build({ hasEvents: false }).service.attachRunOwnership(isOwned),
    ).not.toThrow();
  });
});
