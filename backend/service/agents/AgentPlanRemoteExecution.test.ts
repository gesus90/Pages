import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanRemoteExecution } from "./AgentPlanRemoteExecution";
import { requiresRemoteAcceptance } from "./AgentPlanRemoteAcceptance";
import { isOriginalRemoteJob } from "./AgentPlanRemoteCancellation";
import { prepareRemoteAgentCommand } from "./AgentPlanRemoteAgentPreparation";
import {
  recoverRunnerRunInBatch,
  runRemoteCleanupPass,
} from "./AgentPlanRemoteCleanupPass";
import {
  remoteScriptCommand,
  remoteTextInputs,
} from "./AgentPlanRemoteCommand";
import { remoteContinuationCommand } from "./AgentPlanRemoteContinuation";
import { validateRemoteModel } from "./AgentPlanRemoteModelAccess";
import { observeRemoteAttempt } from "./AgentPlanRemoteObservation";
import { withRemoteProgress } from "./AgentPlanRemoteProgress";
import { resolvedRemoteCommand } from "./AgentPlanRemoteResolvedCommand";
import { requireRemoteRunResources } from "./AgentPlanRemoteTargets";
import { AgentPlanRunnerDetachedError } from "./AgentPlanRunnerDetach";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

const hoisted = vi.hoisted(() => ({
  preparationArgs: undefined as
    Record<string, (...a: never[]) => unknown> | undefined,
  preparation: {
    authorizeScript: vi.fn(),
    prepareGroupSession: vi.fn(),
    prepareSession: vi.fn(),
  },
  settle: vi.fn(),
  sourcesRead: vi.fn(),
  sourcesArgs: undefined as object | undefined,
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/agents/AgentPlanContentDigest", () => ({
  planContentDigest: (value: unknown) => JSON.stringify(value),
}));
vi.mock("@/definition/AgentPlanRemoteCloseout", () => ({
  isRemoteCloseoutUnconfirmed: (step: { unconfirmed?: boolean }) =>
    step.unconfirmed === true,
}));
vi.mock("@/definition/RunnerExecution", () => ({
  MAX_RUNNER_PROMPT_CHARACTERS: 20,
  runnerExecutionSchema: { parse: (value: unknown) => value },
}));
vi.mock("./AgentTicketAssetService", () => ({
  STREAMED_ASSET_REASON: "streamed",
}));
vi.mock("./AgentPlanRemoteDispatch", () => ({
  CANCELLED_BEFORE_DISPATCH: { status: "cancelled" },
}));
vi.mock("./AgentPlanRemoteAcceptance", () => ({
  completedGatedRemote: vi.fn(),
  remoteAssessmentTerms: vi.fn(),
  requiresRemoteAcceptance: vi.fn(),
}));
vi.mock("./AgentPlanRemoteCancellation", () => ({
  isOriginalRemoteJob: vi.fn(),
}));
vi.mock("./AgentPlanRemoteAgentPreparation", () => ({
  prepareRemoteAgentCommand: vi.fn(),
}));
vi.mock("./AgentPlanRemoteCleanupPass", () => ({
  recoverRunnerRunInBatch: vi.fn(),
  runRemoteCleanupPass: vi.fn(),
}));
vi.mock("./AgentPlanRemoteClaim", () => ({ claimRemoteJob: vi.fn() }));
vi.mock("./AgentPlanRemoteCommand", () => ({
  remoteScriptCommand: vi.fn(),
  remoteTextInputs: vi.fn(),
}));
vi.mock("./AgentPlanRemoteContinuation", () => ({
  remoteContinuationCommand: vi.fn(),
}));
vi.mock("./AgentPlanRemoteModelAccess", () => ({
  localPlanModelSteps: vi.fn(),
  validateRemoteModel: vi.fn(),
}));
vi.mock("./AgentPlanRemoteObservation", () => ({
  observeRemoteAttempt: vi.fn(),
}));
vi.mock("./AgentPlanRemoteProgress", () => ({ withRemoteProgress: vi.fn() }));
vi.mock("./AgentPlanRemoteResolvedCommand", () => ({
  requireRemoteResultPayload: vi.fn(),
  resolvedRemoteCommand: vi.fn(),
}));
vi.mock("./AgentPlanRemoteTargets", () => ({
  requireRemoteRunResources: vi.fn(),
}));
vi.mock("./AgentPlanRetryNotice", () => ({ planRetryNotice: vi.fn() }));
vi.mock("./AgentPlanRunnerRemotePreparation", () => ({
  AgentPlanRunnerRemotePreparation: class {
    public constructor(args: Record<string, (...a: never[]) => unknown>) {
      hoisted.preparationArgs = args;
    }
    /**
     *
     */
    public authorizeScript(...args: unknown[]): unknown {
      return hoisted.preparation.authorizeScript(...args);
    }
    /**
     *
     */
    public prepareGroupSession(...args: unknown[]): unknown {
      return hoisted.preparation.prepareGroupSession(...args);
    }
    /**
     *
     */
    public prepareSession(...args: unknown[]): unknown {
      return hoisted.preparation.prepareSession(...args);
    }
  },
}));
vi.mock("./AgentPlanRemoteSettlement", () => ({
  AgentPlanRemoteSettlement: class {
    /**
     *
     */
    public settle(...args: unknown[]): unknown {
      return hoisted.settle(...args);
    }
  },
}));
vi.mock("./AgentPlanRemoteSources", () => ({
  AgentPlanRemoteSources: class {
    public constructor(args: object) {
      hoisted.sourcesArgs = args;
    }
    /**
     *
     */
    public read(...args: unknown[]): unknown {
      return hoisted.sourcesRead(...args);
    }
  },
}));

