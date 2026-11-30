import { describe, expect, it, vi } from "vitest";

import {
  canResumeAfterRestart,
  decideAutomaticRestart,
  decidePlanRetryContinuation,
  decidePlanStepCompletion,
  decidePlanStepRetry,
  decideRestartSessionMode,
  hasToolActivity,
  resumableSessionId,
} from "./AgentPlanStepDecision";

import type { PlanRetryWork } from "./AgentPlanStepDecision";
import type { AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanRetry } from "@/definition/AgentPlanRetry";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";

/** Stands in for a collaborator of any type in a test. */
function double(value: object): never {
  return value as never;
}

type Result = Partial<AgentPlanStepResult>;

function sessionOf(overrides: object = {}): AgentPlanSessionRecord {
  return {
    attemptId: "attempt-1",
    sessionId: "native-1",
    endedAt: "2026-01-01T00:00:00.000Z",
    closeout: "confirmed",
    events: [],
    continuationCapabilities: { canResume: true },
    effective: { accessPolicy: "yolo v2" },
    ...overrides,
  } as unknown as AgentPlanSessionRecord;
}

function failed(error: string | undefined, session?: object | null): Result {
  return double({
    status: "failed",
    error,
    session: session === null ? undefined : sessionOf(session),
  });
}

function workOf(overrides: Partial<PlanRetryWork> = {}): PlanRetryWork {
  return {
    isSharedSession: false,
    lastSession: () => null,
    ...overrides,
  };
}

function retryOf(overrides: object = {}): AgentPlanRetry {
  return {
    state: "waiting",
    reason: "repair",
    attempts: [],
    nextAttemptAt: null,
    ...overrides,
  } as unknown as AgentPlanRetry;
}

const infrastructure = { failureClass: "infrastructure", code: "x" };

describe("hasToolActivity and resumableSessionId", () => {
  it("detects tool events and tool effects", () => {
    expect(hasToolActivity(sessionOf({ events: ["tool read"] }))).toBe(true);
    expect(hasToolActivity(sessionOf({ events: ["message"] }))).toBe(false);
    expect(hasToolActivity(sessionOf({ effects: { tools: "some" } }))).toBe(
      true,
    );
    expect(hasToolActivity(sessionOf({ effects: { tools: "none" } }))).toBe(
      false,
    );
  });

  it("returns the session only when it can resume under the current policy", () => {
    expect(resumableSessionId(sessionOf())).toBe("native-1");
    expect(resumableSessionId(null)).toBeNull();
    expect(resumableSessionId(sessionOf({ sessionId: "" }))).toBeNull();
    expect(resumableSessionId(sessionOf({ sessionId: undefined }))).toBeNull();
    expect(
      resumableSessionId(
        sessionOf({ continuationCapabilities: { canResume: false } }),
      ),
    ).toBeNull();
    expect(
      resumableSessionId(sessionOf({ continuationCapabilities: undefined })),
    ).toBeNull();
    expect(
      resumableSessionId(sessionOf({ effective: { accessPolicy: "yolo v1" } })),
    ).toBeNull();
    expect(resumableSessionId(sessionOf({ effective: {} }))).toBeNull();
    expect(resumableSessionId(sessionOf({ effective: undefined }))).toBeNull();
  });
});

describe("decidePlanStepCompletion", () => {
  it("names a stop, a success and the class of a failure", () => {
    expect(decidePlanStepCompletion({ status: "failed" }, true)).toEqual({
      kind: "stopped",
    });
    expect(decidePlanStepCompletion({ status: "succeeded" }, false)).toEqual({
      kind: "succeeded",
    });
    expect(
      decidePlanStepCompletion(
        { status: "failed", error: "plan_acp_session_failed" },
        false,
      ),
    ).toEqual({ kind: "failed", failureClass: "infrastructure" });
  });
});

