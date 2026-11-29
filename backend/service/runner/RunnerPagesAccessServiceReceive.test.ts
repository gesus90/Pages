import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { TOOL_ENTRIES } from "@/definition/AgentTools/ToolCatalog";

import { RunnerPagesAccessService } from "./RunnerPagesAccessService";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { RemotePlanStep } from "@/backend/service/agents/AgentPlanRemoteExecution";
import type { RunnerJob } from "@/definition/RunnerProtocol";
import type { AgentOperationDetails } from "@/definition/PagesAgentOperations";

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

function toolName(operation: string): string {
  const entry = TOOL_ENTRIES.find(
    (candidate) => candidate.operation === operation,
  );
  if (!entry) throw new Error(`no tool for ${operation}`);
  return entry.tool.name;
}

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

function jobWithPlan(plan: object): RunnerJob {
  return pagesJob({ plan: plan as unknown as RunnerJob["plan"] });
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

async function send(
  harness: Harness,
  request: object,
): Promise<Record<string, unknown>> {
  return harness.service.receive("conn", pagesRequest(request));
}

const LEASE = { kind: "lease" };

describe("receive framing", () => {
  it("rejects malformed and oversized requests outright", async () => {
    const harness = build();

    await expect(
      harness.service.receive("conn", { version: 2 }),
    ).rejects.toThrow();
    await expect(
      send(harness, {
        kind: "call",
        name: "tool",
        arguments: { text: "x".repeat(1_600_000) },
      }),
    ).rejects.toThrow("Remote Pages request too large");
  });

  it("answers managed jobs through the managed access", async () => {
    const harness = build({ hasManaged: true });
    harness.dependencies.runners.pagesJob.mockResolvedValue(
      jobWithPlan({ attemptId: ATTEMPT_ID, managed: true }),
    );

    await expect(send(harness, LEASE)).resolves.toEqual({
      version: 1,
      type: "pages-result",
      requestId: REQUEST_UUID,
      ok: true,
      result: "managed-result",
    });
    expect(harness.dependencies.managed?.receive).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: JOB_UUID }),
      LEASE,
    );
  });

  it("refuses managed jobs without managed access", async () => {
    const harness = build();
    harness.dependencies.runners.pagesJob.mockResolvedValue(
      jobWithPlan({ attemptId: ATTEMPT_ID, managed: true }),
    );

    await expect(send(harness, LEASE)).resolves.toMatchObject({
      ok: false,
      error: "plan_mcp_unavailable",
    });
  });

  it("reports the code of an agent error and hides every other failure", async () => {
    const harness = build();
    harness.dependencies.runners.pagesJob.mockRejectedValueOnce(
      new AgentError("plan_access_denied"),
    );
    harness.dependencies.runners.pagesJob.mockRejectedValueOnce(
      new Error("boom"),
    );

    await expect(send(harness, LEASE)).resolves.toMatchObject({
      ok: false,
      error: "plan_access_denied",
    });
    await expect(send(harness, LEASE)).resolves.toMatchObject({
      ok: false,
      error: "plan_mcp_unavailable",
    });
  });
});

