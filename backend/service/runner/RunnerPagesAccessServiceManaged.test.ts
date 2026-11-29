import { beforeEach, describe, expect, it, vi } from "vitest";

import { sanitizeFileName } from "@/backend/service/wiki/WikiFileTypes";
import { RunnerPagesAccessService } from "./RunnerPagesAccessService";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { RunnerJob } from "@/definition/RunnerProtocol";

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
const JOB_UUID = "11111111-1111-4111-8111-111111111111";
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

function pagesJob(overrides: Partial<RunnerJob> = {}): RunnerJob {
  return {
    jobId: JOB_UUID,
    sessionId: "session",
    status: "running",
    plan: { attemptId: ATTEMPT_ID },
    ...overrides,
  } as unknown as RunnerJob;
}

function jobWithPlan(plan: object): RunnerJob {
  return pagesJob({ plan: plan as unknown as RunnerJob["plan"] });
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

describe("managed binary access", () => {
  const upload = {
    kind: "upload",
    ticket: "t".repeat(43),
    offset: 0,
    base64: "",
    done: false,
    digest: "a".repeat(64),
  } as const;

  it("requires a bound, known run", async () => {
    const harness = build();
    harness.dependencies.runs.find.mockResolvedValueOnce(null);

    await expect(
      harness.service.managedBinary(
        pagesJob({ plan: undefined }),
        "tok",
        upload,
      ),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
    await expect(
      harness.service.managedBinary(pagesJob(), "tok", upload),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
  });

  it("uploads under the recording attempt of the bound plan", async () => {
    const harness = build();
    harness.api.verify.mockResolvedValue({ run: { reach: "full" } });
    mocks.uploads.receive.mockResolvedValue({ offset: 0 });
    const recorded = jobWithPlan({
      attemptId: ATTEMPT_ID,
      recordingAttemptId: "recording",
    });

    await expect(
      harness.service.managedBinary(recorded, "tok", upload),
    ).resolves.toEqual({ offset: 0 });
    await harness.service.managedBinary(pagesJob(), "tok", upload);

    expect(mocks.uploads.receive).toHaveBeenNthCalledWith(
      1,
      "recording",
      upload,
    );
    expect(mocks.uploads.receive).toHaveBeenNthCalledWith(
      2,
      ATTEMPT_ID,
      upload,
    );
  });

  it("serves downloads without parameter files", async () => {
    const harness = build();
    harness.api.downloadAsset.mockResolvedValue({
      fileName: "f.txt",
      size: 2,
      bytes: Buffer.from("ab"),
      content: { type: "file" },
      original: {},
    });
    mocks.remoteFile.mockReturnValue({ name: "f.txt", size: 2 });

    await expect(
      harness.service.managedBinary(pagesJob(), "tok", {
        kind: "download",
        link: "/agent-assets/asset-1",
        offset: 0,
      }),
    ).resolves.toMatchObject({ size: 2, done: true });
  });

  it("refuses downloads of foreign links and every other kind", async () => {
    const harness = build();

    await expect(
      harness.service.managedBinary(pagesJob(), "tok", {
        kind: "download",
        link: "https://example.invalid/file",
        offset: 0,
      }),
    ).rejects.toMatchObject({ code: "parameter_asset_reference_unsupported" });
    await expect(
      harness.service.managedBinary(pagesJob(), "tok", { kind: "lease" }),
    ).rejects.toMatchObject({ code: "plan_mcp_unavailable" });
  });
});

describe("managed upload tickets", () => {
  it("registers the upload ticket returned by the preparation tool", () => {
    const harness = build();
    const answered = { result: { ticket: "ticket-1" } };

    harness.service.managedUploadTicket(ATTEMPT_ID, {}, answered as never);
    harness.service.managedUploadTicket(
      ATTEMPT_ID,
      { operationId: "op-1", fileName: "my file.txt" },
      answered as never,
    );
    harness.service.managedUploadTicket(
      ATTEMPT_ID,
      { operationId: 7, fileName: 8 },
      answered as never,
    );

    expect(mocks.uploads.register).toHaveBeenNthCalledWith(
      1,
      ATTEMPT_ID,
      "ticket-1",
      "ticket-1",
      "output",
    );
    expect(mocks.uploads.register).toHaveBeenNthCalledWith(
      2,
      ATTEMPT_ID,
      "ticket-1",
      "op-1",
      sanitizeFileName("my file.txt"),
    );
    expect(mocks.uploads.register).toHaveBeenCalledTimes(3);
  });

  it("ignores answers without an upload ticket", () => {
    const harness = build();

    for (const answered of [
      { error: "x" },
      { result: {} },
      { result: { ticket: 1 } },
    ])
      harness.service.managedUploadTicket(ATTEMPT_ID, {}, answered as never);

    expect(mocks.uploads.register).not.toHaveBeenCalled();
  });

  it("discards the capabilities of the recording or the plan attempt", () => {
    const { service } = build();

    service.closeManaged(
      jobWithPlan({ attemptId: ATTEMPT_ID, recordingAttemptId: "recording" }),
    );
    service.closeManaged(pagesJob());
    service.closeManaged(pagesJob({ plan: undefined }));

    expect(mocks.uploads.close.mock.calls).toEqual([
      ["recording"],
      [ATTEMPT_ID],
      [""],
    ]);
  });

  it("publishes uploads through the Pages API", async () => {
    const harness = build();
    harness.api.uploadAsset.mockResolvedValue({ link: "/x" });

    await expect(
      mocks.uploads.publish?.("ticket", Buffer.from("a")),
    ).resolves.toEqual({ link: "/x" });
    expect(harness.api.uploadAsset).toHaveBeenCalledWith(
      "ticket",
      Buffer.from("a"),
    );
  });
});
