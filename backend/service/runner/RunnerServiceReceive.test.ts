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

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("fixture missing");
  return value;
}

function replyOf(type: string): RunnerReply {
  return { version: 1, type } as unknown as RunnerReply;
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

describe("receive", () => {
  async function receiving(
    options: { hasEvents?: boolean; hasReconnected?: boolean } = {},
  ): Promise<Harness> {
    const harness = build(options);
    harness.repository.find.mockResolvedValue(record());
    return harness;
  }

  it("refuses a runner without registration or with a changed connection", async () => {
    const harness = build();

    await expect(harness.service.receive("c1", sentMessage())).rejects.toThrow(
      "Runner registration missing",
    );
    harness.repository.find.mockResolvedValue(record());
    harness.connections.scopeForRunner.mockResolvedValue(2);
    await expect(harness.service.receive("c1", sentMessage())).rejects.toThrow(
      "Runner connection revoked or changed",
    );
  });

  it("checkpoints the message and marks the runner reconnected once", async () => {
    const harness = await receiving();
    const message = sentMessage();
    const target = record();
    mocks.checkpoint.mockResolvedValue({
      state: { jobs: [job()] },
      reply: replyOf("ack"),
    });

    await expect(harness.service.receive("c1", message)).resolves.toEqual(
      replyOf("ack"),
    );
    await harness.service.receive("c1", message);

    expect(mocks.checkpoint).toHaveBeenCalledWith({
      connectionId: "c1",
      repository: harness.repository,
      events: harness.events,
      closeManaged: undefined,
      record: target,
      message,
    });
    expect(harness.repository.reconnected).toHaveBeenCalledTimes(1);
    expect(mocks.observation.configure).toHaveBeenCalledWith(
      "c1",
      [job()],
      false,
    );
    expect(mocks.remember).not.toHaveBeenCalled();
  });

  it("tolerates a store without a reconnect hook", async () => {
    const harness = await receiving({ hasReconnected: false });

    await expect(
      harness.service.receive("c1", sentMessage()),
    ).resolves.toMatchObject({ type: "heartbeat" });
    expect(harness.service.contact("c1").state).toBe("connected");
  });

  it("lets plan events restore history, or returns the plain reply", async () => {
    const withEvents = await receiving();
    withEvents.events.restoreHistory.mockReturnValue(
      replyOf("history-deferred"),
    );
    const message = sentMessage();

    await expect(withEvents.service.receive("c1", message)).resolves.toEqual(
      replyOf("history-deferred"),
    );
    expect(withEvents.events.restoreHistory).toHaveBeenCalledWith(
      "c1",
      message,
      expect.anything(),
    );
    const withoutEvents = await receiving({ hasEvents: false });
    await expect(
      withoutEvents.service.receive("c1", message),
    ).resolves.toMatchObject({ type: "heartbeat" });
  });

  it("hands the managed cleanup to the checkpoint", async () => {
    const harness = await receiving();
    const cleanup = vi.fn(async () => {});

    harness.service.attachManagedCleanup(cleanup);
    await harness.service.receive("c1", sentMessage());

    expect(mocks.checkpoint).toHaveBeenCalledWith(
      expect.objectContaining({ closeManaged: cleanup }),
    );
  });
});

describe("receive of reconciliations", () => {
  it("forgets old payload capabilities when the current session reconnects", async () => {
    const harness = build();
    harness.repository.find.mockResolvedValue(record());
    announcing(["exactPayloadExecutors", "continuationExecutors"]);
    await harness.service.receive(
      "c1",
      reconcileMessage({ agentAccountsVersion: 1 }),
    );
    expect(harness.service.supportsExactResultPayload("c1")).toBe(true);
    expect(harness.service.supportsContinuation("c1")).toBe(true);
    expect(harness.service.supportsAgentAccounts("c1")).toBe(true);

    announcing([]);
    await harness.service.receive("c1", reconcileMessage());

    expect(harness.service.supportsExactResultPayload("c1")).toBe(false);
    expect(harness.service.supportsContinuation("c1")).toBe(false);
    expect(harness.service.supportsAgentAccounts("c1")).toBe(false);
  });

  it("keeps capabilities when a reconciliation names another session", async () => {
    const harness = build();
    harness.repository.find.mockResolvedValue(record());
    announcing(["exactPayloadExecutors"]);
    await harness.service.receive("c1", reconcileMessage());

    announcing([]);
    await harness.service.receive(
      "c1",
      reconcileMessage({ sessionId: "other-session" }),
    );

    expect(harness.service.supportsExactResultPayload("c1")).toBe(true);
  });

  it("tracks the announced output journal version of the current session", async () => {
    const harness = build();
    harness.repository.find.mockResolvedValue(record());
    const queue = required(mocks.captured.queue);
    const hasJournal = (): boolean => {
      queue.checkOutput(record(), undefined);
      return (mocks.output.mock.lastCall?.[0] as { hasOutputJournal: boolean })
        .hasOutputJournal;
    };

    await harness.service.receive(
      "c1",
      reconcileMessage({ outputJournalVersion: 2 }),
    );
    expect(hasJournal()).toBe(true);
    await harness.service.receive("c1", sentMessage());
    expect(hasJournal()).toBe(true);
    await harness.service.receive(
      "c1",
      reconcileMessage({ sessionId: "other-session" }),
    );
    expect(hasJournal()).toBe(true);
    await harness.service.receive("c1", reconcileMessage());
    expect(hasJournal()).toBe(false);
  });
});

describe("pairing setup", () => {
  async function setup(
    view: object | undefined,
    existing: RunnerRecord | null = null,
  ): Promise<void> {
    const harness = build();
    harness.connections.scope.mockResolvedValue({
      canManage: true,
      connections: view === undefined ? [] : [connectionView()],
    });
    mocks.view.mockReturnValue(view);
    harness.repository.find.mockResolvedValue(existing);
    await harness.service.requireSetup("user", "c1");
  }

  it("accepts a stable connection without runner", async () => {
    await expect(
      setup({ isStable: true, runnerId: null }),
    ).resolves.toBeUndefined();
  });

  it("refuses unknown, unstable and already paired connections", async () => {
    const message = "Stable SSH connection without runner required";

    await expect(setup(undefined)).rejects.toThrow(message);
    await expect(setup({ isStable: false, runnerId: null })).rejects.toThrow(
      message,
    );
    await expect(setup({ isStable: true, runnerId: "r" })).rejects.toThrow(
      message,
    );
  });

  it("refuses a silent replacement of an existing identity", async () => {
    await expect(
      setup({ isStable: true, runnerId: null }, record()),
    ).rejects.toThrow("Existing runner requires administrative removal");
  });

  it("requires runner administration", async () => {
    const harness = build();
    harness.connections.scope.mockResolvedValue({
      canManage: false,
      connections: [],
    });

    await expect(harness.service.requireSetup("user", "c1")).rejects.toThrow(
      "Runner administration required",
    );
  });
});

describe("revoke", () => {
  it("refuses the local runner and non-administrators", async () => {
    const harness = build();

    await expect(harness.service.revoke("user", "local")).rejects.toThrow(
      "managed by the installation",
    );
    harness.connections.scope.mockResolvedValue({
      canManage: false,
      connections: [],
    });
    await expect(harness.service.revoke("user", "c1")).rejects.toThrow(
      "Runner administration required",
    );
  });

  it("removes the registration and every live trace", async () => {
    const harness = build();
    harness.repository.find.mockResolvedValue(record());
    announcing(["liveExecutors"]);
    await harness.service.receive(
      "c1",
      reconcileMessage({ outputJournalVersion: 2 }),
    );

    await harness.service.revoke("user", "c1");

    expect(harness.repository.remove).toHaveBeenCalledWith("c1");
    expect(mocks.identity.forget).toHaveBeenCalledWith("c1");
    expect(mocks.observation.detach).toHaveBeenCalledWith("c1");
    expect(harness.service.contact("c1").state).toBe("lost");
  });
});
