import { beforeEach, describe, expect, it, vi } from "vitest";

import { RunnerPagesAccessService } from "./RunnerPagesAccessService";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { RemotePlanStep } from "@/backend/service/agents/AgentPlanRemoteExecution";

const mocks = vi.hoisted(() => ({
  snapshot: vi.fn(),
  canRun: vi.fn(),
  canRestore: vi.fn(),
  audit: vi.fn(),
  log: vi.fn(),
  remoteFile: vi.fn(),
  scope: vi.fn(),
  reach: vi.fn(),
  stepTools: vi.fn(),
  runOptions: vi.fn(),
  assetFailure: vi.fn(),
  uploads: {
    receive: vi.fn(),
    close: vi.fn(),
    register: vi.fn(),
    fileName: vi.fn(),
    publish: undefined as
      undefined | ((ticket: string, bytes: Buffer) => Promise<unknown>),
  },
  cursors: { close: vi.fn() },
  files: { manifest: vi.fn(), chunk: vi.fn() },
}));

vi.mock("@/backend/service/agents/AgentPlanSnapshot", async (original) => ({
  ...(await original<object>()),
  readPlanSnapshot: mocks.snapshot,
}));
vi.mock("@/definition/AgentPlanTeam", async (original) => ({
  ...(await original<object>()),
  canRunPlan: mocks.canRun,
}));
vi.mock("./RunnerPagesAccessHelpers", () => ({
  auditTarget: mocks.audit,
  canRestoreRemoteJob: mocks.canRestore,
}));
vi.mock("@/backend/logging/Logger", async (original) => ({
  ...(await original<object>()),
  logCaughtError: mocks.log,
}));
vi.mock("@/backend/service/agents/AgentAssetRemoteFile", () => ({
  remoteAssetFile: mocks.remoteFile,
}));
vi.mock(
  "@/backend/service/agents/AgentPlanSessionAccess",
  async (original) => ({
    ...(await original<object>()),
    planSessionReach: mocks.reach,
    planSessionScope: mocks.scope,
    planStepTools: mocks.stepTools,
  }),
);
vi.mock("@/definition/AgentConfiguration", async (original) => ({
  ...(await original<object>()),
  agentRunOptionsFor: mocks.runOptions,
}));
vi.mock("@/backend/service/agents/AgentPlanStepFailure", async (original) => ({
  ...(await original<object>()),
  assetFailure: mocks.assetFailure,
}));
vi.mock("./RunnerAssetUploads", () => ({
  RunnerAssetUploads: class {
    public receive = mocks.uploads.receive;
    public close = mocks.uploads.close;
    public register = mocks.uploads.register;
    public fileName = mocks.uploads.fileName;
    public constructor(
      publish: (ticket: string, bytes: Buffer) => Promise<unknown>,
    ) {
      mocks.uploads.publish = publish;
    }
  },
}));
vi.mock("./RunnerAssetCursors", () => ({
  RunnerAssetCursors: class {
    public close = mocks.cursors.close;
  },
}));
vi.mock("./RunnerParameterFiles", () => ({
  FILE_CHUNK_BYTES: 4,
  RunnerParameterFiles: class {
    public manifest = mocks.files.manifest;
    public chunk = mocks.files.chunk;
  },
}));

const RUN_ID = "run-1";
const STEP_ID = "step-1";
const ATTEMPT_ID = "attempt-1";
function makeRun(overrides: object = {}): AgentPlanRun {
  return {
    id: RUN_ID,
    userId: "user",
    planId: "plan",
    status: "running",
    stopRequested: false,
    steps: [
      {
        id: STEP_ID,
        status: "running",
        execution: { attemptId: ATTEMPT_ID },
        resourceAccess: { pages: "active" },
      },
    ],
    ...overrides,
  } as unknown as AgentPlanRun;
}

function makeRemote(overrides: object = {}): RemotePlanStep {
  return {
    step: {
      id: STEP_ID,
      type: "agent",
      completion: "todos",
      configuration: { provider: "codex", template: { run: {} } },
    },
    command: { pagesAccess: 1 },
    parameters: {
      assets: [],
      tickets: { first: { id: "ticket-1", key: "PAG-1" } },
    },
    target: { connectionId: "conn" },
    ...overrides,
  } as unknown as RemotePlanStep;
}

