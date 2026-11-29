import { describe, expect, it } from "vitest";

import { applyRunnerMessage, isTerminalHistory } from "./RunnerProtocol";

import type { RunnerExecution } from "@/definition/RunnerExecution";
import type {
  RunnerJob,
  RunnerJobResult,
  RunnerMessage,
  RunnerState,
} from "@/definition/RunnerProtocol";

type EventMessage = Extract<RunnerMessage, { type: "event" }>;
const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const EVENT_ID = "22222222-2222-4222-8222-222222222222";
const JOB_ID = "33333333-3333-4333-8333-333333333333";
const REQUESTED_AT = "2026-01-01T00:00:00.000Z";
const LATER = "2026-01-01T00:01:00.000Z";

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
const live = { liveHistoryVersion: 1 as const };

function history(...sequences: number[]): EventMessage["history"] {
  return sequences.map((sequence) => ({
    sequence,
  })) as unknown as EventMessage["history"];
}

function terminalPrevious(overrides: Partial<RunnerJob> = {}): RunnerJob {
  return job({
    ...live,
    status: "completed",
    historyLength: 3,
    historyCursor: 1,
    launch,
    ...overrides,
  });
}

function late(
  overrides: Partial<RunnerJob> = {},
  extras: Partial<EventMessage> = {},
): EventMessage {
  return event(
    job({
      ...live,
      status: "completed",
      historyLength: 3,
      historyCursor: 2,
      launch,
      ...overrides,
    }),
    { delta: true, history: history(2), ...extras },
  );
}

const queued = job({ execution: command() });

function report(
  previous: RunnerJob,
  status: RunnerJob["status"],
  overrides: Partial<EventMessage> = {},
  next: Partial<RunnerJob> = {},
): () => unknown {
  return () =>
    applied(
      state([previous]),
      event(job({ status, execution: command(), ...next }), overrides),
    );
}

describe("queued report without a worker", () => {
  it("accepts waiting, a stop, a revocation, a pause and a named refusal", () => {
    const stopped = job({
      execution: command(),
      cancellation: { requestedAt: REQUESTED_AT },
    });
    const paused = job({
      execution: command(),
      pauseRequestedAt: REQUESTED_AT,
    });

    expect(report(queued, "queued")).not.toThrow();
    expect(report(stopped, "interrupted")).not.toThrow();
    expect(
      report(
        queued,
        "interrupted",
        { result: result({ reason: "cancelled" }) },
        {
          cancellation: { requestedAt: REQUESTED_AT, receivedAt: LATER },
        },
      ),
    ).not.toThrow();
    expect(
      report(
        queued,
        "interrupted",
        { result: result({ reason: "cancelled", closeout: "failed" }) },
        {
          cancellation: { requestedAt: REQUESTED_AT, receivedAt: LATER },
        },
      ),
    ).not.toThrow();
    expect(
      report(paused, "interrupted", {
        result: result({ failureCode: "plan_paused_before_launch" }),
      }),
    ).not.toThrow();
    expect(
      report(queued, "failed", {
        result: result({ failureCode: "plan_mcp_unavailable" as never }),
      }),
    ).not.toThrow();
  });
});

describe("refused reports of a queued job", () => {
  it("rejects every other report of a queued job", () => {
    const paused = job({
      execution: command(),
      pauseRequestedAt: REQUESTED_AT,
    });
    const required = "Runner launch confirmation required";

    expect(report(queued, "accepted")).toThrow(required);
    expect(report(queued, "interrupted")).toThrow(required);
    expect(
      report(queued, "interrupted", {
        result: result({ reason: "cancelled" }),
      }),
    ).toThrow(required);
    expect(
      report(
        queued,
        "interrupted",
        { result: result({ reason: "exit" }) },
        {
          cancellation: { requestedAt: REQUESTED_AT, receivedAt: LATER },
        },
      ),
    ).toThrow(required);
    expect(
      report(
        queued,
        "interrupted",
        { result: result({ reason: "cancelled", closeout: "pending" }) },
        {
          cancellation: { requestedAt: REQUESTED_AT, receivedAt: LATER },
        },
      ),
    ).toThrow(required);
    expect(
      report(
        queued,
        "interrupted",
        {
          result: {
            output: null,
            closeout: "confirmed",
            reason: "cancelled",
          },
        },
        {
          cancellation: { requestedAt: REQUESTED_AT },
        },
      ),
    ).toThrow(required);
    expect(
      report(paused, "interrupted", {
        result: result({
          failureCode: "plan_paused_before_launch",
          closeout: "pending",
        }),
      }),
    ).toThrow(required);
    expect(report(paused, "interrupted", { result: result() })).toThrow(
      required,
    );
    expect(report(queued, "failed", { result: result() })).toThrow(required);
    expect(report(queued, "failed")).toThrow(required);
  });

  it("rejects an accepted job reporting without a launch", () => {
    const accepted = job({ status: "accepted", execution: command() });

    expect(report(accepted, "running")).toThrow(
      "Runner launch confirmation required",
    );
  });
});

