import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentProviderError } from "@/backend/error/AgentProviderError";

import { LOCAL_RUNNER_CONNECTION_ID } from "./LocalRunnerIdentity";
import { RunnerPlanExecution } from "./RunnerPlanExecution";

import type { PlanSessionObserver } from "@/backend/agents/AgentPlanExecution";
import type * as RunnerExecution from "@/definition/RunnerExecution";
import type { RunnerJobResult } from "@/definition/RunnerProtocol";

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  reattach: vi.fn(),
  setRunPaused: vi.fn(),
  sessions: [] as unknown[][],
  request: vi.fn(),
}));

vi.mock("./RunnerManagedJobs", () => ({
  RunnerManagedJobs: class {
    public run = mocks.run;
    public reattach = mocks.reattach;
    public setRunPaused = mocks.setRunPaused;
  },
}));
vi.mock("./RunnerPlanSession", () => ({
  RunnerPlanSession: class {
    public constructor(...args: unknown[]) {
      mocks.sessions.push(args);
    }
  },
}));
vi.mock("@/backend/agents/TicketAssetInput", () => ({
  readTicketAssetInput: async () => [],
}));
vi.mock("@/backend/agents/providers/TextProviderPayload", () => ({
  createTextProviderRequest: mocks.request,
}));
vi.mock("@/definition/RunnerExecution", async (importOriginal) => ({
  ...(await importOriginal<typeof RunnerExecution>()),
  runnerExecutionSchema: { parse: (command: unknown) => command },
}));

type Plain = Record<string, unknown>;

const USER = "user-1";
const CONNECTION = "conn-1";
const OK: RunnerJobResult = {
  output: "answer",
  closeout: "confirmed",
  exitCode: 0,
};

function cast<T>(value: unknown): T {
  return value as T;
}

function createDeps(): Plain & {
  readonly access: Record<string, ReturnType<typeof vi.fn>>;
  readonly runners: Record<string, ReturnType<typeof vi.fn>>;
  readonly runs: Record<string, ReturnType<typeof vi.fn>>;
  readonly cipher: Record<string, ReturnType<typeof vi.fn>>;
} {
  return {
    access: {
      requireUser: vi.fn(async () => undefined),
      requireClaudeBudget: vi.fn(async () => undefined),
    },
    runners: {
      ready: vi.fn(async () => []),
      catalog: vi.fn(async () => ({})),
      progress: vi.fn(async () => null),
    },
    runs: {
      find: vi.fn(async () => ({
        id: "run-1",
        planId: "plan-1",
        userId: USER,
        planRevision: 4,
        steps: [{ id: "other" }, { id: "s1" }],
      })),
      snapshot: vi.fn(),
    },
    cipher: {
      encrypt: vi.fn(() => "sealed"),
      decrypt: vi.fn(() => "token"),
    },
    bridgeUrl: "http://bridge",
    saveBody: vi.fn(async () => "body-file"),
    finishLegacy: vi.fn(async () => undefined),
  };
}

function createExecution(deps = createDeps()): {
  readonly execution: RunnerPlanExecution;
  readonly deps: ReturnType<typeof createDeps>;
} {
  return {
    execution: new RunnerPlanExecution(
      cast<ConstructorParameters<typeof RunnerPlanExecution>[0]>(deps),
    ),
    deps,
  };
}

function makeInput(over: Plain = {}): Plain {
  return {
    userId: USER,
    prompt: "prompt",
    directory: "/work",
    agent: {
      model: "model",
      reasoningEffort: null,
      connection: { id: CONNECTION, provider: "openai" },
    },
    resourceContext: { runId: "run-1", stepId: "s1" },
    ...over,
  };
}

function sessionInput(
  over: Plain = {},
): Parameters<RunnerPlanExecution["open"]>[0] {
  return cast(
    makeInput({
      agent: {
        model: "model",
        reasoningEffort: null,
        connection: { id: CONNECTION, provider: "openrouter" },
      },
      options: { access: "read_only" },
      ...over,
    }),
  );
}

type Input = Parameters<RunnerPlanExecution["run"]>[0];

function apiInput(over: Plain = {}): Input {
  return cast<Input>(makeInput(over));
}

