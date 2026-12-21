import { describe, expect, it } from "vitest";

import { planContentDigest } from "@/backend/agents/AgentPlanContentDigest";

import {
  applyRunnerMessage,
  isStaleTerminalRunnerEvent,
  reconciledRunnerReply,
  runnerWireState,
} from "./RunnerProtocol";

import type { RunnerExecution } from "@/definition/RunnerExecution";
import type {
  RunnerCatalog,
  RunnerJob,
  RunnerJobResult,
  RunnerMessage,
  RunnerPlanBinding,
  RunnerState,
} from "@/definition/RunnerProtocol";

type EventMessage = Extract<RunnerMessage, { type: "event" }>;
type ReconcileMessage = Extract<RunnerMessage, { type: "reconcile" }>;

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION_ID = "99999999-9999-4999-8999-999999999999";
const EVENT_ID = "22222222-2222-4222-8222-222222222222";
const JOB_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_JOB_ID = "44444444-4444-4444-8444-444444444444";
const ATTEMPT_ID = "55555555-5555-4555-8555-555555555555";
const REQUESTED_AT = "2026-01-01T00:00:00.000Z";
const LATER = "2026-01-01T00:01:00.000Z";

function binding(
  overrides: Partial<RunnerPlanBinding> = {},
): RunnerPlanBinding {
  return {
    planId: "66666666-6666-4666-8666-666666666666",
    runId: "77777777-7777-4777-8777-777777777777",
    stepId: "start",
    attemptId: ATTEMPT_ID,
    planRevision: 1,
    ...overrides,
  };
}

function command(overrides: object = {}): RunnerExecution {
  return {
    program: { kind: "cli" },
    ...overrides,
  } as unknown as RunnerExecution;
}

function job(overrides: Partial<RunnerJob> = {}): RunnerJob {
  return {
    jobId: JOB_ID,
    sessionId: SESSION_ID,
    status: "queued",
    ...overrides,
  };
}

function state(
  jobs: readonly RunnerJob[],
  overrides: Partial<RunnerState> = {},
): RunnerState {
  return {
    version: 1,
    sessionId: SESSION_ID,
    sequence: 3,
    lastEventId: null,
    jobs: [...jobs],
    ...overrides,
  };
}

function event(
  next: RunnerJob,
  overrides: Partial<EventMessage> = {},
): EventMessage {
  return {
    version: 1,
    type: "event",
    sessionId: SESSION_ID,
    eventId: EVENT_ID,
    sequence: 4,
    job: next,
    ...overrides,
  };
}

function reconcile(
  overrides: Partial<ReconcileMessage> = {},
): ReconcileMessage {
  return {
    version: 1,
    type: "reconcile",
    sessionId: SESSION_ID,
    sequence: 3,
    jobs: [],
    ...overrides,
  };
}

function result(overrides: Partial<RunnerJobResult> = {}): RunnerJobResult {
  return { output: "done", closeout: "confirmed", ...overrides };
}

function catalog(generation: number): RunnerCatalog {
  return {
    generation,
    checkedAt: REQUESTED_AT,
    isComplete: true,
    areToolsComplete: true,
    interpreters: [],
    tools: [],
    removedInterpreterIds: [],
  };
}

function applied(
  current: RunnerState,
  message: RunnerMessage,
): ReturnType<typeof applyRunnerMessage> {
  return applyRunnerMessage(current, message);
}

describe("session-level messages", () => {
  it("refuses a message of another session", () => {
    expect(() =>
      applied(state([]), { ...reconcile(), sessionId: OTHER_SESSION_ID }),
    ).toThrow("Runner session mismatch");
  });

  it("delegates execution state to its own binding check", () => {
    expect(() =>
      applied(state([]), {
        version: 1,
        type: "execution-state",
        sessionId: SESSION_ID,
        jobId: JOB_ID,
        attemptId: ATTEMPT_ID,
        control: {
          state: "frozen",
          observedAt: REQUESTED_AT,
          requestedAt: REQUESTED_AT,
          isPaused: true,
        },
      }),
    ).toThrow("Runner execution control binding mismatch");
  });

  it("merges a catalog and acknowledges its generation", () => {
    const outcome = applied(state([]), {
      version: 1,
      type: "catalog",
      sessionId: SESSION_ID,
      catalog: catalog(7),
    });

    expect(outcome.state.catalog?.generation).toBe(7);
    expect(outcome.reply).toEqual({
      version: 1,
      type: "catalog-ack",
      sessionId: SESSION_ID,
      generation: 7,
    });
  });

  it("answers a heartbeat without changing the state", () => {
    const current = state([]);
    const outcome = applied(current, {
      version: 1,
      type: "heartbeat",
      sessionId: SESSION_ID,
    });

    expect(outcome.state).toBe(current);
    expect(outcome.reply).toEqual({
      version: 1,
      type: "heartbeat",
      sessionId: SESSION_ID,
    });
  });
});