const target = { connectionId: "conn", workspaceId: "ws", path: "/ws" };
const remoteStep = {
  id: "s1",
  type: "agent",
  executionTarget: { kind: "remote", workspaceId: "ws" },
  configuration: { runnerRoute: true },
};

const run = stubOf({
  id: "run-1",
  userId: "u",
  planId: "plan-1",
  steps: [
    {
      id: "s1",
      execution: {
        attemptId: "att",
        target: { kind: "remote", connectionId: "conn" },
      },
    },
  ],
});

function remoteOf(overrides: Record<string, unknown> = {}): never {
  return stubOf({
    step: remoteStep,
    target,
    command: { pagesAccess: 1, program: { kind: "agent", prompt: "p" } },
    ...overrides,
  });
}

interface Fixture {
  readonly remote: AgentPlanRemoteExecution;
  readonly d: Record<string, Record<string, ReturnType<typeof vi.fn>>>;
}

function dependenciesOf(input: unknown): Fixture["d"] {
  return input as Fixture["d"];
}

function fixtureOf(overrides: Record<string, unknown> = {}): Fixture {
  const d = dependenciesOf({
    targets: { list: vi.fn().mockResolvedValue([target]), choices: vi.fn() },
    access: { require: vi.fn().mockResolvedValue({ projectId: "project" }) },
    runners: {
      ready: vi.fn().mockResolvedValue(["node"]),
      supportsPagesAccess: vi.fn().mockReturnValue(true),
      supportsAssetFiles: vi.fn().mockReturnValue(true),
      supportsLargeAssetFiles: vi.fn().mockReturnValue(false),
      supportsContinuation: vi.fn().mockReturnValue(true),
      supportsExactResultPayload: vi.fn().mockReturnValue(true),
      cancel: vi.fn(),
      progress: vi.fn(),
      pauseExecution: vi.fn(),
    },
    runs: { find: vi.fn(), update: vi.fn() },
    parameters: { prepare: vi.fn(), authorize: vi.fn() },
    pages: { open: vi.fn(), close: vi.fn() },
    stepReports: { open: vi.fn() },
    tasks: {},
    provider: {},
    authorizeLocal: vi.fn(),
    ...overrides,
  });
  return { d, remote: new AgentPlanRemoteExecution(d as never) };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(remoteContinuationCommand).mockImplementation((command) => command);
  vi.mocked(resolvedRemoteCommand).mockResolvedValue(
    stubOf({
      pagesAccess: 1,
      program: { kind: "agent", prompt: "prompt" },
    }),
  );
  hoisted.settle.mockImplementation(async (...[, , result]) => result);
});