describe("decidePlanStepRetry guards", () => {
  it("ignores results that did not fail, scripts and exhausted returns", () => {
    expect(
      decidePlanStepRetry({ status: "succeeded" }, workOf(), null),
    ).toBeNull();
    expect(
      decidePlanStepRetry(
        failed("plan_acp_session_failed"),
        workOf({ isScript: true }),
        null,
      ),
    ).toBeNull();
    expect(
      decidePlanStepRetry(
        failed("plan_acp_session_failed", {
          acceptance: { issues: ["todo_returns_exhausted"] },
        }),
        workOf(),
        null,
      ),
    ).toBeNull();
  });

  it("ends a first harm or functional failure without a sequence", () => {
    expect(decidePlanStepRetry(failed("forbidden"), workOf(), null)).toBeNull();
    expect(decidePlanStepRetry(failed(undefined), workOf(), null)).toBeNull();
  });

  it("blocks a later harm failure with a hard stop", () => {
    const retry = decidePlanStepRetry(
      failed("forbidden"),
      workOf(),
      retryOf({ requiredResumeSessionId: "pinned" }),
    );

    expect(retry).toMatchObject({
      state: "blocked",
      reason: "hard_stop",
      failureClass: "harm",
      requiredResumeSessionId: "pinned",
      nextAttemptAt: null,
    });
  });

  it("blocks a failure that has no agent turn to go back to", () => {
    const retry = decidePlanStepRetry(
      failed("plan_invalid"),
      workOf(),
      retryOf(),
    );

    expect(retry).toMatchObject({ state: "blocked", reason: "failed" });
  });
});

describe("decidePlanStepRetry waiting", () => {
  it("sends a form failure back to the agent", () => {
    const retry = decidePlanStepRetry(
      failed("plan_json_invalid", {
        acceptance: { issues: ["a".repeat(300)] },
      }),
      workOf(),
      null,
    );

    expect(retry).toMatchObject({
      state: "waiting",
      reason: "repair",
      failureClass: "form",
    });
    expect(retry?.attempts[0]?.issues?.[0]).toHaveLength(200);
    expect(retry?.attempts[0]).toMatchObject({
      attemptId: "attempt-1",
      sessionId: "native-1",
    });
    expect(retry?.requiredResumeSessionId).toBe("native-1");
  });

  it("limits the recorded issues", () => {
    const issues = Array.from({ length: 60 }, (_, index) => `issue ${index}`);
    const retry = decidePlanStepRetry(
      failed("plan_json_invalid", { acceptance: { issues } }),
      workOf(),
      null,
    );

    expect(retry?.attempts[0]?.issues).toHaveLength(50);
  });

  it("waits after a session failure with a growing delay", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const retry = decidePlanStepRetry(
      failed("plan_acp_session_failed"),
      workOf(),
      retryOf({ attempts: [infrastructure] }),
    );
    vi.useRealTimers();

    expect(retry).toMatchObject({
      state: "waiting",
      reason: "session",
      nextAttemptAt: "2026-01-01T00:01:00.000Z",
    });
  });

  it("calls a provider failure transient", () => {
    const retry = decidePlanStepRetry(
      failed("provider_unavailable"),
      workOf(),
      null,
    );

    expect(retry).toMatchObject({ state: "waiting", reason: "transient" });
  });

  it("waits for the reset of a quota", () => {
    const retry = decidePlanStepRetry(
      failed("provider_quota_exhausted", {
        providerFailure: { resetAt: "2999-01-01T00:00:00.000Z" },
      }),
      workOf(),
      null,
    );

    expect(retry).toMatchObject({
      reason: "quota",
      resetAt: "2999-01-01T00:00:00.000Z",
      nextAttemptAt: "2999-01-01T00:01:00.000Z",
    });
  });

  it("records an attempt without session from the last known one", () => {
    const retry = decidePlanStepRetry(
      failed("plan_acp_session_failed", null),
      workOf({ lastSession: () => sessionOf({ sessionId: "known" }) }),
      null,
    );

    expect(retry?.attempts[0]).toMatchObject({
      attemptId: null,
      sessionId: "known",
    });
    expect(retry?.attempts[0]?.endedAt).toMatch(/^\d{4}-/u);
  });

  it("keeps a missing session id of an attempt null", () => {
    const retry = decidePlanStepRetry(
      failed("plan_acp_session_failed", {
        sessionId: undefined,
        continuationCapabilities: undefined,
      }),
      workOf(),
      null,
    );

    expect(retry?.attempts[0]?.sessionId).toBeNull();
    expect(retry?.requiredResumeSessionId).toBeUndefined();
  });
});

