import { describe, expect, it } from "vitest";

import {
  closeoutFailureCode,
  closedSessionChanges,
  createSessionRecord,
  failureCode,
  hasPlanStepTimedOut,
  initialStepAttemptId,
  isConfirmedPlanCancellation,
  planCompletedFailure,
  recordUsesMcp,
  runnerLabel,
  turnFailureCode,
  withTurn,
} from "./AgentPlanSessionRecords";

import type {
  PlanSessionClosed,
  PlanSessionTurn,
} from "@/backend/agents/AgentPlanExecution";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { NodeRun } from "./AgentPlanStepContext";
import type { SessionRecordStart } from "./AgentPlanSessionRecords";

/** Narrows a deliberately partial test double to the type the code under test expects. */
function cast<T>(value: unknown): T {
  return value as T;
}

function startOf(
  provider: string,
  overrides: Partial<SessionRecordStart> = {},
): SessionRecordStart {
  return {
    instanceId: "instance",
    contract: null,
    usesMcp: true,
    prepared: {
      options: { timeout: 1 },
      definition: { name: "definition" },
      input: {
        directory: "/work",
        agent: {
          model: "model",
          reasoningEffort: "high",
          connection: { id: "c", name: "Connection", provider },
        },
      },
    },
    ...overrides,
  } as unknown as SessionRecordStart;
}

function turnOf(overrides: object = {}): PlanSessionTurn {
  return {
    sessionId: "session",
    endedAt: "end",
    effective: { model: "m" },
    events: [],
    failure: null,
    errorCode: null,
    permissionDenials: 0,
    ...overrides,
  } as unknown as PlanSessionTurn;
}

function closedOf(overrides: object = {}): PlanSessionClosed {
  return {
    isConfirmed: true,
    exit: { code: 0, signal: null },
    endedAt: "closed",
    containment: "group",
    leftovers: 0,
    ...overrides,
  } as unknown as PlanSessionClosed;
}

