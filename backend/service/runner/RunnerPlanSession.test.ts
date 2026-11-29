import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { RunnerPlanSession } from "./RunnerPlanSession";

import type { PlanSessionObserver } from "@/backend/agents/AgentPlanExecution";
import type { AgentPlanExecutionInput } from "@/backend/service/agents/AgentPlanStepStart";
import type { RunnerJobResult } from "@/definition/RunnerProtocol";

const ID = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "22222222-2222-4222-8222-222222222222";

function createInput(attemptId?: string): AgentPlanExecutionInput {
  return {
    agent: {
      connection: {
        isActive: true,
        id: ID,
        name: "connection",
        provider: "claude_code",
        hasApiKey: false,
        testModel: null,
        reasoningEffort: null,
        cliLoggedInAt: null,
        cliAccountLabel: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      model: "model",
      reasoningEffort: null,
    },
    userId: ID,
    prompt: "prompt",
    directory: null,
    ...(attemptId
      ? {
          recording: {
            key: { planId: ID, runId: ID, stepId: "step", attemptId },
            userId: ID,
            provider: "claude_code",
            instanceId: ID,
            groupId: null,
            directory: null,
          },
        }
      : {}),
  };
}

interface ObserverDouble {
  readonly observer: PlanSessionObserver;
  readonly identified: ReturnType<typeof vi.fn>;
  readonly capabilities: ReturnType<typeof vi.fn>;
}

function createObserverDouble(): ObserverDouble {
  const identified = vi.fn();
  const capabilities = vi.fn();
  return {
    observer: { started: vi.fn(), identified, capabilities },
    identified,
    capabilities,
  };
}

function createObserver(): PlanSessionObserver {
  return createObserverDouble().observer;
}

const DIGEST = "a".repeat(64);

function terminal(sessionId: string | null): RunnerJobResult["terminal"] {
  return {
    version: 1,
    provider: "claude",
    sessionId,
    event: "result",
    status: "completed",
    usage: {
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
    },
    eventDigest: DIGEST,
    answerDigest: DIGEST,
  };
}

function continuation(canResume: boolean): RunnerJobResult["continuation"] {
  return { version: 1, sessionId: null, canResume, tools: "none", calls: 0 };
}

const CONFIRMED: RunnerJobResult = {
  output: "answer",
  closeout: "confirmed",
  exitCode: 0,
};

function createSession(
  results: readonly (RunnerJobResult | Error)[],
  options: {
    readonly input?: AgentPlanExecutionInput;
    readonly resume?: string | null;
    readonly initialTurn?: number;
    readonly initialBase?: number;
    readonly signal?: AbortSignal;
  } = {},
): {
  readonly session: RunnerPlanSession;
  readonly execute: ReturnType<typeof vi.fn>;
  readonly setPaused: ReturnType<typeof vi.fn>;
  readonly observer: ObserverDouble;
} {
  const queue = [...results];
  const execute = vi.fn(async () => {
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return next ?? CONFIRMED;
  });
  const setPaused = vi.fn(async () => undefined);
  const observer = createObserverDouble();
  const session = new RunnerPlanSession(
    options.input ?? createInput(),
    {
      signal: options.signal ?? new AbortController().signal,
      observer: observer.observer,
      resume: options.resume ?? null,
      initialTurn: options.initialTurn,
      initialBase: options.initialBase,
    },
    { execute, setPaused },
  );
  return { session, execute, setPaused, observer };
}

describe("RunnerPlanSession turns", () => {
  it("completes the first turn with defaults and no session identity", async () => {
    const { session, execute } = createSession([CONFIRMED]);

    const turn = await session.turn;

    expect(turn).toMatchObject({
      output: "answer",
      sessionId: null,
      failure: null,
      errorCode: null,
      permissionDenials: 0,
    });
    expect(execute.mock.calls[0]?.[1]).toMatchObject({
      resume: null,
      turn: 1,
      historyBase: 0,
    });
  });

  it("starts from the supplied turn and history base and records the session", async () => {
    const { session, execute, observer } = createSession(
      [
        {
          ...CONFIRMED,
          historyLength: 3,
          terminal: terminal("native"),
          continuation: continuation(true),
        },
      ],
      { initialTurn: 4, initialBase: 10, resume: "native" },
    );

    const turn = await session.turn;

    expect(execute.mock.calls[0]?.[1]).toMatchObject({
      resume: "native",
      turn: 4,
      historyBase: 10,
    });
    expect(turn.sessionId).toBe("native");
    expect(observer.identified).toHaveBeenCalledWith("native");
    expect(observer.capabilities).toHaveBeenCalledWith({
      canResume: true,
      canLoad: false,
      adapter: "claude_code",
    });
  });

  it("skips the capability report when the observer has none", async () => {
    const observer: PlanSessionObserver = {
      started: vi.fn(),
      identified: vi.fn(),
    };
    const session = new RunnerPlanSession(
      createInput(),
      { signal: new AbortController().signal, observer, resume: null },
      {
        execute: async () => ({
          ...CONFIRMED,
          continuation: continuation(false),
        }),
        setPaused: async () => undefined,
      },
    );

    await expect(session.turn).resolves.toMatchObject({ failure: null });
  });
});

describe("RunnerPlanSession native identity", () => {
  it("rejects a native session that changes identity", async () => {
    const { session } = createSession(
      [{ ...CONFIRMED, terminal: terminal("other") }],
      { resume: "native" },
    );

    await expect(session.turn).rejects.toThrow(
      new AgentError("acp_session_resume_failed"),
    );
  });

  it("accepts a repeated session identity and ignores a terminal without one", async () => {
    const { session } = createSession(
      [{ ...CONFIRMED, terminal: terminal("native") }],
      { resume: "native" },
    );
    await expect(session.turn).resolves.toMatchObject({ sessionId: "native" });

    const bare = createSession([{ ...CONFIRMED, terminal: terminal(null) }]);
    await expect(bare.session.turn).resolves.toMatchObject({ sessionId: null });
  });

  it("resets counters when the recording attempt changes", async () => {
    const { session, execute } = createSession(
      [
        { ...CONFIRMED, historyLength: 2, terminal: terminal("s") },
        CONFIRMED,
        CONFIRMED,
      ],
      { input: createInput(ATTEMPT), initialBase: 5 },
    );
    await session.turn;

    await session.next(
      createInput(ATTEMPT),
      new AbortController().signal,
      createObserver(),
    );
    await session.next(
      createInput("33333333-3333-4333-8333-333333333333"),
      new AbortController().signal,
      createObserver(),
    );

    expect(execute.mock.calls.map((call) => call[1])).toMatchObject([
      { turn: 1, historyBase: 5 },
      { turn: 2, historyBase: 7 },
      { turn: 1, historyBase: 0 },
    ]);
  });
});

describe("RunnerPlanSession.next", () => {
  const signal = new AbortController().signal;

  it("refuses to continue without a confirmed closeout", async () => {
    const { session } = createSession([
      { ...CONFIRMED, closeout: "failed", terminal: terminal("s") },
    ]);
    await session.turn;

    await expect(
      session.next(createInput(), signal, createObserver()),
    ).rejects.toThrow(new AgentError("plan_session_unavailable"));
  });

  it("refuses to continue without a session identity or after closing", async () => {
    const anonymous = createSession([CONFIRMED]);
    await anonymous.session.turn;
    await expect(
      anonymous.session.next(createInput(), signal, createObserver()),
    ).rejects.toThrow(new AgentError("plan_session_unavailable"));

    const closed = createSession([{ ...CONFIRMED, terminal: terminal("s") }]);
    await closed.session.turn;
    await closed.session.close();
    await expect(
      closed.session.next(createInput(), signal, createObserver()),
    ).rejects.toThrow(new AgentError("plan_session_unavailable"));
  });

  it("continues the native session after a confirmed turn", async () => {
    const { session, execute } = createSession([
      { ...CONFIRMED, terminal: terminal("s") },
      CONFIRMED,
    ]);
    await session.turn;

    const turn = await session.next(createInput(), signal, createObserver());

    expect(turn.sessionId).toBe("s");
    expect(execute.mock.calls[1]?.[1]).toMatchObject({ resume: "s", turn: 2 });
  });
});

describe("RunnerPlanSession.close and pause", () => {
  it("reports a confirmed closeout with its exit evidence", async () => {
    const { session } = createSession([
      { ...CONFIRMED, exitCode: 0, signal: "SIGTERM" },
    ]);
    await session.turn;

    const closed = await session.close();

    expect(closed).toMatchObject({
      exit: { code: 0, signal: "SIGTERM" },
      leftovers: 0,
      isConfirmed: true,
      containment: "pid_namespace",
    });
  });

  it("keeps ownership unconfirmed when the turn never produced a receipt", async () => {
    const { session } = createSession([new Error("lost")]);

    const closed = await session.close();

    expect(closed).toMatchObject({
      exit: { code: null, signal: null },
      isConfirmed: false,
      containment: undefined,
    });
  });

  it("cancels the running worker through its controller", async () => {
    let seen: AbortSignal | undefined;
    let release: (result: RunnerJobResult) => void = () => undefined;
    const session = new RunnerPlanSession(
      createInput(),
      {
        signal: new AbortController().signal,
        observer: createObserver(),
        resume: null,
      },
      {
        execute: (input, control) => {
          seen = control.signal;
          return new Promise<RunnerJobResult>((resolve) => {
            release = resolve;
          });
        },
        setPaused: async () => undefined,
      },
    );

    const closing = session.close();
    expect(seen?.aborted).toBe(true);
    release({ ...CONFIRMED, closeout: "pending", exitCode: null });
    await expect(closing).resolves.toMatchObject({ isConfirmed: false });
  });

  it("delegates pausing to the runner", async () => {
    const { session, setPaused } = createSession([CONFIRMED]);

    await session.setPaused(true);

    expect(setPaused).toHaveBeenCalledWith(true);
  });
});

describe("RunnerPlanSession failure classification", () => {
  async function turnOf(
    result: Partial<RunnerJobResult>,
  ): Promise<Awaited<RunnerPlanSession["turn"]>> {
    const { session } = createSession([{ ...CONFIRMED, ...result }]);
    return session.turn;
  }

  it("maps cancellation, timeout and unconfirmed closeout", async () => {
    expect((await turnOf({ reason: "cancelled" })).failure).toBe("cancelled");
    expect((await turnOf({ reason: "timeout" })).failure).toBe("timeout");
    expect((await turnOf({ closeout: "pending" })).failure).toBe("incomplete");
  });

  it("maps other failures and null output", async () => {
    expect((await turnOf({ exitCode: 1 })).failure).toBe("failed");
    expect((await turnOf({ reason: "exit" })).failure).toBe("failed");
    expect(
      (await turnOf({ failureCode: "plan_runner_session_failed" })).failure,
    ).toBe("failed");
    expect((await turnOf({ output: null })).output).toBe("");
  });

  it("carries retryable provider failures with their reset time", async () => {
    const withReset = await turnOf({
      failureCode: "provider_rate_limited",
      resetAt: "2026-01-01T00:00:00.000Z",
    });
    expect(withReset.providerFailure).toEqual({
      code: "provider_rate_limited",
      resetAt: "2026-01-01T00:00:00.000Z",
    });

    const withoutReset = await turnOf({
      failureCode: "provider_unavailable",
    });
    expect(withoutReset.providerFailure).toEqual({
      code: "provider_unavailable",
      resetAt: null,
    });
    expect(withoutReset.errorCode).toBe("provider_unavailable");
  });
});
