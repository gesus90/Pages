import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readOpenCodeNativeUsage } from "./OpenCodeNativeUsage";
import { chargeOpenRouterMessage } from "./OpenRouterPricing";
import {
  readCodexUsageReport,
  recordOpenCodeMessages,
} from "./AgentSessionProviderUsage";
import { logCaughtError, logDiagnostic } from "@/backend/logging/Logger";
import {
  NOW,
  attempt,
  createRecorder,
  doubles,
  events,
  messageChunk,
  resetDoubles,
  thoughtChunk,
} from "./AgentSessionRecorderTestFixture";

import type { SessionUpdate } from "@agentclientprotocol/sdk";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));
vi.mock("./AgentSessionProviderUsage", () => ({
  readCodexUsageReport: vi.fn(),
  recordOpenCodeMessages: vi.fn(),
}));
vi.mock("./OpenCodeNativeUsage", () => ({ readOpenCodeNativeUsage: vi.fn() }));
vi.mock("./OpenRouterPricing", () => ({ chargeOpenRouterMessage: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  resetDoubles();
  vi.mocked(readCodexUsageReport).mockReset().mockReturnValue(false);
  vi.mocked(recordOpenCodeMessages).mockReset();
  vi.mocked(readOpenCodeNativeUsage).mockReset().mockReturnValue([]);
  vi.mocked(chargeOpenRouterMessage).mockReset();
  vi.mocked(logCaughtError).mockReset();
  vi.mocked(logDiagnostic).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AgentSessionRecorder attempt handling", () => {
  it("stores the attempt at start and reads the default clock", async () => {
    const recorder = createRecorder({}, { hasClock: false });
    recorder.update({ sessionUpdate: "usage_update", used: 1, size: 2 });
    await recorder.drained();
    expect(recorder.current.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    expect(doubles.saveAttempt).toHaveBeenNthCalledWith(1, attempt());
    expect(recorder.turn()).toBe(1);
  });

  it("binds another attempt and keeps the turn of a known one", async () => {
    const recorder = createRecorder();
    recorder.update(messageChunk("pending"));
    recorder.prompted(null);
    expect(recorder.turn()).toBe(2);
    const other = attempt({
      key: { planId: "p", runId: "r", stepId: "s", attemptId: "a2" },
    });
    recorder.bind(other);
    expect(recorder.current).toBe(other);
    expect(recorder.turn()).toBe(1);
    recorder.bind(attempt());
    expect(recorder.turn()).toBe(2);
    await recorder.drained();
    expect(doubles.saveAttempt).toHaveBeenCalledTimes(3);
  });

  it("revises the attempt, also with a key it has no turn for", async () => {
    const recorder = createRecorder();
    const revised = attempt({ state: "idle" });
    recorder.revise(revised);
    expect(recorder.current).toBe(revised);
    recorder.revise(
      attempt({
        key: { planId: "p", runId: "r", stepId: "s", attemptId: "x" },
      }),
    );
    expect(recorder.turn()).toBe(1);
    await recorder.drained();
    expect(doubles.saveAttempt).toHaveBeenCalledTimes(3);
  });

  it("records announced capabilities", async () => {
    const recorder = createRecorder();
    expect(recorder.capabilities).toBeNull();
    recorder.announced({ loadSession: true });
    await recorder.drained();
    expect(recorder.capabilities).toEqual({ canLoad: true, canResume: false });
    expect(events()).toEqual([
      {
        kind: "status",
        text: "adapter can resume: no, load: yes",
        turn: 1,
      },
    ]);
    recorder.announced({ sessionCapabilities: { resume: {} } });
    await recorder.drained();
    expect(events()[1]?.text).toBe("adapter can resume: yes, load: no");
  });

  it("records notes, the end of the connection and settles", async () => {
    const recorder = createRecorder();
    recorder.note({ kind: "error", text: "oops" });
    recorder.update(thoughtChunk("thinking"));
    recorder.update(messageChunk("answer"));
    await recorder.settled();
    recorder.closed();
    await recorder.drained();
    expect(events().map((event) => event.text)).toEqual([
      "oops",
      "thinking",
      "answer",
      "adapter connection closed",
    ]);
  });
});

describe("AgentSessionRecorder updates", () => {
  it("flags a Codex report so its prompt usage is not counted twice", async () => {
    vi.mocked(readCodexUsageReport).mockReturnValueOnce(true);
    const recorder = createRecorder({ provider: "codex_cli" });
    recorder.update(messageChunk("x"));
    recorder.prompted({ inputTokens: 1, outputTokens: 1, totalTokens: 2 });
    await recorder.drained();
    expect(doubles.saveTurnUsage).not.toHaveBeenCalled();
    expect(readCodexUsageReport).toHaveBeenCalledTimes(1);
  });

  it("does not read Codex reports for other providers", () => {
    createRecorder().update(messageChunk("x"));
    expect(readCodexUsageReport).not.toHaveBeenCalled();
  });

  it("stores a message live at most once a second", async () => {
    const recorder = createRecorder();
    recorder.update(messageChunk("one"));
    recorder.update(messageChunk(" two"));
    vi.setSystemTime(new Date(Date.parse(NOW) + 1_500));
    recorder.update(messageChunk(" three"));
    recorder.update(messageChunk(""));
    vi.setSystemTime(new Date(Date.parse(NOW) + 3_000));
    recorder.update(messageChunk(""));
    recorder.update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "image", data: "", mimeType: "image/png" },
    });
    await recorder.settled();
    expect(events().map((event) => event.text)).toEqual(["one", " two three"]);
  });

  it("stores the rest of a message when its turn ends", async () => {
    const recorder = createRecorder();
    recorder.update(messageChunk("first"));
    recorder.update(messageChunk(" rest"));
    recorder.prompted(null);
    await recorder.drained();
    expect(events().map((event) => event.text)).toEqual([
      "first",
      " rest",
      "turn 1 ended",
    ]);
  });

  it("fails a message beyond the output limit", () => {
    const recorder = createRecorder();
    expect(() => recorder.update(messageChunk("a".repeat(1_048_577)))).toThrow(
      expect.objectContaining({ code: "acp_output_overflow" }),
    );
  });

  it("ends the thought and the message at the boundaries", async () => {
    const recorder = createRecorder();
    recorder.update(thoughtChunk("   "));
    recorder.update(thoughtChunk("plan it"));
    recorder.update({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "image", data: "", mimeType: "image/png" },
    });
    recorder.update(messageChunk("said"));
    recorder.update(thoughtChunk("more"));
    recorder.update({
      sessionUpdate: "plan",
      entries: [{ content: "a", priority: "low", status: "pending" }],
    });
    recorder.update({
      sessionUpdate: "current_mode_update",
      currentModeId: "x",
    });
    recorder.update({
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "u" },
    });
    await recorder.drained();
    expect(events().map((event) => event.kind)).toEqual([
      "thought",
      "agent_message",
      "thought",
      "plan",
      "status",
    ]);
  });

  it("records tool calls", async () => {
    const recorder = createRecorder();
    recorder.update({
      sessionUpdate: "tool_call",
      toolCallId: "t",
      title: "Run",
      rawInput: { command: "ls" },
    });
    await recorder.drained();
    expect(events()).toEqual([
      {
        kind: "tool_started",
        text: "Run\n@kind other\n@call t\n$ ls",
        dedupeKey: "tool:t:started",
        turn: 1,
      },
    ]);
  });
});