const SIGNAL = new AbortController().signal;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sessions.length = 0;
  mocks.run.mockResolvedValue(OK);
  mocks.request.mockReturnValue({ path: "/v1", body: { q: 1 } });
});

describe("RunnerPlanExecution.run results", () => {
  it("returns the output of a confirmed request", async () => {
    const { execution } = createExecution();

    await expect(execution.run(apiInput(), SIGNAL)).resolves.toBe("answer");
    mocks.run.mockResolvedValue({ ...OK, output: null });
    await expect(execution.run(apiInput(), SIGNAL)).resolves.toBe("");
  });

  it("maps retryable provider failures and runner codes to errors", async () => {
    const { execution } = createExecution();
    mocks.run.mockResolvedValue({
      ...OK,
      failureCode: "provider_rate_limited",
      resetAt: "2026-01-01T00:00:00.000Z",
    });
    await expect(execution.run(apiInput(), SIGNAL)).rejects.toThrow(
      AgentProviderError,
    );
    mocks.run.mockResolvedValue({
      ...OK,
      failureCode: "provider_unavailable",
    });
    await expect(execution.run(apiInput(), SIGNAL)).rejects.toThrow(
      AgentProviderError,
    );
    mocks.run.mockResolvedValue({
      ...OK,
      failureCode: "plan_model_unavailable",
    });
    await expect(execution.run(apiInput(), SIGNAL)).rejects.toThrow(
      new AgentError("plan_model_unavailable"),
    );
  });

  it("rejects results without a clean confirmed exit", async () => {
    const { execution } = createExecution();
    const failed = new AgentError("plan_runner_failed");
    for (const result of [
      { ...OK, exitCode: 1 },
      { ...OK, reason: "timeout" },
      { ...OK, closeout: "pending" },
    ]) {
      mocks.run.mockResolvedValue(result);
      await expect(execution.run(apiInput(), SIGNAL)).rejects.toThrow(failed);
    }
  });

  it("reattaches a dispatched request instead of sending it again", async () => {
    const { execution } = createExecution();
    const runnerJob = { connectionId: "c", jobId: "j", attemptId: "a" };
    mocks.reattach.mockResolvedValue(OK);

    await execution.run(apiInput(), SIGNAL, {
      attemptId: "a",
      runnerJob,
      dispatched: vi.fn(),
    });
    await execution.run(apiInput({ resourceContext: undefined }), SIGNAL, {
      attemptId: "a",
      runnerJob,
      dispatched: vi.fn(),
    });

    expect(mocks.reattach.mock.calls[0]?.slice(0, 2)).toEqual([
      runnerJob,
      "run-1",
    ]);
    expect(mocks.reattach.mock.calls[1]?.[1]).toBe("");
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe("RunnerPlanExecution turn admission", () => {
  it("counts a pending turn as occupied until it settles", async () => {
    const { execution } = createExecution();
    const seen: number[] = [];
    mocks.run.mockImplementation(async () => {
      seen.push(execution.capacity().active);
      throw new Error("worker failed");
    });

    await expect(execution.run(apiInput(), SIGNAL)).rejects.toThrow(
      "worker failed",
    );

    expect(seen).toEqual([1]);
    expect(execution.capacity()).toEqual({ limit: 4, active: 0 });
  });

  it("checks access and the claude budget before dispatch", async () => {
    const { execution, deps } = createExecution();
    const beforeStart = vi.fn(async () => undefined);
    const claude = {
      agent: {
        model: "m",
        connection: { id: CONNECTION, provider: "claude_code" },
      },
    };

    await execution.run(apiInput({ beforeStart }), SIGNAL);
    expect(beforeStart).toHaveBeenCalledOnce();
    expect(deps.access.requireUser).toHaveBeenCalledWith(USER, CONNECTION);
    expect(deps.access.requireClaudeBudget).not.toHaveBeenCalled();
    await execution.run(
      apiInput({ ...claude, runnerCommand: cliCommand() }),
      SIGNAL,
    );
    expect(deps.access.requireClaudeBudget).toHaveBeenCalledWith(USER);
    delete deps.access.requireClaudeBudget;
    await execution.run(
      apiInput({ ...claude, runnerCommand: cliCommand() }),
      SIGNAL,
    );
  });

  it("skips local access checks for a remote target", async () => {
    const { execution, deps } = createExecution();

    await execution.run(
      apiInput({ runnerTarget: { connectionId: "remote-1" } }),
      SIGNAL,
    );

    expect(deps.access.requireUser).not.toHaveBeenCalled();
    expect(deps.runners.ready).toHaveBeenCalledWith(USER, "remote-1");
    expect(mocks.run.mock.calls[0]?.[0].connectionId).toBe("remote-1");
  });

  it("stops before dispatch when the signal is aborted", async () => {
    const { execution } = createExecution();
    const abort = new AbortController();
    abort.abort(new Error("aborted"));

    await expect(execution.run(apiInput(), abort.signal)).rejects.toThrow(
      "aborted",
    );
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

function cliCommand(): Plain {
  return {
    timeoutSeconds: 5,
    program: { kind: "cli", prompt: "frozen", route: {} },
  };
}

describe("RunnerPlanExecution bindings", () => {
  async function binding(over: Plain = {}, run?: Plain | null): Promise<Plain> {
    const { execution, deps } = createExecution();
    if (run !== undefined) deps.runs.find.mockResolvedValue(run);
    await execution.run(apiInput(over), SIGNAL);
    return cast<Plain>(mocks.run.mock.lastCall?.[0]).binding as Plain;
  }

  it("binds the turn to the run and its owning step", async () => {
    expect(await binding()).toMatchObject({
      planId: "plan-1",
      runId: "run-1",
      planRevision: 4,
      stepId: "s1",
      managed: true,
      ownerStepId: "s1",
      turn: 1,
      historyBase: 0,
    });
  });

  it("finds the loop that owns a nested step and falls back to the step prefix", async () => {
    const loopRun = {
      id: "run-1",
      planId: "p",
      userId: USER,
      planRevision: 1,
      steps: [{ id: "loop-0" }, { id: "loop-1" }],
      loops: [
        { id: "loop-0", iterations: [{ nodes: [{ id: "x" }] }] },
        { id: "loop-1", iterations: [{ nodes: [{ id: "child" }] }] },
      ],
    };
    const nested = {
      resourceContext: {
        runId: "run-1",
        stepId: "child",
        isLocalInstruction: true,
        sharedWorkspaceScopeId: "swarm",
      },
    };
    expect(await binding(nested, loopRun)).toMatchObject({
      ownerStepId: "loop-1",
      isInstruction: true,
      sharedWorkspaceId: "swarm",
    });
    const orphan = { resourceContext: { runId: "run-1", stepId: "a::b" } };
    expect(
      (await binding(orphan, { ...loopRun, loops: undefined })).ownerStepId,
    ).toBe("a");
  });

  it("rejects a missing context, run or owner", async () => {
    const { execution, deps } = createExecution();
    await expect(
      execution.run(apiInput({ resourceContext: undefined }), SIGNAL),
    ).rejects.toThrow(new AgentError("plan_context_changed"));
    deps.runs.find.mockResolvedValue(null);
    await expect(execution.run(apiInput(), SIGNAL)).rejects.toThrow(
      new AgentError("plan_access_denied"),
    );
    deps.runs.find.mockResolvedValue({ id: "run-1", userId: "other" });
    await expect(execution.run(apiInput(), SIGNAL)).rejects.toThrow(
      new AgentError("plan_access_denied"),
    );
  });
});

interface DispatchRequest {
  readonly progressed: (job: Plain) => void;
  readonly dispatched: (job: Plain) => Promise<void>;
}

function dispatchRequest(): DispatchRequest {
  return cast<DispatchRequest>(mocks.run.mock.lastCall?.[0]);
}

function createObserver(): {
  readonly observer: PlanSessionObserver;
  readonly started: ReturnType<typeof vi.fn>;
} {
  const started = vi.fn();
  return { observer: { started, identified: vi.fn() }, started };
}

describe("RunnerPlanExecution dispatch reporting", () => {
  async function sessionTurn(
    over: Plain,
    control: Plain,
  ): Promise<RunnerPlanExecution> {
    const { execution } = createExecution();
    await execution.open(
      sessionInput({ options: { access: "yolo" }, ...over }),
      SIGNAL,
      createObserver().observer,
    );
    const context = cast<{
      execute: (next: unknown, control: unknown) => Promise<unknown>;
    }>(mocks.sessions[0]?.[2]);
    mocks.sessions.length = 0;
    await context.execute(sessionInput(), { signal: SIGNAL, ...control });
    return execution;
  }

  it("reports the dispatched job to the request claim and the observer", async () => {
    const { observer, started } = createObserver();
    const dispatched = vi.fn(async () => undefined);
    await sessionTurn(
      {},
      { observer, request: { attemptId: "claim-1", dispatched } },
    );

    await dispatchRequest().dispatched({ jobId: "job-1" });

    const reference = {
      connectionId: LOCAL_RUNNER_CONNECTION_ID,
      jobId: "job-1",
      attemptId: "claim-1",
    };
    expect(dispatched).toHaveBeenCalledWith(reference);
    expect(started).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "one_shot",
        runnerJob: reference,
        unattended: "yolo",
      }),
    );
  });

  it("defaults to read-only access and tolerates a missing observer", async () => {
    const { observer, started } = createObserver();
    const bare = { options: {}, runnerCommand: cliCommand() };
    await sessionTurn(bare, {});
    await dispatchRequest().dispatched({ jobId: "job-1" });
    expect(started).not.toHaveBeenCalled();

    await sessionTurn(bare, { observer });
    await dispatchRequest().dispatched({ jobId: "job-2" });
    expect(started).toHaveBeenCalledWith(
      expect.objectContaining({ unattended: "read_only" }),
    );
  });

  it("publishes each changed native plan once", async () => {
    const update = vi.fn();
    await sessionTurn({ journal: { update } }, {});
    const progressed = dispatchRequest().progressed;
    const nativePlan = [{ content: "step", status: "pending" }];

    progressed({});
    progressed({ nativePlan });
    progressed({ nativePlan: [...nativePlan] });
    progressed({ nativePlan: [{ content: "step", status: "completed" }] });

    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[0]?.[0]).toEqual({
      sessionUpdate: "plan",
      entries: [{ content: "step", status: "pending", priority: "medium" }],
    });
  });

  it("ignores native plans without a journal", async () => {
    const { execution } = createExecution();
    await execution.run(apiInput(), SIGNAL);

    expect(() =>
      dispatchRequest().progressed({ nativePlan: [] }),
    ).not.toThrow();
  });
});

describe("RunnerPlanExecution sessions", () => {
  it("opens a session that resumes the supplied native session", async () => {
    const { execution } = createExecution();
    const { observer } = createObserver();
    const input = sessionInput({
      resumeSessionId: "native",
      resourceContext: undefined,
    });

    await execution.open(input, SIGNAL, observer);
    await execution.open(
      { ...input, resumeSessionId: undefined },
      SIGNAL,
      observer,
    );

    expect(mocks.sessions[0]?.[1]).toEqual({
      signal: SIGNAL,
      observer,
      resume: "native",
    });
    expect(mocks.sessions[1]?.[1]).toMatchObject({ resume: null });
  });

  it("merges the turn input with the session and pauses through the jobs", async () => {
    const { execution } = createExecution();
    await execution.open(sessionInput(), SIGNAL, createObserver().observer);
    const context = cast<{
      execute: (next: Plain, control: Plain) => Promise<unknown>;
      setPaused: (isPaused: boolean) => Promise<void>;
    }>(mocks.sessions[0]?.[2]);
    mocks.setRunPaused.mockResolvedValue(undefined);

    await context.execute(
      { prompt: "next", resourceContext: { runId: "run-1", stepId: "s2" } },
      { signal: SIGNAL },
    );
    await context.execute({ prompt: "again" }, { signal: SIGNAL });
    await context.setPaused(true);

    expect(cast<Plain>(mocks.run.mock.calls[0]?.[0]).binding).toMatchObject({
      stepId: "s2",
    });
    expect(cast<Plain>(mocks.run.mock.calls[1]?.[0]).binding).toMatchObject({
      stepId: "s1",
    });
    expect(mocks.setRunPaused).toHaveBeenCalledWith("run-1", true);
  });

  it("pauses a session without a run context through an empty run id", async () => {
    const { execution } = createExecution();
    await execution.open(
      sessionInput({ resourceContext: undefined }),
      SIGNAL,
      createObserver().observer,
    );
    const context = cast<{ setPaused: (isPaused: boolean) => Promise<void> }>(
      mocks.sessions[0]?.[2],
    );

    await context.setPaused(false);

    expect(mocks.setRunPaused).toHaveBeenCalledWith("", false);
  });
});

describe("RunnerPlanExecution restoration", () => {
  const reference = { connectionId: "c", jobId: "job-1", attemptId: "att-1" };

  it("rejects progress that does not belong to the reference", async () => {
    const { execution, deps } = createExecution();
    const changed = new AgentError("plan_context_changed");
    for (const job of [
      null,
      { jobId: "other", plan: { runId: "run-1" } },
      { jobId: "job-1", plan: { runId: "other" } },
      { jobId: "job-1" },
    ]) {
      deps.runners.progress.mockResolvedValue(job);
      await expect(execution.restoreAccess(reference, "run-1")).rejects.toThrow(
        changed,
      );
    }
  });

  it("restores the sealed bridge grant of the worker", async () => {
    const { execution, deps } = createExecution();
    const job = { jobId: "job-1", plan: { runId: "run-1" } };
    deps.runners.progress.mockResolvedValue(job);
    expect(await execution.restoreAccess(reference, "run-1")).toBeNull();

    deps.runners.progress.mockResolvedValue({
      ...job,
      execution: { managed: { bridge: "sealed" } },
    });
    expect(await execution.restoreAccess(reference, "run-1")).toEqual({
      url: "http://bridge",
      token: "token",
      tools: null,
    });
    expect(deps.cipher.decrypt).toHaveBeenCalledWith(
      "runner-turn:att-1",
      "sealed",
    );
  });

  it("reattaches the first turn and dispatches later ones", async () => {
    const { execution, deps } = createExecution();
    deps.runners.progress.mockResolvedValue({
      plan: { turn: 3, historyBase: 7 },
    });
    mocks.reattach.mockResolvedValue(OK);
    mocks.setRunPaused.mockResolvedValue(undefined);

    await execution.reattach(
      sessionInput(),
      reference,
      SIGNAL,
      createObserver().observer,
    );

    expect(mocks.sessions[0]?.[1]).toMatchObject({
      resume: null,
      initialTurn: 3,
      initialBase: 7,
    });
    const context = cast<{
      execute: (next: Plain, control: Plain) => Promise<unknown>;
      setPaused: (isPaused: boolean) => Promise<void>;
    }>(mocks.sessions[0]?.[2]);
    await context.execute({}, { signal: SIGNAL });
    expect(mocks.reattach).toHaveBeenCalledWith(reference, "run-1", SIGNAL);
    await context.execute(
      { resourceContext: { runId: "run-1", stepId: "s2" } },
      { signal: SIGNAL },
    );
    await context.execute({}, { signal: SIGNAL });
    expect(mocks.run).toHaveBeenCalledTimes(2);
    await context.setPaused(true);
    expect(mocks.setRunPaused).toHaveBeenCalledWith("run-1", true);
  });

  it("reattaches without progress or run context", async () => {
    const { execution } = createExecution();

    await execution.reattach(
      sessionInput({ resourceContext: undefined }),
      reference,
      SIGNAL,
      createObserver().observer,
    );

    expect(mocks.sessions[0]?.[1]).toMatchObject({ initialTurn: undefined });
  });

  it("pauses runs and finishes legacy owners through its collaborators", async () => {
    const { execution, deps } = createExecution();
    mocks.setRunPaused.mockResolvedValue(undefined);

    await execution.setRunPaused("run-1", true);
    await execution.finishPlanRun("run-1");

    expect(mocks.setRunPaused).toHaveBeenCalledWith("run-1", true);
    expect(deps.finishLegacy).toHaveBeenCalledWith("run-1");
    expect(execution.hasDurableLocalSessions).toBe(true);
  });
});
