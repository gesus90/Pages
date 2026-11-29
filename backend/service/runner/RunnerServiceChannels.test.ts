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

describe("execution channels", () => {
  it("replays pending stops and observation on attach", () => {
    const harness = build();
    attached(harness);

    expect(mocks.cancellation.replay).toHaveBeenCalledWith("c1");
    expect(mocks.observation.attach).toHaveBeenCalledWith(
      "c1",
      expect.any(Function),
    );
  });

  it("delivers observation replies over the attached channel", () => {
    const harness = build();
    const replies = attached(harness);
    const deliver = mocks.observation.attach.mock.calls[0]?.[1] as (
      reply: RunnerReply,
    ) => void;

    deliver(replyOf("observation"));

    expect(replies).toEqual([replyOf("observation")]);
  });

  it("detaches only the sender it attached", () => {
    const harness = build();
    const first: RunnerReply[] = [];
    const second: RunnerReply[] = [];
    const queue = required(mocks.captured.queue);
    const detachFirst = harness.service.attach("c1", (reply) =>
      first.push(reply),
    );
    const detachSecond = harness.service.attach("c1", (reply) =>
      second.push(reply),
    );

    detachFirst();
    queue.dispatch("c1", job());
    expect(first).toHaveLength(0);
    expect(second).toHaveLength(1);

    detachSecond();
    queue.dispatch("c1", job());
    expect(second).toHaveLength(1);
  });

  it("drops the sender of a detached connection", () => {
    const harness = build();
    const replies = attached(harness);

    harness.service.detach("c1");
    required(mocks.captured.queue).dispatch("c1", job());

    expect(replies).toHaveLength(0);
    expect(mocks.observation.detach).toHaveBeenCalledWith("c1");
  });

  it("treats a failing transport as a lost connection", () => {
    const harness = build();
    harness.service.attach("c1", () => {
      throw new Error("socket closed");
    });
    const queue = required(mocks.captured.queue);

    expect(() => queue.dispatch("c1", job())).not.toThrow();
    expect(mocks.observation.detach).toHaveBeenCalledWith("c1");
    expect(harness.service.contact("c1").state).toBe("lost");
  });

  it("renews plan observation", () => {
    const harness = build();

    harness.service.observePlan("plan", true);

    expect(mocks.observation.observe).toHaveBeenCalledWith("plan", true);
  });

  it("asks a live runner to refresh its tools", async () => {
    const harness = build();
    online(harness);
    const replies = attached(harness);

    await harness.service.refreshTools("user", "c1");

    expect(replies).toContainEqual({ version: 1, type: "refresh-tools" });
  });
});

describe("capability queries", () => {
  it("answers false for an unknown connection", () => {
    const { service } = build();

    expect(service.supportsGitHubAccess("c1")).toBe(false);
    expect(service.supportsPagesAccess("c1")).toBe(false);
    expect(service.supportsAssetFiles("c1")).toBe(false);
    expect(service.supportsLargeAssetFiles("c1")).toBe(false);
    expect(service.supportsOpenCode("c1")).toBe(false);
    expect(service.supportsExactResultPayload("c1")).toBe(false);
    expect(service.supportsContinuation("c1")).toBe(false);
    expect(service.supportsAgentAccounts("c1")).toBe(false);
    expect(service.supportsBrowser("c1")).toBe(false);
    expect(service.supportsProgress("c1")).toBe(false);
  });

  it("reports what the last reconciliation announced", async () => {
    const harness = build();
    harness.repository.find.mockResolvedValue(record());
    announcing([
      "githubProbes",
      "pagesExecutors",
      "openCodeExecutors",
      "exactPayloadExecutors",
      "continuationExecutors",
    ]);

    await harness.service.receive(
      "c1",
      reconcileMessage({
        agentAccountsVersion: 1,
        browserVersion: 1,
        progressVersion: 1,
      }),
    );
    const { service } = harness;

    expect(service.supportsGitHubAccess("c1")).toBe(true);
    expect(service.supportsPagesAccess("c1")).toBe(true);
    expect(service.supportsAssetFiles("c1")).toBe(true);
    expect(service.supportsLargeAssetFiles("c1")).toBe(true);
    expect(service.supportsOpenCode("c1")).toBe(true);
    expect(service.supportsExactResultPayload("c1")).toBe(true);
    expect(service.supportsContinuation("c1")).toBe(true);
    expect(service.supportsAgentAccounts("c1")).toBe(true);
    expect(service.supportsBrowser("c1")).toBe(true);
    expect(service.supportsProgress("c1")).toBe(true);
  });

  it("distinguishes the asset file versions", async () => {
    const harness = build();
    harness.repository.find.mockResolvedValue(record());
    announcing(["pagesExecutors"], 1);
    await harness.service.receive("c1", reconcileMessage());
    expect(harness.service.supportsPagesAccess("c1")).toBe(true);
    expect(harness.service.supportsAssetFiles("c1")).toBe(false);

    announcing(["pagesExecutors"], 2);
    await harness.service.receive("c1", reconcileMessage());
    expect(harness.service.supportsAssetFiles("c1")).toBe(true);
    expect(harness.service.supportsLargeAssetFiles("c1")).toBe(false);
  });

  it("drops every capability and the live window on disconnect", async () => {
    const harness = build();
    harness.repository.find.mockResolvedValue(record());
    announcing([
      "communicationExecutors",
      "githubProbes",
      "pagesExecutors",
      "openCodeExecutors",
      "liveExecutors",
      "exactPayloadExecutors",
      "continuationExecutors",
      "cliExecutors",
    ]);
    await harness.service.receive(
      "c1",
      reconcileMessage({ outputJournalVersion: 2, browserVersion: 1 }),
    );

    harness.service.disconnected("c1");

    expect(harness.service.contact("c1").state).toBe("lost");
    expect(harness.service.supportsGitHubAccess("c1")).toBe(false);
    expect(harness.service.supportsPagesAccess("c1")).toBe(false);
    expect(harness.service.supportsOpenCode("c1")).toBe(false);
    expect(harness.service.supportsExactResultPayload("c1")).toBe(false);
    expect(harness.service.supportsContinuation("c1")).toBe(false);
    expect(harness.service.supportsBrowser("c1")).toBe(false);
    expect(required(mocks.captured.queue).hasLiveHistory("c1")).toBe(false);
    expect(mocks.observation.detach).toHaveBeenCalledWith("c1");
  });
});