type Mocked = ReturnType<typeof vi.fn>;

interface Api {
  readonly uploadAsset: ReturnType<typeof vi.fn>;
  readonly verify: ReturnType<typeof vi.fn>;
  readonly downloadAsset: ReturnType<typeof vi.fn>;
  readonly handle: ReturnType<typeof vi.fn>;
}

function build(options: { hasManaged?: boolean } = {}): Harness {
  const api: Api = {
    uploadAsset: vi.fn(),
    verify: vi.fn(),
    downloadAsset: vi.fn(),
    handle: vi.fn(),
  };
  const dependencies = {
    credentials: {
      issue: vi.fn(async () => ({
        token: "token",
        expiresAt: Date.now() + 60_000,
      })),
      revoke: vi.fn(async () => {}),
    },
    runs: {
      find: vi.fn(async (): Promise<AgentPlanRun | null> => makeRun()),
      unfinished: vi.fn(async (): Promise<AgentPlanRun[]> => []),
      snapshot: vi.fn(async () => "raw-snapshot"),
    },
    plans: {
      require: vi.fn(async () => ({ canEdit: true, projectId: "project" })),
    },
    runners: { pagesJob: vi.fn(), progress: vi.fn() },
    parameters: { authorize: vi.fn(async () => {}) },
    evidence: { write: vi.fn(async () => {}) },
    api: vi.fn(async () => api),
    managed: options.hasManaged
      ? { receive: vi.fn(async () => "managed-result") }
      : undefined,
  };
  const service = new RunnerPagesAccessService(
    dependencies as unknown as ConstructorParameters<
      typeof RunnerPagesAccessService
    >[0],
  );
  return { service, dependencies, api };
}

interface Harness {
  readonly service: RunnerPagesAccessService;
  readonly api: Api;
  readonly dependencies: {
    readonly credentials: { readonly issue: Mocked; readonly revoke: Mocked };
    readonly runs: {
      readonly find: Mocked;
      readonly unfinished: Mocked;
      readonly snapshot: Mocked;
    };
    readonly plans: { readonly require: Mocked };
    readonly runners: { readonly pagesJob: Mocked; readonly progress: Mocked };
    readonly parameters: { readonly authorize: Mocked };
    readonly evidence: { readonly write: Mocked };
    readonly api: Mocked;
    readonly managed: { readonly receive: Mocked } | undefined;
  };
}

function written(harness: Harness, index: number, previous?: object): unknown {
  const call = harness.dependencies.evidence.write.mock.calls[
    index
  ] as unknown as [string, string, (previous: object | undefined) => unknown];
  return call[2](previous);
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.uploads.publish = undefined;
  mocks.runOptions.mockReturnValue({ timeoutMinutes: 2 });
  mocks.scope.mockReturnValue("scope");
  mocks.reach.mockReturnValue("reach");
  mocks.canRun.mockReturnValue(true);
  mocks.audit.mockReturnValue("TARGET");
  mocks.assetFailure.mockReturnValue({});
  mocks.snapshot.mockReturnValue({});
});