describe("stop results", () => {
  const cancellation = { requestedAt: REQUESTED_AT };
  const evidence = {
    requestedAt: REQUESTED_AT,
    receivedAt: LATER,
    completedAt: LATER,
    closeout: "confirmed" as const,
  };

  function stopResult(
    overrides: Partial<typeof evidence> = {},
    attemptId = ATTEMPT_ID,
    jobId = JOB_ID,
  ): RunnerMessage {
    return {
      version: 1,
      type: "stop-result",
      sessionId: SESSION_ID,
      jobId,
      attemptId,
      cancellation: { ...evidence, ...overrides },
    };
  }

  const stopped = job({ plan: binding(), cancellation });
  const bystander = job({ jobId: OTHER_JOB_ID });

  it("merges the evidence into the matching job only", () => {
    const outcome = applied(state([bystander, stopped]), stopResult());

    expect(outcome.state.jobs[0]).toBe(bystander);
    expect(outcome.state.jobs[1]?.cancellation).toEqual(evidence);
    expect(outcome.reply.type).toBe("heartbeat");
  });

  it("keeps an already confirmed closeout", () => {
    const confirmed = job({
      plan: binding(),
      cancellation: { ...evidence, failure: "exit_timeout" },
    });
    const outcome = applied(state([confirmed]), stopResult());

    expect(outcome.state.jobs[0]?.cancellation).toBe(confirmed.cancellation);
  });

  it("refuses evidence that does not match the stored stop", () => {
    const refusals: [RunnerState, RunnerMessage][] = [
      [state([]), stopResult()],
      [state([job({ plan: binding() })]), stopResult()],
      [state([stopped]), stopResult({}, OTHER_JOB_ID)],
      [
        state([job({ plan: binding(), cancellation: { requestedAt: LATER } })]),
        stopResult(),
      ],
      [state([stopped]), stopResult({ completedAt: undefined })],
      [state([stopped]), stopResult({ receivedAt: undefined })],
      [state([stopped]), stopResult({ closeout: undefined })],
    ];

    for (const [current, message] of refusals)
      expect(() => applied(current, message)).toThrow(
        "Runner stop evidence binding mismatch",
      );
  });
});

describe("stale terminal events", () => {
  const finished = job({ status: "completed", plan: binding() });

  it("detects only events of terminal jobs", () => {
    const stale = event(job({ status: "running", plan: binding() }));

    expect(isStaleTerminalRunnerEvent(state([finished]), stale)).toBe(true);
    expect(
      isStaleTerminalRunnerEvent(
        state([job({ status: "running", plan: binding() })]),
        stale,
      ),
    ).toBe(false);
    expect(isStaleTerminalRunnerEvent(state([]), stale)).toBe(false);
    expect(isStaleTerminalRunnerEvent(state([finished]), reconcile())).toBe(
      false,
    );
  });

  it("settles a late event and reconciles the runner to server facts", () => {
    const message = event(job({ status: "running", plan: binding() }));
    const outcome = applied(state([finished]), message);

    expect(outcome.state.sequence).toBe(4);
    expect(outcome.state.lastEventId).toBe(EVENT_ID);
    expect(outcome.state.lastEventDigest).toBe(planContentDigest(message));
    expect(outcome.state.jobs[0]).toBe(finished);
    expect(outcome.reply.type).toBe("reconcile");
  });

  it("still rejects a late event with another command or plan", () => {
    expect(() =>
      applied(
        state([finished]),
        event(
          job({ status: "running", plan: binding(), execution: command() }),
        ),
      ),
    ).toThrow("Runner command changed");
    expect(() =>
      applied(
        state([finished]),
        event(job({ status: "running", plan: binding({ planRevision: 2 }) })),
      ),
    ).toThrow("Runner context changed");
  });
});

describe("wire state", () => {
  it("withholds private outcomes and managed terminal commands", () => {
    const managed = job({
      status: "completed",
      plan: binding({ managed: true }),
      execution: command(),
      outcome: result(),
      nativePlan: [{ content: "x", status: "pending" }],
    });
    const running = job({
      jobId: OTHER_JOB_ID,
      status: "running",
      plan: binding({ managed: true }),
      execution: command(),
    });
    const unmanaged = job({
      jobId: "c",
      status: "completed",
      plan: binding(),
      execution: command(),
    });
    const planless = job({
      jobId: "d",
      status: "failed",
      execution: command(),
    });

    const wire = runnerWireState(
      state([managed, running, unmanaged, planless]),
    );

    expect(wire.jobs[0]?.outcome).toEqual({
      output: null,
      closeout: result().closeout,
    });
    expect(wire.jobs[0]).not.toHaveProperty("nativePlan");
    expect(wire.jobs[0]).not.toHaveProperty("execution");
    expect(wire.jobs[1]?.execution).toBeDefined();
    expect(wire.jobs[2]?.execution).toBeDefined();
    expect(wire.jobs[3]?.execution).toBeDefined();
  });

  it("builds the reconciliation reply from the wire state", () => {
    const reply = reconciledRunnerReply(state([job({ outcome: result() })]));

    expect(reply).toMatchObject({
      type: "reconcile",
      outputJournalVersion: 2,
      communicationVersion: 1,
      planControlVersion: 1,
    });
    expect(reply.type === "reconcile" && reply.state.jobs[0]?.outcome).toEqual({
      output: null,
      closeout: result().closeout,
    });
  });
});