describe("decidePlanStepRetry changing input", () => {
  it("treats a result that stopped failing as open", () => {
    let reads = 0;
    const result = {
      get status() {
        reads += 1;
        return reads === 1 ? "failed" : "succeeded";
      },
    } as unknown as Result;

    expect(decidePlanStepRetry(result, workOf(), retryOf())).toMatchObject({
      state: "blocked",
      failureClass: "open",
    });
  });

  it("continues a session that proves resumable only later", () => {
    let reads = 0;
    const session = sessionOf();
    Object.defineProperty(session, "continuationCapabilities", {
      get: () => {
        reads += 1;
        return { canResume: reads > 1 };
      },
    });

    expect(
      decidePlanStepRetry(
        { status: "failed", error: "plan_acp_session_failed", session },
        workOf(),
        null,
      ),
    ).toMatchObject({ state: "waiting" });
  });
});

function decide(
  error: string,
  session: object | null,
  work: Partial<PlanRetryWork> = {},
  previous: AgentPlanRetry | null = null,
): AgentPlanRetry | null {
  return decidePlanStepRetry(
    failed(error, session),
    workOf({ lastSession: () => null, ...work }),
    previous,
  );
}

describe("decidePlanStepRetry blockers", () => {
  it("blocks without any record of the session", () => {
    expect(decide("plan_acp_session_failed", null)?.reason).toBe(
      "effect_unknown",
    );
  });

  it("blocks when the cleanup is not confirmed", () => {
    expect(
      decide("plan_acp_session_failed", { closeout: "pending" })?.reason,
    ).toBe("closeout_unconfirmed");
    expect(
      decide("plan_acp_session_failed", { closeout: "not_needed" })?.state,
    ).toBe("waiting");
  });

  it("follows a required session only after a failed resume", () => {
    const previous = retryOf({ requiredResumeSessionId: "pinned" });

    expect(decide("acp_session_resume_failed", {}, {}, previous)?.reason).toBe(
      "resume_unavailable",
    );
    expect(decide("plan_acp_session_failed", {}, {}, previous)?.state).toBe(
      "waiting",
    );
  });

  it("blocks a shared session that cannot resume", () => {
    const session = { continuationCapabilities: { canResume: false } };

    expect(
      decide("plan_acp_session_failed", session, { isSharedSession: true })
        ?.reason,
    ).toBe("resume_unavailable");
  });

  it("blocks a remote attempt without evidence unless it only reads", () => {
    const session = { continuationCapabilities: undefined };

    expect(
      decide("plan_acp_session_failed", session, { isRemote: true })?.reason,
    ).toBe("remote_evidence_missing");
    expect(
      decide("plan_acp_session_failed", session, {
        isRemote: true,
        isReadOnly: true,
      })?.state,
    ).toBe("waiting");
    expect(
      decide(
        "plan_acp_session_failed",
        { ...session, effects: { tools: "none" } },
        { isRemote: true },
      )?.state,
    ).toBe("waiting");
  });
});

describe("decidePlanStepRetry safety stops", () => {
  it("blocks tool effects that nobody can reconcile", () => {
    const tools = { events: ["tool write"] };

    expect(
      decide("plan_acp_session_failed", {
        ...tools,
        continuationCapabilities: { canResume: false },
      })?.reason,
    ).toBe("session_not_kept");
    expect(
      decide("plan_acp_session_failed", {
        ...tools,
        continuationCapabilities: undefined,
      })?.reason,
    ).toBe("effect_unknown");
  });

  it("continues a resumable session even after tool events", () => {
    expect(
      decide("plan_acp_session_failed", { events: ["tool write"] })?.state,
    ).toBe("waiting");
  });

  it("blocks a quota without a reset", () => {
    expect(decide("provider_quota_exhausted", {})?.reason).toBe(
      "reset_unknown",
    );
  });

  it("blocks when the budget of the class is used up", () => {
    const previous = retryOf({
      attempts: [infrastructure, infrastructure, infrastructure],
    });

    expect(decide("plan_acp_session_failed", {}, {}, previous)?.reason).toBe(
      "exhausted",
    );
  });

  it("counts older attempts by the class of their code", () => {
    const previous = retryOf({
      attempts: [{ code: "plan_acp_session_failed" }],
    });

    expect(decide("plan_acp_session_failed", {}, {}, previous)?.state).toBe(
      "waiting",
    );
  });
});