describe("access verification", () => {
  async function refused(
    prepare: (harness: Harness) => Promise<void> | void,
  ): Promise<Record<string, unknown>> {
    const harness = build();
    await opened(harness);
    await prepare(harness);
    return send(harness, LEASE);
  }

  function runWith(overrides: object): AgentPlanRun {
    return makeRun(overrides);
  }

  it("answers a live step", async () => {
    const harness = build();
    await opened(harness);

    await expect(send(harness, LEASE)).resolves.toEqual({
      version: 1,
      type: "pages-result",
      requestId: REQUEST_UUID,
      ok: true,
      result: { active: true },
    });
    expect(harness.dependencies.parameters.authorize).toHaveBeenCalledWith(
      "user",
      expect.anything(),
      { projectId: "project", target: { connectionId: "conn" } },
    );
  });

  it("refuses jobs without an open capability", async () => {
    const harness = build();
    harness.dependencies.runners.pagesJob.mockResolvedValue(pagesJob());
    const planless = build();
    planless.dependencies.runners.pagesJob.mockResolvedValue(
      pagesJob({ plan: undefined }),
    );

    await expect(send(harness, LEASE)).resolves.toMatchObject({
      error: "plan_mcp_unavailable",
    });
    await expect(send(planless, LEASE)).resolves.toMatchObject({
      error: "plan_mcp_unavailable",
    });
  });

  it("refuses an expired capability", async () => {
    const harness = build();
    harness.dependencies.credentials.issue.mockResolvedValue({
      token: "token",
      expiresAt: Date.now() - 1,
    });
    await opened(harness);

    await expect(send(harness, LEASE)).resolves.toMatchObject({
      error: "plan_mcp_unavailable",
    });
  });

  it("refuses runs and steps that are no longer live", async () => {
    const pending = [
      { id: STEP_ID, status: "pending", execution: { attemptId: ATTEMPT_ID } },
    ];
    const foreign = [
      { id: STEP_ID, status: "running", execution: { attemptId: "other" } },
    ];
    const unrelated = [{ id: "other", status: "running" }];
    const finished = [
      null,
      runWith({ status: "completed" }),
      runWith({ stopRequested: true }),
      runWith({ steps: pending }),
      runWith({ steps: foreign }),
      runWith({ steps: unrelated }),
    ];

    for (const run of finished)
      await expect(
        refused((harness) => {
          harness.dependencies.runs.find.mockResolvedValue(run);
        }),
      ).resolves.toMatchObject({ ok: false, error: "plan_mcp_unavailable" });
    await expect(
      refused((harness) => {
        harness.dependencies.runs.find.mockResolvedValue(
          runWith({ status: "pausing" }),
        );
      }),
    ).resolves.toMatchObject({ ok: true });
  });

  it("refuses an executor without the right to run the plan", async () => {
    await expect(
      refused(() => {
        mocks.canRun.mockReturnValue(false);
      }),
    ).resolves.toMatchObject({ ok: false, error: "plan_access_denied" });
  });
});

describe("request dispatch", () => {
  it("serves parameter manifests and file chunks", async () => {
    const harness = build();
    await opened(harness);
    mocks.files.manifest.mockResolvedValue({ files: [] });
    mocks.files.chunk.mockResolvedValue({ base64: "" });

    await expect(send(harness, { kind: "prepare" })).resolves.toMatchObject({
      result: { files: [] },
    });
    await expect(
      send(harness, { kind: "asset", index: 0, offset: 0 }),
    ).resolves.toMatchObject({ result: { base64: "" } });
    expect(mocks.files.chunk).toHaveBeenCalledWith(
      expect.objectContaining({ token: "token" }),
      { kind: "asset", index: 0, offset: 0 },
    );
  });

  it("lists the tools of the verified session", async () => {
    const harness = build();
    await opened(harness);
    harness.api.handle.mockResolvedValueOnce({ tools: ["read"] });
    harness.api.handle.mockResolvedValueOnce({ other: true });
    mocks.stepTools.mockReturnValue([{ name: "read" }]);

    await expect(send(harness, { kind: "list" })).resolves.toMatchObject({
      result: { tools: [{ name: "read" }] },
    });
    expect(harness.api.handle).toHaveBeenCalledWith("token", {
      operation: "verify",
    });
    await expect(send(harness, { kind: "list" })).resolves.toMatchObject({
      ok: false,
      error: "plan_mcp_unavailable",
    });
  });

  it("refuses unsupported kinds and steps that lost their parameters", async () => {
    const harness = build();
    const remote = await opened(harness);

    await expect(
      send(harness, { kind: "turn-context" }),
    ).resolves.toMatchObject({
      error: "plan_mcp_unavailable",
    });
    Object.assign(remote, { parameters: undefined });
    await expect(send(harness, LEASE)).resolves.toMatchObject({
      error: "plan_mcp_unavailable",
    });
  });
});

const uploadTool = toolName("assets.upload.prepare");
const reportTool = toolName("run.step.report");
const progressTool = toolName("run.step.progress");
const plainTool = toolName("chat.sessions.list");