describe("delegation", () => {
  it("delegates sources and session preparation", async () => {
    const { remote, d } = fixtureOf();
    hoisted.sourcesRead.mockResolvedValue("sources");
    expect(await remote.sources("u", "p", ["w"])).toBe("sources");
    expect(hoisted.sourcesArgs).toBe(d);
    await remote.authorizeScript(run, stubOf({}), stubOf({}));
    await remote.prepareGroupSession(run, stubOf({}), "g");
    await remote.prepareSession(run, stubOf({}), stubOf({}));
    expect(hoisted.preparation.authorizeScript).toHaveBeenCalled();
    expect(hoisted.preparation.prepareGroupSession).toHaveBeenCalled();
    expect(hoisted.preparation.prepareSession).toHaveBeenCalled();
  });

  it("validates models through the model access", async () => {
    const { remote } = fixtureOf();
    vi.mocked(validateRemoteModel).mockResolvedValue(undefined);
    await remote.validateModel("u", { projectId: "p" }, remoteStep as never);
    expect(validateRemoteModel).toHaveBeenCalledWith(
      remote,
      "u",
      { projectId: "p" },
      remoteStep,
    );
  });

  it("gives its preparation the callbacks of the execution", async () => {
    const { remote } = fixtureOf();
    const args = hoisted.preparationArgs;
    vi.mocked(validateRemoteModel).mockResolvedValue(undefined);
    expect(
      await args?.target?.(
        "u" as never,
        stubOf({ projectId: "p" }),
        remoteStep as never,
      ),
    ).toBe(target);
    await args?.validateModel?.(
      "u" as never,
      stubOf({ projectId: "p" }),
      remoteStep as never,
    );
    expect(validateRemoteModel).toHaveBeenCalled();
    vi.mocked(remoteTextInputs).mockReturnValue({});
    vi.mocked(remoteScriptCommand).mockReturnValue(stubOf({}));
    await args?.prepare?.(
      "u" as never,
      stubOf({ revision: 1, projectId: "p" }),
      stubOf({
        id: "x",
        type: "script",
        executionTarget: remoteStep.executionTarget,
      }),
      stubOf([]),
    );
    expect(remote).toBeDefined();
  });

  it("requires reads and cleans up through the helpers", async () => {
    const { remote, d } = fixtureOf();
    await remote.requireRead("u", stubOf({}));
    expect(requireRemoteRunResources).toHaveBeenCalledWith(d.targets, "u", {});
    vi.mocked(runRemoteCleanupPass).mockResolvedValue("view" as never);
    expect(await remote.cleanupPass(run)).toBe("view");
  });
});

describe("reconcileCloseout", () => {
  it("returns the stored run, or the given one when none is stored", async () => {
    const { remote, d } = fixtureOf();
    const open = stubOf({ id: "run", runnerJobs: [] });
    vi.mocked(recoverRunnerRunInBatch).mockResolvedValue(open);
    const stored = { id: "run", runnerJobs: [], status: "failed" };
    vi.mocked(d.runs.find).mockResolvedValueOnce(undefined);
    vi.mocked(d.runs.find).mockResolvedValueOnce(stored);
    expect(await remote.reconcileCloseout(open)).toBe(stored);
    vi.mocked(d.runs.find).mockResolvedValue(undefined);
    expect(await remote.reconcileCloseout(open)).toBe(open);
    expect(recoverRunnerRunInBatch).toHaveBeenCalledTimes(2);
  });
});

describe("prepare", () => {
  const plan = stubOf({ revision: 3, projectId: "project" });

  it("freezes a script step", async () => {
    const { remote } = fixtureOf({ parameters: undefined });
    vi.mocked(remoteTextInputs).mockReturnValue({ a: "1" });
    vi.mocked(remoteScriptCommand).mockReturnValue(stubOf({ script: true }));
    const script = stubOf({
      id: "x",
      type: "script",
      executionTarget: remoteStep.executionTarget,
    });
    expect(await remote.prepare("u", plan, script, [])).toEqual({
      step: script,
      target,
      command: { script: true },
      inputs: { a: "1" },
    });
    expect(vi.mocked(remoteScriptCommand).mock.calls[0]?.[3]).toEqual({
      version: 1,
      revision: 3,
      workspace: "/ws",
      outputBytes: 65536,
      input: '{"a":"1"}',
    });
  });

  it("freezes an agent step with parameters and contract", async () => {
    const { remote, d } = fixtureOf();
    d.parameters?.prepare?.mockResolvedValue({
      values: {
        a: { type: "text", text: "x" },
        b: { type: "asset" },
        c: undefined,
      },
      assets: [],
    });
    vi.mocked(prepareRemoteAgentCommand).mockResolvedValue(
      stubOf({
        command: { agent: true },
        acceptanceContract: { contract: 1 },
      }),
    );
    const result = await remote.prepare("u", plan, remoteStep as never, []);
    expect(result).toMatchObject({
      inputs: { a: "x" },
      command: { agent: true },
      acceptanceContract: { contract: 1 },
      parameters: { assets: [] },
    });
    const call = vi.mocked(prepareRemoteAgentCommand).mock.calls[0]?.[0];
    expect(call?.basis).toMatchObject({ pagesAccess: 1 });
    await call?.validateModel("u", plan, remoteStep as never);
    expect(validateRemoteModel).toHaveBeenCalled();
    const files = (assets: { file: { modelContent: string } }[]): boolean =>
      call?.canReceiveFiles(target as never, stubOf({ assets }));
    expect(files([])).toBe(true);
    expect(files([{ file: { modelContent: "streamed" } }])).toBe(false);
    d.runners?.supportsLargeAssetFiles?.mockReturnValue(true);
    expect(files([{ file: { modelContent: "streamed" } }])).toBe(true);
    d.runners?.supportsAssetFiles?.mockReturnValue(false);
    expect(files([])).toBe(false);
  });
});

