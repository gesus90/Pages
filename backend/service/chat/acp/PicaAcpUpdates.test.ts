import { expect, it, vi } from "vitest";

import { PicaAcpUpdates } from "./PicaAcpUpdates";

import type { PicaAcpUpdateOptions, PicaAcpUpdateSink } from "./PicaAcpUpdates";
import type { SessionUpdate, Usage } from "@agentclientprotocol/sdk";
import type { Mock } from "vitest";

type MockedSink = {
  [Key in keyof Required<PicaAcpUpdateSink>]: Key extends "picaCodex"
    ? NonNullable<PicaAcpUpdateSink[Key]>
    : Mock<
        Extract<
          NonNullable<PicaAcpUpdateSink[Key]>,
          (...args: never[]) => unknown
        >
      >;
};

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function updateOf(fields: Record<string, unknown>): SessionUpdate {
  return doubleOf<SessionUpdate>(fields);
}

function textChunk(
  text: string,
  extra: Record<string, unknown> = {},
): SessionUpdate {
  return updateOf({
    content: { text, type: "text" },
    sessionUpdate: "agent_message_chunk",
    ...extra,
  });
}

function fullSink(): MockedSink {
  return {
    activity: vi.fn(),
    closed: vi.fn(),
    compaction: vi.fn(),
    content: vi.fn(),
    context: vi.fn(),
    nativeTool: vi.fn(),
    picaCodex: doubleOf<NonNullable<PicaAcpUpdateSink["picaCodex"]>>({}),
    picaHelper: vi.fn(() => "helper"),
    promptEnded: vi.fn(),
    steering: vi.fn(),
    text: vi.fn(),
    thought: vi.fn(),
    threadStatus: vi.fn(),
  };
}

function bareSink(): Pick<
  MockedSink,
  "closed" | "compaction" | "context" | "promptEnded" | "text" | "threadStatus"
> {
  return {
    closed: vi.fn(),
    compaction: vi.fn(),
    context: vi.fn(),
    promptEnded: vi.fn(),
    text: vi.fn(),
    threadStatus: vi.fn(),
  };
}

const options: PicaAcpUpdateOptions = { isCostEstimated: true };

it("exposes the codex listener and helper unless the bridge serves", () => {
  const sink = fullSink();
  const direct = new PicaAcpUpdates(sink, options);
  expect(direct.picaCodex).toBe(sink.picaCodex);
  expect(direct.picaHelper?.()).toBe("helper");
  const bridged = new PicaAcpUpdates(sink, { ...options, hasBridgeMcp: true });
  expect(bridged.picaCodex).toBeUndefined();
  expect(
    new PicaAcpUpdates(sink, { ...options, hasBridgeMcp: false }).picaCodex,
  ).toBe(sink.picaCodex);
});

it("reports the negotiated steering contract", () => {
  const sink = fullSink();
  new PicaAcpUpdates(sink, options).initialized(true, null);
  expect(sink.steering).toHaveBeenCalledWith(true, null);
  expect(() =>
    new PicaAcpUpdates(bareSink(), options).initialized(false, undefined),
  ).not.toThrow();
});

it("reports the context and cost of a usage update", () => {
  const sink = fullSink();
  const updates = new PicaAcpUpdates(sink, {
    ...options,
    isCostSessionTotal: true,
  });
  const usage = (fields: Record<string, unknown>): SessionUpdate =>
    updateOf({ sessionUpdate: "usage_update", ...fields });
  updates.update(
    usage({ cost: { amount: 1.5, currency: "USD" }, size: 100, used: 10 }),
  );
  updates.update(usage({ cost: null, size: 100, used: 0 }));
  updates.update(usage({ cost: { amount: Number.NaN, currency: "USD" } }));
  updates.update(
    usage({ cost: { amount: 1, currency: "" }, size: -1, used: 1 }),
  );
  updates.update(usage({ size: 0, used: 1 }));
  updates.update(usage({ size: 1.5, used: 1 }));
  updates.update(usage({ size: 5, used: 1 }));
  expect(sink.context.mock.calls).toEqual([
    [
      { size: 100, used: 10 },
      { amount: 1.5, currency: "USD", isEstimated: true, scope: "session" },
    ],
    [null, null],
    [null, null],
    [null, null],
    [null, null],
    [null, null],
    [{ size: 5, used: 1 }, null],
  ]);
  const plain = fullSink();
  new PicaAcpUpdates(plain, options).update(
    usage({ cost: { amount: 1, currency: "EUR" }, size: 2, used: 1 }),
  );
  expect(plain.context).toHaveBeenCalledWith(
    { size: 2, used: 1 },
    { amount: 1, currency: "EUR", isEstimated: true },
  );
});

it("reports the Codex thread status", () => {
  const sink = fullSink();
  const updates = new PicaAcpUpdates(sink, options);
  const info = (meta: unknown): void =>
    updates.update(
      updateOf({ _meta: meta, sessionUpdate: "session_info_update" }),
    );
  info({ codex: { threadStatus: { type: "active" } } });
  info({ codex: { threadStatus: { type: "idle" } } });
  info({ codex: { threadStatus: { type: 5 } } });
  info({ codex: { threadStatus: null } });
  info({ codex: null });
  info({});
  expect(sink.threadStatus.mock.calls).toEqual([[true], [false]]);
});