describe("AgentSessionRecorder usage updates", () => {
  const usage = (
    fields: Partial<
      Extract<SessionUpdate, { sessionUpdate: "usage_update" }>
    > = {},
  ): SessionUpdate => ({
    sessionUpdate: "usage_update",
    used: 50,
    size: 200,
    ...fields,
  });

  it("stores the context, the first model and the cost", () => {
    const recorder = createRecorder();
    recorder.update(
      usage({
        cost: { amount: 2, currency: "USD" },
        _meta: { "_claude/model": "opus" },
      }),
    );
    expect(recorder.current.context).toMatchObject({
      contextUsed: 50,
      contextLimit: 200,
      percent: 25,
      cost: { amount: 2, currency: "USD" },
    });
    expect(recorder.current.confirmedModel).toEqual({
      value: "opus",
      source: "acp_usage_report",
      reportedAt: NOW,
    });
    recorder.update(usage({ _meta: { "_claude/model": "sonnet" } }));
    expect(recorder.current.confirmedModel.value).toBe("opus");
    expect(recorder.current.context.cost).toEqual({
      amount: 2,
      currency: "USD",
    });
  });

  it("keeps the model unknown without a report and the cost empty", () => {
    const recorder = createRecorder();
    recorder.update(usage());
    expect(recorder.current.confirmedModel.value).toBeNull();
    expect(recorder.current.context.cost).toBeNull();
  });

  it("stores no cost for an OpenRouter attempt", () => {
    const recorder = createRecorder({
      provider: "opencode",
      requestedModel: "openrouter/x",
    });
    recorder.update(usage({ cost: { amount: 2, currency: "USD" } }));
    expect(recorder.current.context.cost).toBeNull();
  });
});

