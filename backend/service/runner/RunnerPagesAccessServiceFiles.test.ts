import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentAssetError } from "@/backend/error/AgentAssetError";
import { AgentError } from "@/backend/error/AgentErrors";
import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { RunnerPagesAccessService } from "./RunnerPagesAccessService";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { RemotePlanStep } from "@/backend/service/agents/AgentPlanRemoteExecution";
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
const REQUEST_UUID = "22222222-2222-4222-8222-222222222222";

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

function pagesJob(overrides: Partial<RunnerJob> = {}): RunnerJob {
  return {
    jobId: JOB_UUID,
    sessionId: "session",
    status: "running",
    plan: { attemptId: ATTEMPT_ID },
    ...overrides,
  } as unknown as RunnerJob;
}

function pagesRequest(request: object): object {
  return {
    version: 1,
    type: "pages-request",
    requestId: REQUEST_UUID,
    jobId: JOB_UUID,
    request,
  };
}

async function opened(
  harness: Harness,
  remote = makeRemote(),
): Promise<RemotePlanStep> {
  await harness.service.open(makeRun(), remote, ATTEMPT_ID);
  harness.dependencies.runners.pagesJob.mockResolvedValue(pagesJob());
  return remote;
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

const TICKET = "t".repeat(43);
const DIGEST = "a".repeat(64);
const UPLOAD = {
  kind: "upload",
  ticket: TICKET,
  offset: 0,
  base64: "",
  done: false,
  digest: DIGEST,
};

async function send(
  harness: Harness,
  request: object,
): Promise<Record<string, unknown>> {
  return harness.service.receive("conn", pagesRequest(request));
}

async function uploading(
  configure: (harness: Harness) => void,
): Promise<{ harness: Harness; answer: Record<string, unknown> }> {
  const harness = build();
  await opened(harness);
  harness.api.verify.mockResolvedValue({ run: { reach: "full" } });
  mocks.uploads.fileName.mockReturnValue("named.txt");
  configure(harness);
  return { harness, answer: await send(harness, UPLOAD) };
}

function uploaded(overrides: object = {}): object {
  return {
    link: "/agent-assets/asset-1",
    expiresAt: null,
    fileName: "out.txt",
    contentType: "text/plain",
    size: 3,
    ...overrides,
  };
}

describe("uploads", () => {
  it("refuses sessions without full reach and reports the file", async () => {
    const harness = build();
    await opened(harness);
    mocks.uploads.fileName.mockReturnValue("named.txt");
    harness.api.verify.mockResolvedValueOnce({ run: { reach: "read" } });
    harness.api.verify.mockResolvedValueOnce({});

    for (let attempt = 0; attempt < 2; attempt += 1)
      await expect(send(harness, UPLOAD)).resolves.toMatchObject({
        ok: false,
        error: "plan_access_denied",
        assetFailure: {
          id: "output",
          name: "named.txt",
          cause: "plan_access_denied",
        },
      });
  });

  it("returns the progress of an unfinished upload without evidence", async () => {
    const { harness, answer } = await uploading(() =>
      mocks.uploads.receive.mockResolvedValue({ offset: 4 }),
    );

    expect(answer).toMatchObject({ ok: true, result: { offset: 4 } });
    expect(harness.dependencies.evidence.write).toHaveBeenCalledTimes(1);
  });

  it("records a finished upload as uploaded or staged", async () => {
    const permanent = await uploading(() =>
      mocks.uploads.receive.mockResolvedValue(uploaded()),
    );
    const temporary = await uploading(() =>
      mocks.uploads.receive.mockResolvedValue(uploaded({ expiresAt: 5 })),
    );
    const entry = (outcome: string): object => ({
      parameter: "output",
      name: "out.txt",
      type: "text/plain",
      size: 3,
      digest: DIGEST,
      asset: { source: "agent", id: "asset-1", link: "/agent-assets/asset-1" },
      representation: "original",
      outcome,
    });

    expect(written(permanent.harness, 1)).toEqual({
      pages: "active",
      events: [],
      files: [entry("uploaded")],
    });
    expect(written(temporary.harness, 1)).toMatchObject({
      files: [entry("staged")],
    });
  });

  it("replaces only an identical earlier record of the same outcome", async () => {
    const { harness } = await uploading(() =>
      mocks.uploads.receive.mockResolvedValue(uploaded()),
    );
    const same = {
      asset: { link: "/agent-assets/asset-1" },
      outcome: "uploaded",
    };
    const staged = {
      asset: { link: "/agent-assets/asset-1" },
      outcome: "staged",
    };
    const otherLink = {
      asset: { link: "/agent-assets/other" },
      outcome: "uploaded",
    };
    const bare = { outcome: "input" };

    const result = written(harness, 1, {
      events: [{ tool: "x" }],
      files: [same, staged, otherLink, bare],
    }) as { files: unknown[]; events: unknown[] };

    expect(result.files.slice(0, 3)).toEqual([staged, otherLink, bare]);
    expect(result.files).toHaveLength(4);
    expect(result.events).toEqual([{ tool: "x" }]);
  });

  it("records nothing for a link that is no Pages asset", async () => {
    const { harness, answer } = await uploading(() =>
      mocks.uploads.receive.mockResolvedValue(
        uploaded({ link: "https://x/y" }),
      ),
    );

    expect(answer).toMatchObject({ ok: true });
    expect(harness.dependencies.evidence.write).toHaveBeenCalledTimes(1);
  });
});

describe("upload failures", () => {
  it("names the file of an agent error", async () => {
    const { answer } = await uploading(() =>
      mocks.uploads.receive.mockRejectedValue(
        new AgentError("parameter_asset_unavailable"),
      ),
    );

    expect(answer).toEqual({
      version: 1,
      type: "pages-result",
      requestId: REQUEST_UUID,
      ok: false,
      error: "parameter_asset_unavailable",
      assetFailure: {
        id: "output",
        name: "named.txt",
        cause: "parameter_asset_unavailable",
      },
    });
  });

  it("maps operation errors to asset causes", async () => {
    const expected: [AgentOperationError["code"], string][] = [
      ["CONFLICT", "parameter_asset_conflict"],
      ["FORBIDDEN", "parameter_asset_write_denied"],
      ["INVALID_REQUEST", "parameter_asset_output_invalid"],
      ["NOT_FOUND", "parameter_asset_unavailable"],
      ["PAYLOAD_TOO_LARGE", "parameter_assets_too_large"],
      ["AMBIGUOUS", "parameter_asset_unavailable"],
    ];

    for (const [code, cause] of expected) {
      const { answer } = await uploading(() =>
        mocks.uploads.receive.mockRejectedValue(new AgentOperationError(code)),
      );
      expect(answer).toMatchObject({
        ok: false,
        error: cause,
        assetFailure: { id: "output", name: "named.txt", cause },
      });
    }
  });

  it("falls back to the generic failure for other errors", async () => {
    mocks.assetFailure.mockReturnValue({ assetFailure: { id: "generic" } });
    const crashed = new Error("crash");

    const { answer } = await uploading(() =>
      mocks.uploads.receive.mockRejectedValue(crashed),
    );

    expect(answer).toMatchObject({
      error: "plan_mcp_unavailable",
      assetFailure: { id: "generic" },
    });
    expect(mocks.assetFailure).toHaveBeenCalledWith(crashed);
  });

  it("uses the generic failure before an attempt is known", async () => {
    mocks.assetFailure.mockReturnValue({ assetFailure: { id: "generic" } });
    const harness = build();
    harness.dependencies.runners.pagesJob.mockResolvedValue(pagesJob());

    await expect(send(harness, UPLOAD)).resolves.toMatchObject({
      assetFailure: { id: "generic" },
    });
  });
});

const LINK = "/agent-assets/asset-1";

function stored(overrides: object = {}): object {
  return {
    fileName: "f.txt",
    size: 10,
    bytes: Buffer.from("0123456789"),
    content: { type: "text", representation: "text-extract", text: "extract" },
    original: {},
    ...overrides,
  };
}

async function downloading(
  file: object = stored(),
  remote = makeRemote(),
): Promise<Harness> {
  const harness = build();
  await opened(harness, remote);
  harness.api.downloadAsset.mockResolvedValue(file);
  mocks.remoteFile.mockImplementation(
    (
      parameter: string,
      asset: object,
      source: { fileName: string; original: object },
    ) => ({
      parameter,
      name: source.fileName,
      size: 10,
      digest: "d".repeat(64),
      asset,
    }),
  );
  return harness;
}

function download(
  harness: Harness,
  overrides: object = {},
): Promise<Record<string, unknown>> {
  return send(harness, {
    kind: "download",
    link: LINK,
    offset: 0,
    ...overrides,
  });
}

describe("downloads", () => {
  it("serves a chunk with its metadata and text extract", async () => {
    const harness = await downloading();

    const answer = await download(harness);

    expect(answer).toMatchObject({
      ok: true,
      result: {
        base64: Buffer.from("0123").toString("base64"),
        size: 10,
        done: false,
        file: { name: "f.txt", textExtract: "extract" },
      },
    });
    expect(harness.api.downloadAsset).toHaveBeenCalledWith(
      "token",
      LINK,
      undefined,
    );
    expect(written(harness, 1)).toMatchObject({
      pages: "active",
      files: [{ name: "f.txt" }],
    });
  });

  it("finishes at the end of the file and withholds other content", async () => {
    const plain = await downloading(
      stored({ content: { type: "text", representation: "text" } }),
    );
    const binary = await downloading(stored({ content: { type: "file" } }));

    await expect(download(plain, { offset: 8 })).resolves.toMatchObject({
      result: { done: true, base64: Buffer.from("89").toString("base64") },
    });
    await expect(download(binary)).resolves.toMatchObject({ ok: true });
    const answer = (await download(plain)) as { result: { file: object } };
    expect(answer.result.file).toMatchObject({ textExtract: undefined });
  });
});

describe("pinned downloads", () => {
  it("pins a file after its first read and keeps the pinned digest", async () => {
    const harness = await downloading();

    await download(harness, { digest: "b".repeat(64) });
    await download(harness, { digest: "c".repeat(64) });

    expect(harness.api.downloadAsset).toHaveBeenNthCalledWith(
      1,
      "token",
      LINK,
      "b".repeat(64),
    );
    expect(harness.api.downloadAsset).toHaveBeenNthCalledWith(
      2,
      "token",
      LINK,
      "d".repeat(64),
    );
  });

  it("replaces the record of a re-read file and keeps other records", async () => {
    const harness = await downloading();
    await download(harness);

    const result = written(harness, 1, {
      events: [],
      files: [
        { asset: { link: LINK }, parameter: "tool" },
        { asset: { link: LINK }, parameter: "other" },
        { asset: { link: "/agent-assets/else" }, parameter: "tool" },
        { parameter: "tool" },
      ],
    }) as { files: unknown[] };

    expect(result.files).toHaveLength(4);
    expect(result.files.at(-1)).toMatchObject({ name: "f.txt" });
  });
});

describe("download limits", () => {
  it("refuses links that are not exact Pages assets", async () => {
    const harness = await downloading();

    for (const link of [
      "https://example.invalid/x",
      "https://h/agent-assets/a",
    ])
      await expect(download(harness, { link })).resolves.toMatchObject({
        ok: false,
        error: "parameter_asset_reference_unsupported",
      });
  });

  it("bounds the number of files and their total size", async () => {
    mocks.assetFailure.mockReturnValue({});
    const many = makeRemote({
      parameters: { assets: Array.from({ length: 64 }), tickets: {} },
    });
    const crowded = await downloading(stored(), many);
    const huge = await downloading(stored({ size: 11 * 1024 * 1024 }));

    for (const harness of [crowded, huge])
      await expect(download(harness)).resolves.toMatchObject({
        ok: false,
        error: "parameter_assets_too_large",
      });
    expect(mocks.assetFailure).toHaveBeenCalledWith(
      expect.any(AgentAssetError),
    );
  });

  it("sums the earlier downloads against the total budget", async () => {
    const harness = await downloading();
    await download(harness);
    harness.api.downloadAsset.mockResolvedValue(
      stored({ size: 10 * 1024 * 1024 }),
    );

    await expect(
      download(harness, { link: "/agent-assets/asset-2" }),
    ).resolves.toMatchObject({
      ok: false,
      error: "parameter_assets_too_large",
    });
    harness.api.downloadAsset.mockResolvedValue(stored());
    await expect(
      download(harness, { link: "/agent-assets/asset-3" }),
    ).resolves.toMatchObject({ ok: true });
  });

  it("refuses an offset behind the end of the file", async () => {
    const harness = await downloading();

    await expect(download(harness, { offset: 11 })).resolves.toMatchObject({
      ok: false,
      error: "parameter_asset_unavailable",
    });
  });
});