describe("prepare without optional parts", () => {
  const plan = stubOf({ revision: 3, projectId: "project" });

  it("omits optional parts and Pages access when unavailable", async () => {
    const { remote, d } = fixtureOf({ pages: undefined });
    d.parameters?.prepare?.mockResolvedValue(undefined);
    vi.mocked(remoteTextInputs).mockReturnValue({});
    vi.mocked(prepareRemoteAgentCommand).mockResolvedValue(
      stubOf({
        command: {},
      }),
    );
    const result = await remote.prepare("u", plan, remoteStep as never, []);
    expect(result).not.toHaveProperty("parameters");
    expect(result).not.toHaveProperty("acceptanceContract");
    expect(
      vi.mocked(prepareRemoteAgentCommand).mock.calls[0]?.[0].basis,
    ).not.toHaveProperty("pagesAccess");
  });

  it.each([
    ["no route", { ...remoteStep, configuration: {} }],
    ["no configuration", { ...remoteStep, configuration: undefined }],
  ])("does not use Pages access with %s", async (...[, step]) => {
    const { remote } = fixtureOf({ parameters: undefined });
    vi.mocked(remoteTextInputs).mockReturnValue({});
    vi.mocked(prepareRemoteAgentCommand).mockResolvedValue(
      stubOf({ command: {} }),
    );
    await remote.prepare("u", plan, step as never, []);
    expect(
      vi.mocked(prepareRemoteAgentCommand).mock.calls[0]?.[0].basis,
    ).not.toHaveProperty("pagesAccess");
  });

  it("does not use Pages access without runner support", async () => {
    const { remote, d } = fixtureOf({ parameters: undefined });
    d.runners?.supportsPagesAccess?.mockReturnValue(false);
    vi.mocked(remoteTextInputs).mockReturnValue({});
    vi.mocked(prepareRemoteAgentCommand).mockResolvedValue(
      stubOf({ command: {} }),
    );
    await remote.prepare("u", plan, remoteStep as never, []);
    expect(
      vi.mocked(prepareRemoteAgentCommand).mock.calls[0]?.[0].basis,
    ).not.toHaveProperty("pagesAccess");
  });

  it("refuses unavailable targets and runners", async () => {
    const { remote, d } = fixtureOf();
    await expect(
      remote.prepare("u", plan, stubOf({ id: "x", type: "agent" }), []),
    ).rejects.toThrow();
    d.targets?.list?.mockResolvedValue([]);
    await expect(
      remote.prepare("u", plan, remoteStep as never, []),
    ).rejects.toThrow();
    d.targets?.list?.mockResolvedValue([target]);
    d.runners?.ready?.mockRejectedValue(new Error("offline"));
    await expect(
      remote.prepare("u", plan, remoteStep as never, []),
    ).rejects.toThrow();
  });
});

describe("observe", () => {
  it("reattaches with the callbacks of the execution", async () => {
    const { remote, d } = fixtureOf();
    vi.mocked(observeRemoteAttempt).mockResolvedValue(
      stubOf({ status: "done" }),
    );
    const controller = new AbortController();
    const current = remoteOf({ localSource: {} });
    expect(await remote.observe(run, current, controller.signal)).toEqual({
      status: "done",
    });
    expect(d.authorizeLocal).toHaveBeenCalled();
    const options = vi.mocked(observeRemoteAttempt).mock.calls[0]?.[2];
    expect(options?.shouldClose?.()).toBe(true);
    d.runs?.find?.mockResolvedValue({
      status: "running",
      steps: [{ id: "s1", status: "succeeded", remote: {} }],
    });
    vi.mocked(requiresRemoteAcceptance).mockReturnValue(false);
    expect(await options?.wait(stubOf({ jobId: "job" }))).toMatchObject({
      status: "succeeded",
    });
    controller.abort(new AgentPlanRunnerDetachedError());
    expect(options?.shouldClose?.()).toBe(false);
    hoisted.settle.mockResolvedValue({ status: "settled" });
    expect(await options?.settle(stubOf({ status: "r" }), "att")).toEqual({
      status: "settled",
    });
  });
});