describe("createSessionRecord", () => {
  it("creates an interactive record for an ACP provider", () => {
    const record = createSessionRecord(
      startOf("claude_code", { attemptId: "attempt" }),
    );
    expect(record).toMatchObject({
      runner: "claude_code",
      mode: "interactive",
      attemptId: "attempt",
      closeout: "pending",
      requested: {
        runner: "claude_code",
        connectionId: "c",
        connectionName: "Connection",
        unattended: "pending",
        mcp: true,
        directory: "/work",
      },
    });
  });

  it("creates a request record for an API provider with a fresh attempt", () => {
    const record = createSessionRecord(startOf("anthropic"));
    expect(record).toMatchObject({
      runner: "api",
      mode: "request",
      closeout: "not_needed",
      requested: { unattended: "request without tools", directory: null },
    });
    expect(record.attemptId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("honors an explicit request flag for an ACP provider", () => {
    const record = createSessionRecord(
      startOf("codex_cli", { isRequest: true }),
    );
    expect(record.runner).toBe("api");
    expect(record.mode).toBe("request");
    const forced = createSessionRecord(
      startOf("anthropic", { isRequest: false }),
    );
    expect(forced.runner).toBe("api");
    expect(forced.mode).toBe("interactive");
  });
});

describe("record helpers", () => {
  it("reports MCP use", () => {
    expect(recordUsesMcp(null)).toBe(false);
    expect(
      recordUsesMcp(cast<AgentPlanSessionRecord>({ requested: { mcp: true } })),
    ).toBe(true);
  });

  it("labels the runner", () => {
    expect(runnerLabel(cast<AgentPlanSessionRecord>({ runner: "api" }))).toBe(
      "API request",
    );
    expect(
      runnerLabel(cast<AgentPlanSessionRecord>({ runner: "codex_cli" })),
    ).toBe("Codex CLI over ACP");
  });
});

describe("withTurn", () => {
  const record = {
    sessionId: "old",
    effective: { kept: "value", model: "old" },
    events: ["Full environment – old", "Full environment – same", "other"],
  } as unknown as AgentPlanSessionRecord;

  it("merges the turn, sanitizes and keeps unrepeated environment lines", () => {
    const result = withTurn(
      record,
      turnOf({
        providerFailure: "failure",
        effective: { model: "x".repeat(3000) },
        events: ["Full environment – same", "new"],
      }),
    );
    expect(result.providerFailure).toBe("failure");
    expect(result.sessionId).toBe("session");
    expect(result.turnEndedAt).toBe("end");
    expect(result.effective?.kept).toBe("value");
    expect(result.effective?.model).toHaveLength(2000);
    expect(result.events).toEqual([
      "Full environment – old",
      "Full environment – same",
      "new",
    ]);
  });

  it("keeps the old session and effective values without reports", () => {
    const result = withTurn(
      { ...record, effective: null },
      turnOf({ sessionId: null, effective: undefined }),
    );
    expect(result.sessionId).toBe("old");
    expect(result.effective).toEqual({});
    expect("providerFailure" in result).toBe(false);
  });
});

describe("failure codes", () => {
  it.each([
    [{ failure: "timeout" }, "timeout"],
    [{ errorCode: "plan_x" }, "plan_x"],
    [{ permissionDenials: 1 }, "plan_runner_permission_denied"],
    [{ failure: "incomplete" }, "plan_runner_incomplete"],
    [{ failure: "crashed" }, "plan_runner_failed"],
    [{}, null],
  ])("names the turn failure %j", (turn, expected) => {
    expect(turnFailureCode(turnOf(turn))).toBe(expected);
  });

  it.each([
    [{ isConfirmed: false }, "plan_closeout_failed"],
    [{ exit: null }, "plan_runner_failed"],
    [{ exit: { code: 1, signal: null } }, "plan_runner_failed"],
    [{ exit: { code: 0, signal: "SIGKILL" } }, "plan_runner_failed"],
    [{}, null],
  ])("names the closeout failure %j", (closed, expected) => {
    expect(closeoutFailureCode(closedOf(closed))).toBe(expected);
  });

  it("prefers the turn failure over the closeout failure", () => {
    expect(
      failureCode(turnOf({ failure: "timeout" }), closedOf({ exit: null })),
    ).toBe("timeout");
    expect(failureCode(turnOf(), closedOf({ exit: null }))).toBe(
      "plan_runner_failed",
    );
    expect(failureCode(turnOf(), closedOf())).toBeNull();
  });

  it("settles the changes of a closed session", () => {
    expect(closedSessionChanges(closedOf())).toMatchObject({
      closeout: "confirmed",
      containment: "group",
      resultCode: 0,
    });
    expect(
      closedSessionChanges(closedOf({ isConfirmed: false })),
    ).toMatchObject({
      closeout: "failed",
      containment: undefined,
      resultCode: -1,
    });
  });
});

describe("deadlines and cancellation", () => {
  function timedOut(): AbortSignal {
    const controller = new AbortController();
    controller.abort(new DOMException("late", "TimeoutError"));
    return controller.signal;
  }

  function stopped(): AbortSignal {
    const controller = new AbortController();
    controller.abort();
    return controller.signal;
  }

  it("tells a deadline from a stop", () => {
    expect(hasPlanStepTimedOut(timedOut())).toBe(true);
    expect(hasPlanStepTimedOut(stopped())).toBe(false);
    expect(hasPlanStepTimedOut(new AbortController().signal)).toBe(false);
    const other = new AbortController();
    other.abort("text");
    expect(hasPlanStepTimedOut(other.signal)).toBe(false);
  });

  it("confirms a cancellation only after cleanup and not for a timeout", () => {
    const turn = turnOf({ failure: "cancelled" });
    expect(isConfirmedPlanCancellation(turn, closedOf(), stopped())).toBe(true);
    expect(isConfirmedPlanCancellation(turn, closedOf(), timedOut())).toBe(
      false,
    );
    expect(
      isConfirmedPlanCancellation(
        turn,
        closedOf({ isConfirmed: false }),
        stopped(),
      ),
    ).toBe(false);
    expect(isConfirmedPlanCancellation(turnOf(), closedOf(), stopped())).toBe(
      false,
    );
  });

  it("combines the deadline, the turn and the cleanup", () => {
    expect(
      planCompletedFailure(
        turnOf(),
        closedOf({ isConfirmed: false }),
        stopped(),
      ),
    ).toBe("plan_closeout_failed");
    expect(planCompletedFailure(turnOf(), closedOf(), timedOut())).toBe(
      "timeout",
    );
    expect(planCompletedFailure(turnOf(), closedOf(), stopped())).toBeNull();
  });
});

describe("initialStepAttemptId", () => {
  function nodeOf(overrides: object = {}, step: object | null = {}): NodeRun {
    return {
      step: { step: { id: "n" } },
      run: {
        steps:
          step === null
            ? []
            : [{ id: "n", execution: { attemptId: "a" }, ...step }],
      },
      ...overrides,
    } as unknown as NodeRun;
  }

  it("reuses the first attempt", () => {
    expect(initialStepAttemptId(nodeOf())).toBe("a");
    expect(initialStepAttemptId(nodeOf({}, { activation: 1 }))).toBe("a");
  });

  it("starts fresh for retries, loops, events and later rounds", () => {
    expect(initialStepAttemptId(nodeOf({ retry: {} }))).toBeUndefined();
    expect(initialStepAttemptId(nodeOf({ loop: {} }))).toBeUndefined();
    expect(initialStepAttemptId(nodeOf({ event: {} }))).toBeUndefined();
    expect(initialStepAttemptId(nodeOf({}, { activation: 2 }))).toBeUndefined();
  });

  it("has no attempt without a recorded step or execution", () => {
    expect(initialStepAttemptId(nodeOf({}, null))).toBeUndefined();
    expect(
      initialStepAttemptId(nodeOf({}, { execution: undefined })),
    ).toBeUndefined();
  });
});
