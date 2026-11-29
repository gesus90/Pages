import { describe, expect, it } from "vitest";

import { UNKNOWN_CONTEXT } from "./AgentSessionUsage";
import { buildPromptUsage } from "./AgentSessionPromptUsage";

import type { AcpProviderId } from "@/definition/AgentConfiguration";
import type {
  AgentSessionReportedValue,
  AgentSessionTurnUsage,
} from "@/definition/AgentSessionJournal";
import type { AgentSessionAttemptRecord } from "./AgentSessionStore";
import type { TurnTokenDelta } from "./AgentSessionUsage";

function confirmed(value: string | null): AgentSessionReportedValue {
  return {
    value,
    source: value === null ? null : "acp_usage_report",
    reportedAt: null,
  };
}

function attemptOf(
  provider: AcpProviderId,
  overrides: Partial<AgentSessionAttemptRecord> = {},
): AgentSessionAttemptRecord {
  return {
    key: {
      planId: "plan-1",
      runId: "run-1",
      stepId: "step-1",
      attemptId: "attempt-1",
    },
    userId: "user-1",
    provider,
    instanceId: "instance-1",
    groupId: null,
    state: "running",
    context: UNKNOWN_CONTEXT,
    confirmedModel: confirmed(null),
    confirmedReasoning: confirmed(null),
    workspace: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const DELTA: TurnTokenDelta = {
  isReset: false,
  tokens: {
    inputTokens: 10,
    outputTokens: 4,
    cacheReadTokens: 2,
    cacheWriteTokens: 1,
    totalTokens: 17,
    inputIncludesCache: false,
    isPartial: false,
  },
};

function build(
  attempt: AgentSessionAttemptRecord,
  delta: TurnTokenDelta | null,
  nativeSessionId: string | null = "native-1",
): AgentSessionTurnUsage {
  return buildPromptUsage({
    attempt,
    turn: 3,
    delta,
    nativeSessionId: nativeSessionId ?? undefined,
    reportedAt: "2026-01-01T00:00:01.000Z",
  });
}

describe("buildPromptUsage", () => {
  it("marks a prompt without tokens as partial", () => {
    const usage = build(attemptOf("opencode"), null);

    expect(usage).toMatchObject({
      inputTokens: null,
      totalTokens: null,
      inputIncludesCache: false,
      isPartial: true,
      attemptId: "attempt-1",
      turn: 3,
      provider: "opencode",
      model: null,
      reportedAt: "2026-01-01T00:00:01.000Z",
    });
    expect(usage.claudeObservation).toBeUndefined();
    expect(usage.codex).toBeUndefined();
  });

  it("leaves the cache counting of Antigravity unknown without tokens", () => {
    expect(build(attemptOf("antigravity"), null).inputIncludesCache).toBeNull();
  });

  it("copies the counted tokens of another provider", () => {
    const usage = build(
      attemptOf("opencode", { confirmedModel: confirmed("model-x") }),
      DELTA,
    );

    expect(usage).toMatchObject({ ...DELTA.tokens, model: "model-x" });
    expect(usage.claudeObservation).toBeUndefined();
  });

  it("observes a Claude Code prompt with the canonical confirmed model", () => {
    const usage = build(
      attemptOf("claude_code", {
        confirmedModel: confirmed("Anthropic/Claude-Haiku-5.5"),
        requestedModel: "haiku",
      }),
      DELTA,
    );

    expect(usage.model).toBe("Anthropic/Claude-Haiku-5.5");
    expect(usage.claudeObservation).toEqual({
      sessionId: "native-1",
      id: "attempt-1:3",
      kind: "prompt",
      models: [
        {
          model: "claude-haiku-5-5",
          inputTokens: 10,
          outputTokens: 4,
          cacheReadTokens: 2,
          cacheWriteTokens: 1,
        },
      ],
    });
  });

  it("falls back to the requested model and then to an unknown one for Claude Code", () => {
    const requested = build(
      attemptOf("claude_code", { requestedModel: "haiku" }),
      DELTA,
    );
    const unknown = build(attemptOf("claude_code"), DELTA);

    expect(requested.model).toBe("haiku");
    expect(requested.claudeObservation?.models[0]?.model).toBe("haiku");
    expect(unknown.model).toBeNull();
    expect(unknown.claudeObservation?.models[0]?.model).toBe("unknown");
  });

  it("makes no Claude observation without a native session or without tokens", () => {
    expect(
      build(attemptOf("claude_code"), DELTA, null).claudeObservation,
    ).toBeUndefined();
    expect(
      build(attemptOf("claude_code"), null).claudeObservation,
    ).toBeUndefined();
  });
});

describe("buildPromptUsage for Codex", () => {
  it("attaches the Codex source and falls back to the requested model", () => {
    const usage = build(
      attemptOf("codex_cli", {
        connectionId: "connection-1",
        agentId: "agent-1",
        requestedModel: "gpt-5",
      }),
      DELTA,
    );

    expect(usage.model).toBe("gpt-5");
    expect(usage.codex).toEqual({
      connectionId: "connection-1",
      agentId: "agent-1",
      report: null,
    });
  });

  it("keeps a confirmed Codex model and tolerates missing identifiers", () => {
    const confirmedUsage = build(
      attemptOf("codex_cli", {
        confirmedModel: confirmed("gpt-5.1"),
        requestedModel: "gpt-5",
      }),
      null,
    );
    const bare = build(attemptOf("codex_cli"), null);

    expect(confirmedUsage.model).toBe("gpt-5.1");
    expect(confirmedUsage.codex).toMatchObject({
      connectionId: "",
      agentId: "",
    });
    expect(bare.model).toBeNull();
  });
});