describe("AgentSessionRecorder prompts", () => {
  it("ends the turn of an OpenRouter attempt without usage", async () => {
    const recorder = createRecorder({
      provider: "opencode",
      requestedModel: "openrouter/x",
    });
    recorder.prompted(
      { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      true,
    );
    await recorder.drained();
    expect(events()).toEqual([
      { kind: "status", text: "turn 1 continued", turn: 1 },
    ]);
    expect(doubles.saveTurnUsage).not.toHaveBeenCalled();
    expect(recorder.turn()).toBe(2);
  });

  it("skips the usage of OpenCode attempts without counts", async () => {
    createRecorder({ provider: "opencode" }).prompted(null);
    createRecorder({ provider: "opencode", requestedModel: "plain" }).prompted(
      null,
    );
    await Promise.resolve();
    expect(doubles.saveTurnUsage).not.toHaveBeenCalled();
  });

  it("stores the tokens of a Claude prompt with its observation", async () => {
    const recorder = createRecorder({
      requestedModel: "claude-x",
    });
    recorder.prompted(
      { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      false,
      "native",
    );
    await recorder.drained();
    expect(doubles.saveTurnUsage.mock.calls[0]?.[0]).toMatchObject({
      attemptId: "a1",
      turn: 1,
      inputTokens: 10,
      claudeObservation: { sessionId: "native" },
    });
    expect(events()[0]?.text).toBe("turn 1 ended");
  });

  it("ignores an empty Claude tally unless it was observed", async () => {
    const recorder = createRecorder();
    recorder.prompted({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    await recorder.drained();
    expect(doubles.saveTurnUsage).toHaveBeenCalledWith(
      expect.objectContaining({ isPartial: true, inputTokens: null }),
    );
  });

  it("lets Claude observations replace the prompt usage once", async () => {
    const recorder = createRecorder();
    recorder.claudeUsage({
      sessionId: "s",
      id: "m1",
      kind: "total",
      models: [],
    });
    recorder.prompted({ inputTokens: 1, outputTokens: 1, totalTokens: 2 });
    await recorder.drained();
    expect(doubles.saveTurnUsage).toHaveBeenCalledTimes(1);
    expect(doubles.saveTurnUsage.mock.calls[0]?.[0]).toMatchObject({
      claudeObservation: { id: "m1" },
    });
    recorder.prompted({ inputTokens: 1, outputTokens: 1, totalTokens: 2 });
    await recorder.drained();
    expect(doubles.saveTurnUsage).toHaveBeenCalledTimes(2);
  });
});

describe("AgentSessionRecorder provider prompts", () => {
  it("counts the Codex prompt unless native usage covered it", async () => {
    vi.mocked(readCodexUsageReport).mockReturnValueOnce(true);
    const recorder = createRecorder({
      provider: "codex_cli",
      connectionId: "c",
      agentId: "g",
    });
    recorder.update(messageChunk("x"));
    // Without counts the native report cannot stand in for the prompt.
    recorder.prompted(null);
    recorder.prompted({ inputTokens: 3, outputTokens: 2, totalTokens: 5 });
    await recorder.drained();
    expect(doubles.saveTurnUsage).toHaveBeenCalledTimes(2);
    expect(doubles.saveTurnUsage.mock.lastCall?.[0]).toMatchObject({
      provider: "codex_cli",
      inputTokens: 3,
      codex: { connectionId: "c", agentId: "g", report: null },
    });
  });

  it("differences a session total against the last report", async () => {
    const recorder = createRecorder({ provider: "opencode" });
    recorder.prompted({ inputTokens: 10, outputTokens: 5, totalTokens: 15 });
    recorder.prompted(null);
    recorder.prompted({ inputTokens: 12, outputTokens: 6, totalTokens: 18 });
    await recorder.drained();
    expect(doubles.saveTurnUsage).toHaveBeenCalledTimes(2);
  });

  it("uses the custom usage writer", async () => {
    const saveUsage = vi.fn().mockResolvedValue(undefined);
    const recorder = createRecorder({}, { saveUsage });
    recorder.prompted({ inputTokens: 1, outputTokens: 1, totalTokens: 2 });
    await recorder.drained();
    expect(saveUsage).toHaveBeenCalledTimes(1);
    expect(doubles.saveTurnUsage).not.toHaveBeenCalled();
  });
});

describe("AgentSessionRecorder Claude observations", () => {
  const observation = {
    sessionId: "s",
    id: "m",
    kind: "message" as const,
    models: [],
  };

  it("ignores them for other providers", async () => {
    createRecorder({ provider: "codex_cli" }).claudeUsage(observation);
    await Promise.resolve();
    expect(doubles.saveTurnUsage).not.toHaveBeenCalled();
  });

  it("stores a partial reading under the requested model", async () => {
    const recorder = createRecorder({ requestedModel: "claude-x" });
    recorder.claudeUsage(observation);
    await recorder.drained();
    expect(doubles.saveTurnUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "claude-x",
        isPartial: true,
        claudeObservation: observation,
      }),
    );
    expect(events()).toEqual([
      { kind: "usage", turn: 1, text: "Claude usage updated" },
    ]);
  });

  it("prefers the confirmed model and the custom writer", async () => {
    const saveUsage = vi.fn().mockResolvedValue(undefined);
    const recorder = createRecorder(
      {
        requestedModel: "claude-x",
        confirmedModel: {
          value: "real",
          source: "acp_usage_report",
          reportedAt: NOW,
        },
      },
      { saveUsage },
    );
    recorder.claudeUsage({ ...observation, kind: "total" });
    await recorder.drained();
    expect(saveUsage).toHaveBeenCalledWith(
      expect.objectContaining({ model: "real", isPartial: false }),
    );
  });

  it("leaves the model empty when none is known", async () => {
    const recorder = createRecorder();
    recorder.claudeUsage(observation);
    await recorder.drained();
    expect(doubles.saveTurnUsage.mock.calls[0]?.[0]).toMatchObject({
      model: null,
    });
  });
});
