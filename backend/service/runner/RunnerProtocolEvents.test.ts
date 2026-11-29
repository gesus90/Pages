import { describe, expect, it } from "vitest";

import { planContentDigest } from "@/backend/agents/AgentPlanContentDigest";

import { applyRunnerMessage } from "./RunnerProtocol";

import type { RunnerExecution } from "@/definition/RunnerExecution";
import type {
  RunnerJob,
  RunnerJobResult,
  RunnerMessage,
  RunnerPlanBinding,
  RunnerState,
} from "@/definition/RunnerProtocol";

type EventMessage = Extract<RunnerMessage, { type: "event" }>;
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

function result(overrides: Partial<RunnerJobResult> = {}): RunnerJobResult {
  return { output: "done", closeout: "confirmed", ...overrides };
}

function applied(
  current: RunnerState,
  message: RunnerMessage,
): ReturnType<typeof applyRunnerMessage> {
  return applyRunnerMessage(current, message);
}

const launch = {
  id: "88888888-8888-4888-8888-888888888888",
  processId: 10,
  identity: "worker",
};
function merged(previous: RunnerJob, message: EventMessage): RunnerJob {
  const outcome = applied(state([previous]), message);
  const stored = outcome.state.jobs[0];
  if (!stored) throw new Error("job missing");
  return stored;
}

describe("event sequencing", () => {
  it("acknowledges an exact replay and rejects a changed one", () => {
    const message = event(job({ status: "queued" }));
    const replayed = state([job()], {
      sequence: 4,
      lastEventId: EVENT_ID,
      lastEventDigest: planContentDigest(message),
    });

    expect(applied(replayed, message)).toEqual({
      state: replayed,
      reply: { version: 1, type: "ack", eventId: EVENT_ID, sequence: 4 },
    });
    expect(() =>
      applied({ ...replayed, lastEventDigest: "0".repeat(64) }, message),
    ).toThrow("Runner event requires reconciliation");
  });

  it("rejects an event out of sequence or from another session", () => {
    const sameSequenceOtherEvent = state([job()], {
      sequence: 4,
      lastEventId: OTHER_JOB_ID,
    });

    expect(() => applied(sameSequenceOtherEvent, event(job()))).toThrow(
      "Runner event out of sequence",
    );
    expect(() =>
      applied(state([job()]), event(job(), { sequence: 9 })),
    ).toThrow("Runner event out of sequence");
    expect(() =>
      applied(state([job()]), event(job({ sessionId: OTHER_SESSION_ID }))),
    ).toThrow("Runner event out of sequence");
  });

  it("rejects an unknown job and an invalid transition", () => {
    expect(() =>
      applied(state([job({ jobId: OTHER_JOB_ID })]), event(job())),
    ).toThrow("Invalid runner job transition");
    expect(() =>
      applied(
        state([job({ status: "accepted" })]),
        event(job({ status: "queued" })),
      ),
    ).toThrow("Invalid runner job transition");
  });

  it("stores an accepted event and leaves other jobs untouched", () => {
    const bystander = job({ jobId: OTHER_JOB_ID });
    const message = event(job({ status: "accepted" }));
    const outcome = applied(state([bystander, job()]), message);

    expect(outcome.state.sequence).toBe(4);
    expect(outcome.state.lastEventId).toBe(EVENT_ID);
    expect(outcome.state.lastEventDigest).toBe(planContentDigest(message));
    expect(outcome.state.jobs[0]).toBe(bystander);
    expect(outcome.state.jobs[1]?.status).toBe("accepted");
    expect(outcome.reply).toEqual({
      version: 1,
      type: "ack",
      eventId: EVENT_ID,
      sequence: 4,
    });
  });
});

describe("merged job facts", () => {
  const managedPlan = binding({ managed: true });
  it("keeps an existing outcome and adopts the result of a managed terminal job", () => {
    const existing = result({ output: "first" });

    expect(
      merged(
        job({ status: "running", plan: managedPlan, outcome: existing }),
        event(job({ status: "completed", plan: managedPlan }), {
          result: result(),
        }),
      ).outcome,
    ).toBe(existing);
    expect(
      merged(
        job({ status: "running", plan: managedPlan }),
        event(job({ status: "completed", plan: managedPlan }), {
          result: result(),
        }),
      ).outcome,
    ).toEqual(result());
  });

  it("discards results of non-terminal, unmanaged and planless jobs", () => {
    expect(
      merged(
        job({ status: "running", plan: managedPlan }),
        event(job({ status: "running", plan: managedPlan }), {
          result: result(),
        }),
      ).outcome,
    ).toBeUndefined();
    expect(
      merged(
        job({ status: "running", plan: binding() }),
        event(job({ status: "completed", plan: binding() }), {
          result: result(),
        }),
      ).outcome,
    ).toBeUndefined();
    expect(
      merged(
        job({ status: "running" }),
        event(job({ status: "completed" }), { result: result() }),
      ).outcome,
    ).toBeUndefined();
  });
});

