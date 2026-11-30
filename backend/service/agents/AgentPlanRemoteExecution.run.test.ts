import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { AgentPlanRemoteExecution } from "./AgentPlanRemoteExecution";
import {
  completedGatedRemote,
  remoteAssessmentTerms,
  requiresRemoteAcceptance,
} from "./AgentPlanRemoteAcceptance";
import { isOriginalRemoteJob } from "./AgentPlanRemoteCancellation";
import {} from "./AgentPlanRemoteCleanupPass";
import { claimRemoteJob } from "./AgentPlanRemoteClaim";
import {} from "./AgentPlanRemoteCommand";
import { remoteContinuationCommand } from "./AgentPlanRemoteContinuation";
import {
  requireRemoteResultPayload,
  resolvedRemoteCommand,
} from "./AgentPlanRemoteResolvedCommand";
import { planRetryNotice } from "./AgentPlanRetryNotice";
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

function ready(d: Fixture["d"]): void {
  vi.mocked(claimRemoteJob).mockResolvedValue(
    stubOf({
      jobId: "job",
    }),
  );
  d.runs?.find?.mockResolvedValue({
    status: "running",
    steps: [{ id: "s1", status: "succeeded", remote: { status: "done" } }],
  });
}

describe("run", () => {
  it("returns at once when aborted before dispatch", async () => {
    const { remote } = fixtureOf();
    const controller = new AbortController();
    controller.abort();
    expect(await remote.run(run, remoteOf(), controller.signal)).toEqual({
      status: "cancelled",
    });
  });

  it("dispatches and settles an agent step", async () => {
    const { remote, d } = fixtureOf();
    ready(d);
    vi.mocked(requiresRemoteAcceptance).mockReturnValue(false);
    const result = await remote.run(
      run,
      remoteOf({ parameters: { p: 1 } }),
      new AbortController().signal,
      stubOf({ allowTerminalRerun: true, resumeSessionId: "r" }),
    );
    expect(result).toMatchObject({ status: "succeeded" });
    expect(d.parameters?.authorize).toHaveBeenCalledWith(
      "u",
      { p: 1 },
      { projectId: "project", target },
    );
    expect(d.pages?.open).toHaveBeenCalled();
    expect(d.pages?.close).toHaveBeenCalledWith("run-1", "s1", "att");
    expect(vi.mocked(claimRemoteJob).mock.calls[0]?.[0]).toMatchObject({
      allowTerminalRerun: true,
    });
    const check = vi.mocked(requireRemoteResultPayload).mock.calls[0]?.[1];
    expect(check?.()).toBe(true);
  });

  it("authorizes a local source and runs without optional services", async () => {
    const { remote, d } = fixtureOf({
      pages: undefined,
      parameters: undefined,
      stepReports: undefined,
    });
    ready(d);
    const localSource = { plan: {} };
    await remote.run(
      run,
      remoteOf({
        localSource,
        step: { ...remoteStep, type: "script" },
        parameters: { p: 1 },
      }),
      new AbortController().signal,
    );
    expect(d.authorizeLocal).toHaveBeenCalledWith("u", localSource);
  });
});