describe("open", () => {
  it("does nothing for a step without Pages access or an already open attempt", async () => {
    const harness = build();

    await harness.service.open(
      makeRun(),
      makeRemote({ command: {} }),
      ATTEMPT_ID,
    );
    expect(harness.dependencies.credentials.issue).not.toHaveBeenCalled();

    await harness.service.open(makeRun(), makeRemote(), ATTEMPT_ID);
    await harness.service.open(makeRun(), makeRemote(), ATTEMPT_ID);
    expect(harness.dependencies.credentials.issue).toHaveBeenCalledTimes(1);
  });

  it("refuses steps that are not configured agents with parameters", async () => {
    const harness = build();
    const agent = makeRemote().step;
    const variants = [
      makeRemote({ step: { ...agent, type: "script" } }),
      makeRemote({ step: { ...agent, configuration: undefined } }),
      makeRemote({ step: { ...agent, configuration: { template: {} } } }),
      makeRemote({ parameters: undefined }),
    ];

    for (const remote of variants)
      await expect(
        harness.service.open(makeRun(), remote, ATTEMPT_ID),
      ).rejects.toMatchObject({ code: "plan_mcp_unavailable" });
  });

  it("issues a scoped, non-expiring credential and records the open access", async () => {
    const harness = build();

    await harness.service.open(makeRun(), makeRemote(), ATTEMPT_ID);

    expect(mocks.runOptions).toHaveBeenCalledWith("codex", {});
    expect(mocks.scope).toHaveBeenCalledWith({
      userId: "user",
      runId: RUN_ID,
      stepId: STEP_ID,
      reach: "reach",
      tickets: [{ id: "ticket-1", key: "PAG-1" }],
      lifetimeMs: 120_000,
      canSetStatus: true,
    });
    expect(harness.dependencies.credentials.issue).toHaveBeenCalledWith(
      "user",
      "scope",
      0,
    );
    expect(written(harness, 0)).toEqual({
      files: [],
      pages: "active",
      events: [],
    });
    expect(
      written(harness, 0, { files: [1], events: [2], pages: "closed" }),
    ).toEqual({ files: [1], pages: "active", events: [2] });
  });

  it("does not let a plain step set the status", async () => {
    const harness = build();
    const remote = makeRemote();
    const plain = { ...remote, step: { ...remote.step, completion: "output" } };

    await harness.service.open(makeRun(), plain as RemotePlanStep, ATTEMPT_ID);

    expect(mocks.scope).toHaveBeenCalledWith(
      expect.objectContaining({ canSetStatus: false }),
    );
  });
});

describe("close", () => {
  async function closing(
    run: AgentPlanRun | null,
    options: { isOpen: boolean },
  ): Promise<Harness> {
    const harness = build();
    if (options.isOpen)
      await harness.service.open(makeRun(), makeRemote(), ATTEMPT_ID);
    harness.dependencies.runs.find.mockResolvedValue(run);
    harness.dependencies.credentials.revoke.mockClear();
    harness.dependencies.evidence.write.mockClear();
    await harness.service.close(RUN_ID, STEP_ID, ATTEMPT_ID);
    return harness;
  }

  it("revokes an open attempt and records the closed access", async () => {
    const harness = await closing(makeRun(), { isOpen: true });

    expect(mocks.uploads.close).toHaveBeenCalledWith(ATTEMPT_ID);
    expect(mocks.cursors.close).toHaveBeenCalledTimes(1);
    expect(harness.dependencies.credentials.revoke).toHaveBeenCalledWith(
      RUN_ID,
      STEP_ID,
    );
    expect(written(harness, 0)).toEqual({
      files: [],
      events: [],
      pages: "closed",
    });
    expect(written(harness, 0, { files: [1], events: [2] })).toEqual({
      files: [1],
      events: [2],
      pages: "closed",
    });
  });

  it("revokes a recorded access without a live capability", async () => {
    const harness = await closing(makeRun(), { isOpen: false });

    expect(mocks.cursors.close).not.toHaveBeenCalled();
    expect(harness.dependencies.credentials.revoke).toHaveBeenCalledTimes(1);
  });

  it("leaves foreign or already closed steps alone", async () => {
    const closed = makeRun({
      steps: [
        {
          id: STEP_ID,
          execution: { attemptId: ATTEMPT_ID },
          resourceAccess: { pages: "closed" },
        },
      ],
    });
    const otherAttempt = makeRun({
      steps: [{ id: STEP_ID, execution: { attemptId: "other" } }],
    });
    const withoutExecution = makeRun({ steps: [{ id: STEP_ID }] });
    const otherStep = makeRun({ steps: [{ id: "other-step" }] });

    for (const run of [
      null,
      otherStep,
      withoutExecution,
      otherAttempt,
      closed,
    ]) {
      const harness = await closing(run, { isOpen: false });
      expect(harness.dependencies.credentials.revoke).not.toHaveBeenCalled();
      expect(harness.dependencies.evidence.write).not.toHaveBeenCalled();
    }
  });
});