describe("merged pause and cancellation facts", () => {
  it("keeps pause facts and derives the freeze capability from the launch", () => {
    const previous = job({
      status: "accepted",
      isPaused: true,
      pauseRequestedAt: LATER,
      canFreezeExecution: true,
    });
    const withoutLaunch = merged(previous, event(job({ status: "running" })));
    const cgroup = merged(
      { ...previous, status: "accepted" },
      event(
        job({
          status: "running",
          launch: { ...launch, isolation: "cgroup_v2" },
        }),
        {},
      ),
    );

    expect(withoutLaunch).toMatchObject({
      isPaused: true,
      pauseRequestedAt: LATER,
      canFreezeExecution: true,
    });
    expect(cgroup.canFreezeExecution).toBe(true);
  });

  it("clears the freeze capability for a namespace launch and omits absent pause facts", () => {
    const outcome = merged(
      job({ status: "accepted", canFreezeExecution: true }),
      event(
        job({
          status: "running",
          launch: { ...launch, isolation: "pid_namespace" },
        }),
      ),
    );

    expect(outcome.canFreezeExecution).toBe(false);
    expect("isPaused" in outcome).toBe(false);
    expect("pauseRequestedAt" in outcome).toBe(false);
  });

  it("merges a matching incomplete cancellation and keeps a completed one", () => {
    const open = { requestedAt: REQUESTED_AT };
    const incoming = { requestedAt: REQUESTED_AT, receivedAt: LATER };

    expect(
      merged(
        job({ status: "accepted", cancellation: open }),
        event(job({ status: "running", cancellation: incoming })),
      ).cancellation,
    ).toEqual(incoming);
    expect(
      merged(
        job({ status: "accepted", cancellation: open }),
        event(job({ status: "running" })),
      ).cancellation,
    ).toEqual(open);
    expect(
      merged(
        job({ status: "accepted", cancellation: open }),
        event(
          job({
            status: "running",
            cancellation: { requestedAt: LATER, receivedAt: LATER },
          }),
        ),
      ).cancellation,
    ).toEqual(open);
    const completed = { requestedAt: REQUESTED_AT, completedAt: LATER };
    expect(
      merged(
        job({ status: "accepted", cancellation: completed }),
        event(job({ status: "running", cancellation: incoming })),
      ).cancellation,
    ).toEqual(completed);
  });

  it("reuses the stored command for a delta event", () => {
    const execution = command();
    const outcome = merged(
      job({ status: "running", execution, launch }),
      event(job({ status: "running", launch }), { delta: true }),
    );

    expect(outcome.execution).toBe(execution);
  });
});

describe("command, context and launch checks", () => {
  it("rejects a delta that carries a command and a changed command", () => {
    expect(() =>
      applied(
        state([job({ status: "running", execution: command(), launch })]),
        event(job({ status: "running", execution: command(), launch }), {
          delta: true,
        }),
      ),
    ).toThrow("Runner delta must reuse the stored command");
    expect(() =>
      applied(
        state([job({ status: "running", execution: command(), launch })]),
        event(
          job({
            status: "running",
            execution: command({ extra: 1 }),
            launch,
          }),
        ),
      ),
    ).toThrow("Runner command changed");
  });
});

describe("changed context and launch", () => {
  it("rejects a changed plan context and a changed launch", () => {
    expect(() =>
      applied(
        state([job({ plan: binding() })]),
        event(job({ plan: binding({ planRevision: 2 }) })),
      ),
    ).toThrow("Runner context changed");
    expect(() =>
      applied(
        state([job({ status: "running", launch })]),
        event(job({ status: "running", launch: { ...launch, processId: 11 } })),
      ),
    ).toThrow("Runner launch changed");
  });

  it("requires a launch confirmation for a stored command", () => {
    const stored = job({ status: "accepted", execution: command() });

    expect(() =>
      applied(
        stored.status ? state([stored]) : state([]),
        event(job({ status: "running", execution: command() })),
      ),
    ).toThrow("Runner launch confirmation required");
    expect(() =>
      applied(
        state([stored]),
        event(job({ status: "lost", execution: command() })),
      ),
    ).not.toThrow();
    expect(() =>
      applied(
        state([stored]),
        event(job({ status: "running", execution: command(), launch })),
      ),
    ).not.toThrow();
  });
});