describe("run refusals", () => {
  it("refuses a local source without authorization", async () => {
    const { remote } = fixtureOf({ authorizeLocal: undefined });
    await expect(
      remote.run(
        run,
        remoteOf({ localSource: {} }),
        new AbortController().signal,
      ),
    ).rejects.toThrow();
  });

  it("refuses a changed target or a missing execution", async () => {
    const { remote, d } = fixtureOf();
    await expect(
      remote.run(
        run,
        remoteOf({ target: { ...target, path: "/other" } }),
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    await expect(
      remote.run(
        stubOf({ ...(run as object), steps: [] }),
        remoteOf(),
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(d.runners?.ready).not.toHaveBeenCalledWith("u", "other");
  });

  it("reports a cancelled claim and still closes Pages access", async () => {
    const { remote, d } = fixtureOf();
    vi.mocked(claimRemoteJob).mockResolvedValue(null);
    expect(
      await remote.run(run, remoteOf(), new AbortController().signal),
    ).toEqual({ status: "cancelled" });
    expect(d.pages?.close).toHaveBeenCalled();
  });

  it("keeps Pages access open when the attempt was detached", async () => {
    const { remote, d } = fixtureOf();
    const controller = new AbortController();
    const detached = new AgentPlanRunnerDetachedError();
    d.runs?.find?.mockResolvedValue({ status: "running", steps: [] });
    vi.mocked(claimRemoteJob).mockImplementation(async () => {
      controller.abort(detached);
      return stubOf({ jobId: "job" });
    });
    await expect(remote.run(run, remoteOf(), controller.signal)).rejects.toBe(
      detached,
    );
    expect(d.pages?.close).not.toHaveBeenCalled();
  });
});

describe("run step report", () => {
  function reportable(): Fixture {
    const fixture = fixtureOf();
    ready(fixture.d);
    vi.mocked(requiresRemoteAcceptance).mockReturnValue(true);
    vi.mocked(remoteAssessmentTerms).mockReturnValue(stubOf({ criteria: [] }));
    return fixture;
  }

  it("opens the report of a gated step", async () => {
    const { remote, d } = reportable();
    await remote.run(run, remoteOf(), new AbortController().signal);
    expect(d.stepReports?.open).toHaveBeenCalledWith({
      runId: "run-1",
      sessionScopeId: "s1",
      stepId: "s1",
      attemptId: "att",
      terms: { criteria: [], projectId: "project" },
    });
  });

  it("skips it without terms, Pages access or acceptance", async () => {
    const { remote, d } = reportable();
    vi.mocked(remoteAssessmentTerms).mockReturnValue(null);
    await remote.run(run, remoteOf(), new AbortController().signal);
    await remote.run(
      run,
      remoteOf({
        command: { pagesAccess: 0, program: { kind: "agent", prompt: "" } },
      }),
      new AbortController().signal,
    );
    vi.mocked(requiresRemoteAcceptance).mockReturnValue(false);
    await remote.run(run, remoteOf(), new AbortController().signal);
    expect(d.stepReports?.open).not.toHaveBeenCalled();
  });
});

describe("run waiting for the job", () => {
  it("cancels on abort, pauses a pausing run and returns a gated result", async () => {
    const { remote, d } = fixtureOf();
    vi.mocked(requiresRemoteAcceptance).mockReturnValue(true);
    vi.mocked(remoteAssessmentTerms).mockReturnValue(null);
    vi.mocked(completedGatedRemote).mockReturnValue(
      stubOf({ status: "gated" }),
    );
    const pausing = {
      status: "pausing",
      steps: [
        {
          id: "s1",
          status: "running",
          remote: { status: "completed" },
          execution: {
            attemptId: "a",
            target: { kind: "remote", connectionId: "conn" },
          },
        },
      ],
    };
    d.runs?.find?.mockResolvedValue(pausing);
    d.runners?.progress?.mockResolvedValue({ jobId: "job" });
    d.runners?.pauseExecution?.mockRejectedValue(new Error("pause failed"));
    vi.mocked(isOriginalRemoteJob).mockReturnValue(true);
    const fresh = new AbortController();
    vi.mocked(claimRemoteJob).mockImplementation(async () => {
      fresh.abort();
      return stubOf({ jobId: "job" });
    });
    const result = await remote.run(run, remoteOf(), fresh.signal);
    expect(result).toEqual({ status: "gated" });
    expect(d.runners?.cancel).toHaveBeenCalledWith("conn", "job");
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("waits until the step leaves running and keeps gates off without acceptance", async () => {
    const { remote, d } = fixtureOf({ stepReports: undefined });
    vi.mocked(claimRemoteJob).mockResolvedValue(stubOf({ jobId: "job" }));
    vi.mocked(requiresRemoteAcceptance).mockReturnValue(false);
    d.runs?.find
      ?.mockResolvedValueOnce({
        status: "running",
        steps: [{ id: "s1", status: "running", remote: { status: "a" } }],
      })
      .mockResolvedValueOnce({
        status: "running",
        steps: [{ id: "s1", status: "waiting", remote: { status: "a" } }],
      })
      .mockResolvedValueOnce({
        status: "running",
        steps: [{ id: "s1", status: "failed", remote: { status: "a" } }],
      });
    const result = await remote.run(
      run,
      remoteOf({ step: { ...remoteStep, completionGate: false } }),
      new AbortController().signal,
    );
    expect(result).toMatchObject({ status: "failed" });
  });

  it("uses the completion gate of an agent and ignores gates of scripts", async () => {
    const { remote, d } = fixtureOf();
    vi.mocked(claimRemoteJob).mockResolvedValue(stubOf({ jobId: "job" }));
    vi.mocked(requiresRemoteAcceptance).mockReturnValue(false);
    vi.mocked(completedGatedRemote).mockReturnValue(
      stubOf({ status: "gated" }),
    );
    d.runs?.find?.mockResolvedValue({
      status: "running",
      steps: [{ id: "s1", status: "running", remote: { status: "completed" } }],
    });
    expect(
      await remote.run(
        run,
        remoteOf({ step: { ...remoteStep, completionGate: true } }),
        new AbortController().signal,
      ),
    ).toEqual({ status: "gated" });
    d.runs?.find?.mockResolvedValue({
      status: "running",
      steps: [{ id: "s1", status: "failed", remote: { status: "completed" } }],
    });
    await remote.run(
      run,
      remoteOf({ step: { ...remoteStep, type: "script" } }),
      new AbortController().signal,
    );
  });

  it("fails when the step vanished", async () => {
    const { remote, d } = fixtureOf();
    vi.mocked(claimRemoteJob).mockResolvedValue(stubOf({ jobId: "job" }));
    d.runs?.find?.mockResolvedValue(null);
    await expect(
      remote.run(run, remoteOf(), new AbortController().signal),
    ).rejects.toThrow();
  });
});

describe("run retry commands", () => {
  async function runWith(
    program: object,
    retry: object | undefined,
  ): Promise<unknown> {
    const { remote, d } = fixtureOf();
    ready(d);
    vi.mocked(requiresRemoteAcceptance).mockReturnValue(false);
    vi.mocked(resolvedRemoteCommand).mockResolvedValue(stubOf({ program }));
    await remote.run(
      run,
      remoteOf(),
      new AbortController().signal,
      retry as never,
    );
    return vi.mocked(claimRemoteJob).mock.calls.at(-1)?.[0].remote.command;
  }

  it("keeps the command without retry and for script or API programs", async () => {
    expect(await runWith({ kind: "agent", prompt: "p" }, undefined)).toEqual({
      program: { kind: "agent", prompt: "p" },
    });
    expect(await runWith({ kind: "script" }, { retry: 1 })).toEqual({
      program: { kind: "script" },
    });
    expect(await runWith({ kind: "api" }, { retry: 1 })).toEqual({
      program: { kind: "api" },
    });
  });

  it("prefixes the retry notice to the prompt", async () => {
    vi.mocked(planRetryNotice).mockReturnValue("N:");
    expect(
      await runWith(
        { kind: "agent", prompt: "p" },
        { retry: { n: 1 }, resumeSessionId: "r" },
      ),
    ).toEqual({ program: { kind: "agent", prompt: "N:p" } });
    expect(planRetryNotice).toHaveBeenCalledWith({ n: 1 }, true);
    expect(
      await runWith(
        { kind: "agent", prompt: "p" },
        { retry: { n: 1 }, resumeSessionId: null },
      ),
    ).toEqual({ program: { kind: "agent", prompt: "N:p" } });
    expect(
      await runWith({ kind: "agent", prompt: "p" }, { resumeSessionId: null }),
    ).toEqual({ program: { kind: "agent", prompt: "p" } });
  });

  it("refuses a prompt that grows beyond the limit", async () => {
    vi.mocked(planRetryNotice).mockReturnValue("x".repeat(30));
    await expect(
      runWith({ kind: "agent", prompt: "p" }, { retry: { n: 1 } }),
    ).rejects.toThrow();
  });
});