describe("stop, pause and progress", () => {
  const remoteRun = stubOf({
    id: "run-1",
    runnerJobs: [{ connectionId: "c", jobId: "j1", closeout: "pending" }],
    steps: [
      { id: "local" },
      {
        id: "done",
        unconfirmed: false,
        execution: { target: { kind: "remote" } },
      },
      {
        id: "s1",
        unconfirmed: true,
        execution: {
          attemptId: "a",
          target: { kind: "remote", connectionId: "c" },
        },
      },
    ],
  });

  it("stops every open job and original attempt", async () => {
    const { remote, d } = fixtureOf();
    d.runs?.find?.mockResolvedValue({
      runnerJobs: [
        { connectionId: "c", jobId: "j1", closeout: "pending" },
        { connectionId: "c", jobId: "j2", closeout: "confirmed" },
      ],
    });
    d.runners?.progress?.mockResolvedValue({ jobId: "j3" });
    vi.mocked(isOriginalRemoteJob).mockReturnValue(true);
    await remote.stop(remoteRun);
    expect(d.runners?.cancel).toHaveBeenCalledWith("c", "j1");
    expect(d.runners?.cancel).toHaveBeenCalledWith("c", "j3");
    expect(d.runners?.cancel).not.toHaveBeenCalledWith("c", "j2");
  });

  it("falls back to the given run's jobs and skips foreign attempts", async () => {
    const { remote, d } = fixtureOf();
    d.runs?.find?.mockResolvedValue(null);
    vi.mocked(isOriginalRemoteJob).mockReturnValue(false);
    await remote.stop(remoteRun);
    expect(d.runners?.cancel).toHaveBeenCalledTimes(1);
    d.runners?.cancel?.mockClear();
    await remote.stop(stubOf({ id: "r", steps: [] }));
    expect(d.runners?.cancel).not.toHaveBeenCalled();
  });

  it("pauses and resumes original jobs only", async () => {
    const { remote, d } = fixtureOf();
    d.runners?.progress?.mockResolvedValue({ jobId: "j" });
    vi.mocked(isOriginalRemoteJob).mockReturnValue(false);
    await remote.pause(remoteRun);
    expect(d.runners?.pauseExecution).not.toHaveBeenCalled();
    vi.mocked(isOriginalRemoteJob).mockReturnValue(true);
    await remote.pause(remoteRun);
    expect(d.runners?.pauseExecution).toHaveBeenCalledWith("c", "j", true);
    d.runners?.pauseExecution?.mockClear();
    await remote.resume(remoteRun);
    expect(d.runners?.pauseExecution).toHaveBeenCalledWith("c", "j", false);
  });

  it("requires a runner that can pause", async () => {
    const { remote, d } = fixtureOf();
    delete d.runners?.pauseExecution;
    d.runners?.progress?.mockResolvedValue({ jobId: "j" });
    vi.mocked(isOriginalRemoteJob).mockReturnValue(true);
    await expect(remote.pause(remoteRun)).rejects.toThrow();
  });

  it("adds progress, storing a recovered run", async () => {
    const { remote, d } = fixtureOf();
    d.runs?.find?.mockResolvedValue({ runnerJobs: ["stored"] });
    vi.mocked(recoverRunnerRunInBatch).mockImplementation(async (current) =>
      stubOf({ ...(current as object), recovered: true }),
    );
    vi.mocked(withRemoteProgress).mockResolvedValue(stubOf({ shown: true }));
    expect(
      await remote.withProgress(stubOf({ id: "r", runnerJobs: ["own"] })),
    ).toEqual({
      shown: true,
    });
    expect(d.runs?.update).toHaveBeenCalled();
  });

  it("does not store an unchanged run", async () => {
    const { remote, d } = fixtureOf();
    d.runs?.find?.mockResolvedValue(null);
    vi.mocked(recoverRunnerRunInBatch).mockImplementation(
      async (current) => current,
    );
    vi.mocked(withRemoteProgress).mockResolvedValue(stubOf({ shown: true }));
    await remote.withProgress(stubOf({ id: "r", runnerJobs: ["own"] }));
    expect(d.runs?.update).not.toHaveBeenCalled();
  });
});
