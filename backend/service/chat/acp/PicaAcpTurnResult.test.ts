import { beforeEach, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { AgentStepFailedError } from "@/backend/error/AgentStepFailedError";
import { ChatError } from "@/backend/error/ChatErrors";
import { PicaAcpJobError } from "@/backend/error/PicaAcpJobError";
import { logDiagnostic, logEvent } from "@/backend/logging/Logger";
import { AgentToolReadinessError } from "@/backend/service/agents/tools/AgentToolReadinessError";
import { CHAT_LIMITS } from "@/definition/Chat";

import {
  errorCodeOf,
  logPicaJobEnd,
  logPicaJobStart,
  logPicaRunnerResult,
  picaAcpOutcome,
  readAnswer,
  requireCompleted,
  sumJobUsage,
  turnBeganEvent,
} from "./PicaAcpTurnResult";

import type { PlanSessionTurn } from "@/backend/agents/AgentPlanExecution";
import type { DatabaseLogSummary } from "@/backend/logging/DatabaseLogMetrics";
import type { ResolvedAgentAssignment } from "@/backend/service/agents/AgentAssignmentResolution";

vi.mock("@/backend/logging/Logger", () => ({
  logDiagnostic: vi.fn(),
  logEvent: vi.fn(),
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function turnOf(fields: Record<string, unknown> = {}): PlanSessionTurn {
  return doubleOf<PlanSessionTurn>({
    effective: {},
    errorCode: null,
    failure: null,
    sessionId: null,
    ...fields,
  });
}

function codeOf(action: () => void): unknown {
  try {
    action();
  } catch (error: unknown) {
    return error instanceof PicaAcpJobError ? error.code : error;
  }
  return null;
}

function cancellation(
  signal: AbortSignal,
  isStopRequested = false,
): Parameters<typeof picaAcpOutcome>[1] {
  return { isStopRequested, signal, stage: "turn" };
}

beforeEach(() => {
  vi.mocked(logEvent).mockClear();
  vi.mocked(logDiagnostic).mockClear();
});

it("builds the journal entry of a turn", () => {
  expect(turnBeganEvent(1, "message", "m1")).toEqual({
    kind: "turn",
    messageId: "m1",
    origin: "message",
    turn: 1,
  });
  const followUp = turnBeganEvent(2, "followUp", "m2");
  expect(followUp).toMatchObject({ origin: "followUp", turn: 2 });
  expect(
    Number.isNaN(Date.parse(String(Reflect.get(followUp, "startedAt")))),
  ).toBe(false);
});

it("requires a completed turn", () => {
  expect(codeOf(() => requireCompleted(turnOf()))).toBeNull();
  expect(codeOf(() => requireCompleted(turnOf({ failure: "cancelled" })))).toBe(
    "cancelled",
  );
  expect(codeOf(() => requireCompleted(turnOf({ errorCode: "x" })))).toBe("x");
  expect(
    codeOf(() =>
      requireCompleted(turnOf({ errorCode: "y", failure: "cancelled" })),
    ),
  ).toBe("y");
  expect(codeOf(() => requireCompleted(turnOf({ failure: "timeout" })))).toBe(
    "timeout",
  );
  expect(codeOf(() => requireCompleted(turnOf({ failure: "provider" })))).toBe(
    "providerFailed",
  );
});

it("reads and checks an answer", () => {
  expect(readAnswer("  hello ")).toBe("hello");
  expect(codeOf(() => readAnswer("   "))).toBe("invalidOutput");
  expect(
    codeOf(() => readAnswer("a".repeat(CHAT_LIMITS.answerCharacters + 1))),
  ).toBe("invalidOutput");
});

it("names the code of known failures only", () => {
  expect(errorCodeOf(new PicaAcpJobError("a"))).toBe("a");
  expect(errorCodeOf(new AgentError("agent_tool_not_ready"))).toBe(
    "agent_tool_not_ready",
  );
  expect(errorCodeOf(new ChatError("invalidInput"))).toBe("invalidInput");
  expect(errorCodeOf(new AgentExecutionError("credentialsInText"))).toBe(
    "credentialsInText",
  );
  expect(errorCodeOf(new Error("x"))).toBeNull();
});

it("maps an aborted job to its outcome", () => {
  const abortedWith = (reason: unknown): AbortSignal =>
    AbortSignal.abort(reason);
  expect(picaAcpOutcome(null, cancellation(abortedWith("stepLimit")))).toEqual({
    errorCode: "stepLimit",
    state: "failed",
  });
  expect(picaAcpOutcome(null, cancellation(abortedWith("timeout")))).toEqual({
    errorCode: "timeout",
    state: "failed",
  });
  expect(
    picaAcpOutcome(null, cancellation(abortedWith("adminRevoked"))),
  ).toEqual({
    errorCode: "adminRevoked",
    state: "failed",
  });
  expect(picaAcpOutcome(null, cancellation(abortedWith("x"), true))).toEqual({
    errorCode: null,
    state: "stopped",
  });
  expect(picaAcpOutcome(null, cancellation(abortedWith("x")))).toEqual({
    errorCode: "interrupted",
    state: "interrupted",
  });
});

it("maps a failure to its outcome with its detail", () => {
  const signal = new AbortController().signal;
  expect(
    picaAcpOutcome(new PicaAcpJobError("code"), cancellation(signal)),
  ).toEqual({ detail: { stage: "turn" }, errorCode: "code", state: "failed" });
  const readiness = new AgentToolReadinessError(
    "workspace",
    doubleOf("missing"),
    doubleOf("why"),
  );
  expect(picaAcpOutcome(readiness, cancellation(signal)).detail).toEqual({
    diagnostic: "why",
    stage: "turn",
    tool: "workspace",
    toolStatus: "missing",
  });
  expect(
    picaAcpOutcome(new AgentStepFailedError("s1", "why"), cancellation(signal))
      .detail,
  ).toEqual({ cause: "why", stage: "turn", step: "s1" });
  expect(
    picaAcpOutcome(new AgentStepFailedError("s1"), cancellation(signal)).detail,
  ).toEqual({ stage: "turn", step: "s1" });
  expect(logDiagnostic).not.toHaveBeenCalled();
  const unknown = new Error("boom");
  expect(picaAcpOutcome(unknown, cancellation(signal))).toEqual({
    detail: { stage: "turn" },
    errorCode: "general",
    state: "failed",
  });
  expect(logDiagnostic).toHaveBeenCalledWith(
    "PicaAcpJob",
    "error",
    "[pages] A Pica job failed.",
    unknown,
  );
});

it("logs the start of a job", () => {
  logPicaJobStart(
    doubleOf<ResolvedAgentAssignment>({
      connection: { id: "c1", provider: "p" },
      model: "m",
      reasoningEffort: "low",
    }),
  );
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      event: "pica.job.started",
      level: "info",
      metadata: {
        connectionId: "c1",
        model: "m",
        provider: "p",
        reasoningEffort: "low",
      },
    }),
  );
});

it("logs the result of the runner", () => {
  const connection = doubleOf<Parameters<typeof logPicaRunnerResult>[0]>({
    id: "c1",
    provider: "p",
  });
  logPicaRunnerResult(
    connection,
    turnOf({
      effective: {
        adapter: "a",
        model: "m",
        modelOption: "mo",
        reasoningEffort: "r",
      },
      sessionId: "s",
    }),
  );
  logPicaRunnerResult(connection, turnOf({ failure: "timeout" }));
  expect(vi.mocked(logEvent).mock.calls[0]?.[0]).toMatchObject({
    level: "info",
    metadata: {
      adapter: "a",
      hasSession: true,
      model: "m",
      modelOption: "mo",
      reasoningEffort: "r",
    },
  });
  expect(vi.mocked(logEvent).mock.calls[1]?.[0]).toMatchObject({
    level: "warn",
    metadata: {
      adapter: null,
      failure: "timeout",
      hasSession: false,
      model: null,
      modelOption: null,
      reasoningEffort: null,
    },
  });
});

it("logs the end of a job", () => {
  const metrics = doubleOf<DatabaseLogSummary>({ databaseQueries: 3 });
  logPicaJobEnd({ errorCode: null, state: "stopped" }, metrics);
  logPicaJobEnd(
    {
      detail: { stage: "turn" as never },
      errorCode: "x",
      state: "failed",
    },
    metrics,
  );
  expect(logEvent).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      level: "info",
      metadata: { code: null, databaseQueries: 3, status: "stopped" },
    }),
  );
  expect(vi.mocked(logEvent).mock.calls[1]?.[0]).toMatchObject({
    level: "error",
    metadata: { code: "x", stage: "turn" },
  });
});

it("sums the tokens of the turns", () => {
  const usage = { context: null, cost: null };
  expect(sumJobUsage(usage, [], false)).toEqual({ ...usage, tokens: null });
  expect(sumJobUsage(usage, [null], false).tokens).toBeNull();
  const tokens = { input: 1, output: 2, total: 3 };
  expect(sumJobUsage(usage, [tokens, tokens], false).tokens).toEqual({
    input: 2,
    isPartial: false,
    output: 4,
    total: 6,
  });
  expect(sumJobUsage(usage, [tokens, null], false).tokens?.isPartial).toBe(
    true,
  );
  expect(sumJobUsage(usage, [tokens], true).tokens?.isPartial).toBe(true);
});