describe("event history", () => {
  function send(
    previous: Partial<RunnerJob>,
    next: Partial<RunnerJob>,
    overrides: Partial<EventMessage> = {},
  ): () => unknown {
    return () =>
      applied(
        state([job({ status: "running", ...previous })]),
        event(job({ status: "running", ...next }), overrides),
      );
  }

  it("rejects a changed history capability", () => {
    const changed = "Runner history capability changed";

    expect(send({}, { liveHistoryVersion: 1 })).toThrow(changed);
    expect(send({}, { outputJournalVersion: 2 })).toThrow(changed);
  });

  it("accepts a contiguous packet and requires the cursor to follow it", () => {
    expect(
      send(
        { ...live, historyCursor: 1 },
        { ...live, historyCursor: 3 },
        { history: history(2, 3) },
      ),
    ).not.toThrow();
    expect(
      send({ ...live }, { ...live, historyCursor: 2 }, { history: history(1) }),
    ).toThrow("Runner history cursor mismatch");
    expect(send({ ...live }, { ...live }, { history: history(2) })).toThrow(
      "Runner history out of sequence",
    );
  });

  it("rejects a packet of a job without live history and an oversized packet", () => {
    expect(send({}, {}, { history: history(1) })).toThrow(
      "Runner history not enabled",
    );
    const oversized = Array.from({ length: 16 }, (_, index) => ({
      sequence: index + 1,
      padding: "x".repeat(3000),
    })) as unknown as EventMessage["history"];

    expect(
      send({ ...live }, { ...live, historyCursor: 16 }, { history: oversized }),
    ).toThrow("Runner history packet too large");
  });

  it("requires a terminal job for a final history count", () => {
    expect(send({ ...live }, { ...live, historyLength: 2 })).toThrow(
      "Runner final history count requires a terminal job",
    );
  });

  it("bounds the final count and the cursor", () => {
    const exceeded = "Runner history exceeds its final count";
    const journal = { outputJournalVersion: 2 as const };
    const finished = { status: "completed" as const };

    expect(send({}, { ...finished, historyLength: 2000 })).not.toThrow();
    expect(send({}, { ...finished, historyLength: 2001 })).toThrow(exceeded);
    expect(
      send(journal, {
        ...journal,
        ...finished,
        historyLength: 2001,
        historyCursor: 0,
      }),
    ).not.toThrow();
    expect(
      send(journal, {
        ...journal,
        ...finished,
        historyLength: 3,
        historyCursor: 5,
      }),
    ).toThrow(exceeded);
    expect(send({}, { historyCursor: 2001 })).toThrow(exceeded);
  });
});

describe("final history counts of terminal jobs", () => {
  it("advances a terminal job with missing diagnostics", () => {
    const outcome = applied(state([terminalPrevious()]), late());

    expect(outcome.reply.type).toBe("ack");
    expect(outcome.state.jobs[0]?.historyCursor).toBe(2);
  });

  it("rejects a changed final count unless the journal is unreadable", () => {
    expect(() =>
      applied(state([terminalPrevious()]), late({ historyLength: 4 })),
    ).toThrow("Runner final history count changed");
    expect(() =>
      applied(
        state([terminalPrevious()]),
        late({ historyLength: 2, historyFailure: "journal_unreadable" }),
      ),
    ).not.toThrow();
  });

  it("uses the legacy maximum without an output journal", () => {
    expect(() =>
      applied(
        state([terminalPrevious({ historyLength: 2001, historyCursor: 0 })]),
        late(
          { historyLength: 2001, historyCursor: 1 },
          { history: history(1) },
        ),
      ),
    ).toThrow("Runner history exceeds its final count");
  });
});

describe("terminal history recognition", () => {
  it("recognizes terminal history only for matching, diagnostic-only events", () => {
    const previous = terminalPrevious();
    const message = late();

    expect(isTerminalHistory(previous, message)).toBe(true);
    expect(
      isTerminalHistory(
        { ...previous, status: "running" },
        event(job({ status: "running" })),
      ),
    ).toBe(false);
    expect(isTerminalHistory(previous, event(job({ status: "failed" })))).toBe(
      false,
    );
    expect(
      isTerminalHistory(
        { ...previous, liveHistoryVersion: undefined },
        message,
      ),
    ).toBe(false);
    expect(
      isTerminalHistory({ ...previous, historyLength: undefined }, message),
    ).toBe(false);
    expect(isTerminalHistory(previous, { ...message, delta: undefined })).toBe(
      false,
    );
    expect(isTerminalHistory(previous, { ...message, result: result() })).toBe(
      false,
    );
    expect(isTerminalHistory(previous, { ...message, history: [] })).toBe(
      false,
    );
    expect(
      isTerminalHistory(previous, { ...message, history: undefined }),
    ).toBe(false);
  });
});