describe("recover", () => {
  async function recovering(options: {
    run?: AgentPlanRun;
    remote?: RemotePlanStep | undefined;
    job?: boolean;
  }): Promise<Harness> {
    const harness = build();
    const run = options.run ?? makeRun();
    harness.dependencies.runs.unfinished.mockResolvedValue([run]);
    mocks.snapshot.mockReturnValue(
      options.remote === undefined ? {} : { remoteSteps: [options.remote] },
    );
    mocks.canRestore.mockReturnValue(options.job ?? true);
    await harness.service.recover();
    return harness;
  }

  it("skips steps without a recorded access or execution", async () => {
    const closed = makeRun({
      steps: [
        { id: STEP_ID, execution: {}, resourceAccess: { pages: "closed" } },
      ],
    });
    const idle = makeRun({
      steps: [{ id: STEP_ID, resourceAccess: { pages: "active" } }],
    });

    for (const run of [closed, idle]) {
      const harness = await recovering({ run, remote: makeRemote() });
      expect(harness.dependencies.credentials.revoke).not.toHaveBeenCalled();
    }
  });

  it("revokes and closes what cannot be restored", async () => {
    const stopped = makeRun({ stopRequested: true });
    const paused = makeRun({
      steps: [
        {
          id: STEP_ID,
          status: "pending",
          execution: { attemptId: ATTEMPT_ID },
          resourceAccess: { pages: "active" },
        },
      ],
    });
    const cases = [
      { remote: undefined },
      { remote: makeRemote({ command: {} }) },
      { run: stopped, remote: makeRemote() },
      { run: paused, remote: makeRemote() },
      { remote: makeRemote(), job: false },
    ];

    for (const scenario of cases) {
      const harness = await recovering(scenario);
      expect(harness.dependencies.credentials.revoke).toHaveBeenCalledWith(
        RUN_ID,
        STEP_ID,
      );
      expect(written(harness, 0)).toMatchObject({ pages: "closed" });
      expect(written(harness, 0, { files: [1], events: [2] })).toEqual({
        files: [1],
        events: [2],
        pages: "closed",
      });
    }
  });
});

describe("recover and reopen", () => {
  it("reopens an exactly matching live step under current rights", async () => {
    const harness = build();
    harness.dependencies.runs.unfinished.mockResolvedValue([makeRun()]);
    mocks.snapshot.mockReturnValue({ remoteSteps: [makeRemote()] });
    mocks.canRestore.mockReturnValue(true);

    await harness.service.recover();

    expect(harness.dependencies.runners.progress).toHaveBeenCalledWith(
      "conn",
      RUN_ID,
      ATTEMPT_ID,
    );
    expect(harness.dependencies.parameters.authorize).toHaveBeenCalledWith(
      "user",
      expect.anything(),
      { projectId: "project", target: { connectionId: "conn" } },
    );
    expect(harness.dependencies.credentials.issue).toHaveBeenCalledTimes(1);
    expect(harness.dependencies.evidence.write).toHaveBeenCalledTimes(1);
    expect(written(harness, 0)).toMatchObject({ pages: "active" });
  });

  it("closes the access when the executor may no longer run the plan", async () => {
    const harness = build();
    harness.dependencies.runs.unfinished.mockResolvedValue([makeRun()]);
    mocks.snapshot.mockReturnValue({ remoteSteps: [makeRemote()] });
    mocks.canRestore.mockReturnValue(true);
    mocks.canRun.mockReturnValue(false);

    await harness.service.recover();

    expect(harness.dependencies.credentials.issue).not.toHaveBeenCalled();
    expect(written(harness, 0)).toMatchObject({ pages: "closed" });
  });

  it("logs a failed restore and closes the access", async () => {
    const harness = build();
    const failure = new Error("plans down");
    harness.dependencies.runs.unfinished.mockResolvedValue([makeRun()]);
    harness.dependencies.plans.require.mockRejectedValue(failure);
    mocks.snapshot.mockReturnValue({ remoteSteps: [makeRemote()] });
    mocks.canRestore.mockReturnValue(true);

    await harness.service.recover();

    expect(mocks.log).toHaveBeenCalledWith("RunnerPagesAccessService", failure);
    expect(written(harness, 0)).toMatchObject({ pages: "closed" });
  });

  it("restores a step without parameters only up to the failing open", async () => {
    const harness = build();
    harness.dependencies.runs.unfinished.mockResolvedValue([makeRun()]);
    mocks.snapshot.mockReturnValue({
      remoteSteps: [makeRemote({ parameters: undefined })],
    });
    mocks.canRestore.mockReturnValue(true);

    await harness.service.recover();

    expect(harness.dependencies.parameters.authorize).not.toHaveBeenCalled();
    expect(mocks.log).toHaveBeenCalledTimes(1);
  });
});