it("reports the compaction of Claude Code", () => {
  const sink = fullSink();
  const updates = new PicaAcpUpdates(sink, options);
  const call = (fields: Record<string, unknown>): void =>
    updates.update(
      updateOf({
        _meta: { claudeCode: { toolName: "compact" } },
        sessionUpdate: "tool_call",
        toolCallId: "c1",
        ...fields,
      }),
    );
  call({ status: "completed", rawOutput: { postTokens: 2, preTokens: 9 } });
  call({ status: "failed", rawOutput: [1] });
  call({ status: "pending", rawOutput: "x" });
  call({ status: "in_progress", rawOutput: { preTokens: -1 } });
  call({});
  call({ sessionUpdate: "tool_call_update" });
  expect(sink.compaction.mock.calls).toEqual([
    [{ status: "completed", tokensAfter: 2, tokensBefore: 9 }],
    [{ status: "failed", tokensAfter: null, tokensBefore: null }],
    [{ status: "running", tokensAfter: null, tokensBefore: null }],
    [{ status: "running", tokensAfter: null, tokensBefore: null }],
    [{ status: "running", tokensAfter: null, tokensBefore: null }],
  ]);
  updates.update(
    updateOf({
      _meta: { claudeCode: { toolName: "other" } },
      sessionUpdate: "tool_call",
      toolCallId: "c2",
      status: "completed",
    }),
  );
  expect(sink.compaction).toHaveBeenCalledTimes(5);
});

it("reports native tool calls only to a sink that takes them", () => {
  const sink = fullSink();
  new PicaAcpUpdates(sink, options).update(
    updateOf({
      sessionUpdate: "tool_call",
      title: "Run",
      toolCallId: "t1",
    }),
  );
  expect(sink.nativeTool).toHaveBeenCalledWith(
    expect.objectContaining({ callId: "t1", turn: 1 }),
  );
  sink.nativeTool.mockClear();
  new PicaAcpUpdates(sink, options).update(textChunk("x"));
  expect(sink.nativeTool).not.toHaveBeenCalled();
  const skipped = fullSink();
  new PicaAcpUpdates(skipped, options).update(
    updateOf({
      _meta: { claudeCode: { toolName: "mcp__pages__x" } },
      sessionUpdate: "tool_call",
      title: "Pages",
      toolCallId: "t2",
    }),
  );
  expect(skipped.nativeTool).not.toHaveBeenCalled();
  const bare = bareSink();
  new PicaAcpUpdates(bare, options).update(
    updateOf({ sessionUpdate: "tool_call", title: "x", toolCallId: "t3" }),
  );
  expect(bare.text).not.toHaveBeenCalled();
});

it("passes on content blocks and thoughts", () => {
  const sink = fullSink();
  const updates = new PicaAcpUpdates(sink, options);
  const image = { data: "d", mimeType: "image/png", type: "image" };
  updates.update(
    updateOf({ content: image, sessionUpdate: "agent_message_chunk" }),
  );
  updates.update(
    updateOf({
      content: { text: "hm", type: "text" },
      sessionUpdate: "agent_thought_chunk",
    }),
  );
  updates.update(
    updateOf({ content: image, sessionUpdate: "agent_thought_chunk" }),
  );
  expect(sink.content).toHaveBeenCalledWith(1, image);
  expect(sink.thought).toHaveBeenCalledTimes(1);
  expect(sink.thought).toHaveBeenCalledWith(1, "hm");
  const bare = bareSink();
  const bareUpdates = new PicaAcpUpdates(bare, options);
  bareUpdates.update(
    updateOf({ content: image, sessionUpdate: "agent_message_chunk" }),
  );
  bareUpdates.update(
    updateOf({
      content: { text: "hm", type: "text" },
      sessionUpdate: "agent_thought_chunk",
    }),
  );
  expect(bare.text).not.toHaveBeenCalled();
});

it("shows the growing message as deltas and resets for a new one", () => {
  const sink = fullSink();
  const updates = new PicaAcpUpdates(sink, options);
  updates.update(textChunk("Hel"));
  updates.update(textChunk("lo"));
  updates.update(updateOf({ sessionUpdate: "plan", entries: [] }));
  updates.update(textChunk("New"));
  updates.update(updateOf({ sessionUpdate: "plan", entries: [] }));
  expect(sink.text.mock.calls).toEqual([
    [1, false, "Hel"],
    [1, false, "lo"],
    [1, true, "New"],
  ]);
  expect(updates.answer()).toBe("New");
});

it("begins the next turn after a prompt ended", () => {
  const sink = fullSink();
  const updates = new PicaAcpUpdates(sink, options);
  updates.update(textChunk("one"));
  const usage = (fields: Partial<Usage> | null): void =>
    updates.prompted(doubleOf<Usage | null>(fields));
  usage({ inputTokens: 1, outputTokens: 2, totalTokens: 3 });
  expect(updates.answer()).toBe("");
  updates.update(textChunk("two"));
  usage(null);
  usage({ inputTokens: -1, outputTokens: 2, totalTokens: 3 });
  usage({ inputTokens: 1, outputTokens: 1.5, totalTokens: 3 });
  usage({ inputTokens: 1, outputTokens: 2, totalTokens: 0.5 });
  usage({ inputTokens: 1, outputTokens: 2, totalTokens: 0 });
  expect(
    sink.promptEnded.mock.calls.map(([turn, tokens]) => [turn, tokens]),
  ).toEqual([
    [1, { input: 1, output: 2, total: 3 }],
    [2, null],
    [3, null],
    [4, null],
    [5, null],
    [6, null],
  ]);
  expect(sink.text.mock.calls.map((call) => call[0])).toEqual([1, 2]);
});

it("begins the next turn when the adapter ends one and forwards the close", () => {
  const sink = fullSink();
  const updates = new PicaAcpUpdates(sink, options);
  updates.update(textChunk("a"));
  updates.endAdapterTurn();
  updates.update(textChunk("b"));
  updates.closed();
  expect(sink.text.mock.calls).toEqual([
    [1, false, "a"],
    [2, false, "b"],
  ]);
  expect(sink.closed).toHaveBeenCalledTimes(1);
});