async function calling(
  name: string,
  configure: (harness: Harness) => void = () => {},
  args: Record<string, unknown> = {},
): Promise<{ harness: Harness; answer: Record<string, unknown> }> {
  const harness = build();
  await opened(harness);
  configure(harness);
  const answer = await send(harness, { kind: "call", name, arguments: args });
  return { harness, answer };
}

describe("tool calls", () => {
  it("refuses unknown tools", async () => {
    const { answer } = await calling("no_such_tool");

    expect(answer).toMatchObject({ ok: false, error: "plan_mcp_unavailable" });
  });

  it("runs a tool and records an audited success", async () => {
    const { harness, answer } = await calling(
      plainTool,
      (target) => target.api.handle.mockResolvedValue({ result: 1 }),
      { ticketId: "PAG-1" },
    );

    expect(answer).toMatchObject({ ok: true, result: { result: 1 } });
    expect(harness.api.handle).toHaveBeenCalledWith("token", {
      operation: "chat.sessions.list",
      parameters: { ticketId: "PAG-1" },
    });
    expect(mocks.uploads.register).not.toHaveBeenCalled();
    expect(written(harness, 1)).toMatchObject({
      pages: "active",
      files: [],
      events: [{ tool: plainTool, target: "TARGET", result: "ok" }],
    });
    expect(
      written(harness, 1, { files: [1], events: [{ tool: "earlier" }] }),
    ).toMatchObject({
      files: [1],
      events: [{ tool: "earlier" }, { tool: plainTool }],
    });
  });

  it("remembers the ticket of an upload preparation", async () => {
    const answered = { result: { ticket: "ticket-1" } };

    await calling(
      uploadTool,
      (target) => target.api.handle.mockResolvedValue(answered),
      {
        fileName: "a.txt",
      },
    );

    expect(mocks.uploads.register).toHaveBeenCalledWith(
      ATTEMPT_ID,
      "ticket-1",
      "ticket-1",
      "a.txt",
    );
  });
});

describe("tool call failures", () => {
  it("reports a refusal as denied and any other failure as failed", async () => {
    const forbidden = await calling(plainTool, (target) =>
      target.api.handle.mockRejectedValue(new AgentOperationError("FORBIDDEN")),
    );
    const conflict = await calling(plainTool, (target) =>
      target.api.handle.mockRejectedValue(new AgentOperationError("CONFLICT")),
    );
    const crashed = await calling(plainTool, (target) =>
      target.api.handle.mockRejectedValue(new Error("crash")),
    );

    expect(forbidden.answer).toMatchObject({
      result: { isError: true, code: "FORBIDDEN" },
    });
    expect(written(forbidden.harness, 1)).toMatchObject({
      events: [{ result: "denied" }],
    });
    expect(conflict.answer).toMatchObject({ result: { code: "CONFLICT" } });
    expect(written(conflict.harness, 1)).toMatchObject({
      events: [{ result: "failed" }],
    });
    expect(crashed.answer).toMatchObject({ result: { code: "FORBIDDEN" } });
    expect(written(crashed.harness, 1)).toMatchObject({
      events: [{ result: "failed" }],
    });
  });

  it("explains refused step reports and progress, but nothing else", async () => {
    const details = { reason: "fix it" } as unknown as AgentOperationDetails;
    const refuse = (target: Harness): void => {
      target.api.handle.mockRejectedValue(
        new AgentOperationError("INVALID_REQUEST", details),
      );
    };

    const report = await calling(reportTool, refuse);
    const progress = await calling(progressTool, refuse);
    const plain = await calling(plainTool, refuse);

    expect(report.answer).toMatchObject({ result: { details } });
    expect(progress.answer).toMatchObject({ result: { details } });
    expect(plain.answer.result).not.toHaveProperty("details");
  });

  it("fails when the step lost its execution", async () => {
    const harness = build();
    const bare = makeRun({ steps: [{ id: STEP_ID, status: "running" }] });
    await harness.service.open(bare, makeRemote(), ATTEMPT_ID);
    harness.dependencies.runners.pagesJob.mockResolvedValue(pagesJob());
    harness.api.handle.mockResolvedValue({});

    await expect(
      send(harness, { kind: "call", name: plainTool, arguments: {} }),
    ).resolves.toMatchObject({ ok: false, error: "plan_context_changed" });
  });
});