describe("decidePlanRetryContinuation", () => {
  const attempt = (code: string, sessionId: string | null): object => ({
    code,
    sessionId,
  });

  it("continues a session pinned by the retry", () => {
    expect(
      decidePlanRetryContinuation(
        retryOf({
          requiredResumeSessionId: "pinned",
          attempts: [attempt("x", null)],
        }),
        null,
      ),
    ).toEqual({
      attemptNumber: 2,
      resumeSessionId: "pinned",
      isNewSessionAfterFailure: false,
    });
  });

  it("prefers the session of the newest attempt", () => {
    expect(
      decidePlanRetryContinuation(
        retryOf({
          requiredResumeSessionId: "pinned",
          attempts: [attempt("x", "newest")],
        }),
        null,
      ).resumeSessionId,
    ).toBe("newest");
  });

  it("continues the last session when it can resume", () => {
    expect(
      decidePlanRetryContinuation(
        retryOf({ attempts: [attempt("x", "native-1")] }),
        sessionOf(),
      ),
    ).toMatchObject({
      resumeSessionId: "native-1",
      isNewSessionAfterFailure: false,
    });
  });

  it("opens a new session when nothing can continue", () => {
    expect(
      decidePlanRetryContinuation(
        retryOf({ attempts: [attempt("x", "other")] }),
        sessionOf(),
      ),
    ).toEqual({
      attemptNumber: 2,
      resumeSessionId: null,
      isNewSessionAfterFailure: true,
    });
    expect(decidePlanRetryContinuation(retryOf(), null)).toMatchObject({
      attemptNumber: 1,
      resumeSessionId: null,
    });
  });

  it("opens a new session after a failed resume", () => {
    expect(
      decidePlanRetryContinuation(
        retryOf({
          requiredResumeSessionId: "pinned",
          attempts: [attempt("acp_session_resume_failed", "pinned")],
        }),
        null,
      ).isNewSessionAfterFailure,
    ).toBe(true);
  });
});

describe("restart decisions", () => {
  it("resumes steps that did not fail or failed technically", () => {
    expect(canResumeAfterRestart(double({ status: "running" }))).toBe(true);
    expect(
      canResumeAfterRestart(
        double({
          status: "failed",
          error: "plan_acp_session_failed",
        }),
      ),
    ).toBe(true);
    expect(
      canResumeAfterRestart(double({ status: "failed", error: "forbidden" })),
    ).toBe(false);
  });

  it("waits for the automatic restarts of the budget", () => {
    expect(decideAutomaticRestart(1)).toEqual({
      kind: "wait",
      delayMilliseconds: 10_000,
    });
    expect(decideAutomaticRestart(3)).toEqual({
      kind: "wait",
      delayMilliseconds: 300_000,
    });
    expect(decideAutomaticRestart(0)).toEqual({
      kind: "wait",
      delayMilliseconds: 10_000,
    });
    expect(decideAutomaticRestart(4)).toEqual({ kind: "exhausted" });
  });

  it("chooses the session mode of a restart", () => {
    expect(decideRestartSessionMode([], true)).toBe("native_resume");
    expect(
      decideRestartSessionMode([null, undefined, sessionOf()], false),
    ).toBe("new_session");
    expect(
      decideRestartSessionMode([sessionOf({ events: ["tool x"] })], false),
    ).toBe("effect_unknown");
  });
});
