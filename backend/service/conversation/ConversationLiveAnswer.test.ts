import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { ConversationLiveAnswer } from "./ConversationLiveAnswer";

import type { LiveAnswerTarget } from "./ConversationLiveAnswer";
import type { AgentAnswerModel } from "@/definition/AgentChatControl";
import type { ChatJobEvent } from "@/definition/ChatJob";
import type { LiveAnswerEventPayload } from "@/definition/ConversationLiveAnswer";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const START = Date.parse("2026-03-04T12:00:00.000Z");

interface Published {
  readonly payload: LiveAnswerEventPayload;
  readonly recipientIds: readonly string[];
}

let clock = START;

beforeEach(() => {
  vi.useFakeTimers();
  clock = START;
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

interface Harness {
  readonly answer: ConversationLiveAnswer;
  readonly published: Published[];
  readonly types: () => string[];
}

function setup(overrides: Partial<LiveAnswerTarget> = {}): Harness {
  const published: Published[] = [];
  let counter = 0;
  const target: LiveAnswerTarget = {
    agentId: "bot",
    chatKind: "conversation",
    chatId: "c1",
    recipientIds: ["u1", "u2"],
    thoughtRecipientIds: ["u1"],
    isTurnStored: false,
    job: { roundId: "r1", jobId: "j1" },
    ...overrides,
  };
  const answer = new ConversationLiveAnswer(target, {
    publish: (payload, recipientIds) => {
      published.push({ payload, recipientIds });
    },
    now: () => new Date(clock),
    createId: () => {
      counter += 1;
      return `answer-${String(counter)}`;
    },
  });
  const types = (): string[] => published.map((entry) => entry.payload.type);
  return { answer, published, types };
}

function modelOf(overrides: Partial<AgentAnswerModel> = {}): AgentAnswerModel {
  return {
    name: "Model",
    provider: "openrouter",
    modelId: "vendor/model",
    reasoningEffort: "high",
    isFree: false,
    ...overrides,
  };
}

function toolEvent(
  overrides: Partial<Extract<ChatJobEvent, { kind: "tool" }>> = {},
): ChatJobEvent {
  return {
    kind: "tool",
    callId: "t1",
    tool: "search",
    status: "running",
    error: null,
    ...overrides,
  };
}

function textEvent(delta: string, turn = 1, isReset = false): ChatJobEvent {
  return { kind: "text", turn, isReset, delta };
}

it("names the agent and chat of the answer", () => {
  const { answer } = setup();

  expect(answer.head).toEqual({
    agentId: "bot",
    chatKind: "conversation",
    chatId: "c1",
  });
});

it("publishes the start once and keeps readable snapshots", () => {
  const { answer, published } = setup();

  answer.start();
  answer.start();

  expect(published).toHaveLength(1);
  expect(published[0]?.payload.type).toBe("answer_snapshot");
  expect(answer.snapshotsFor("stranger")).toEqual([]);
  expect(answer.snapshotsFor("u2")[0]).toMatchObject({
    answerId: "answer-1",
    chatId: "c1",
    job: { roundId: "r1", jobId: "j1" },
    text: "",
    thought: null,
    end: null,
  });
});

it("appends text, replaces it on a reset and ignores an empty delta", () => {
  const { answer, published } = setup();

  answer.journaled(textEvent("Hel"));
  answer.journaled(textEvent(""));
  answer.journaled(textEvent("lo"));
  answer.journaled(textEvent("New", 1, true));
  answer.journaled(textEvent("", 1, true));

  const texts = published
    .map((entry) => entry.payload)
    .filter((payload) => payload.type === "answer_text")
    .map((payload) => payload.data);
  expect(texts.map((part) => [part.delta, part.isReset])).toEqual([
    ["Hel", false],
    ["lo", false],
    ["New", true],
    ["", true],
  ]);
  expect(texts.map((part) => part.seq)).toEqual([2, 3, 4, 5]);
  expect(answer.snapshotsFor("u1")[0]?.text).toBe("");
});

it("replaces the text of a group answer at a new turn", () => {
  const { answer } = setup();

  answer.journaled(textEvent("first", 1));
  answer.journaled(textEvent("second", 2));

  expect(answer.snapshotsFor("u1")).toHaveLength(1);
  expect(answer.snapshotsFor("u1")[0]?.text).toBe("second");
});

it("collects thoughts after complete words for the readers of thoughts", async () => {
  const { answer, published } = setup({ thoughtRecipientIds: ["u1", "gone"] });

  answer.thought(1, "");
  answer.thought(1, "think sk-abcdefghijklmnop ");
  answer.thought(1, "more wo");
  await vi.advanceTimersByTimeAsync(300);

  const part = published.at(-1);
  expect(part?.recipientIds).toEqual(["u1"]);
  expect(part?.payload).toMatchObject({
    type: "answer_thought",
    data: { delta: "think [redacted] more " },
  });
  expect(answer.snapshotsFor("u1")[0]?.thought?.text).toBe(
    "think [redacted] more ",
  );
  expect(answer.snapshotsFor("u2")[0]?.thought).toBeNull();
});

it("holds an unfinished word until the answer goes on or ends", async () => {
  const { answer, published, types } = setup();

  answer.thought(1, "word");
  await vi.advanceTimersByTimeAsync(300);
  expect(types()).toEqual(["answer_snapshot"]);

  answer.journaled(textEvent("x"));
  expect(published.at(-2)?.payload).toMatchObject({
    type: "answer_thought",
    data: { delta: "word" },
  });
  answer.journaled(textEvent("y"));
  expect(types().filter((type) => type === "answer_thought")).toHaveLength(1);
});

it("keeps thoughts from nobody when no reader is a recipient", async () => {
  const { answer, types } = setup({ thoughtRecipientIds: ["gone"] });

  answer.thought(1, "all words ");
  await vi.advanceTimersByTimeAsync(300);

  expect(types()).toEqual(["answer_snapshot"]);
});

it("takes no thought or text after the end", () => {
  const { answer, types } = setup();
  answer.start();
  answer.finish({ messageId: null, state: "answered" });
  const count = types().length;

  answer.thought(1, "late");
  answer.journaled(textEvent("late"));

  expect(types()).toHaveLength(count);
});

it("follows a tool call from start to end", () => {
  const { answer, published } = setup();

  answer.journaled(
    toolEvent({
      input: "in",
      summary: "what",
      isNative: true,
      startedAt: "s1",
    }),
  );
  clock += 1000;
  answer.journaled(
    toolEvent({ status: "completed", output: "out", endedAt: "e1" }),
  );
  answer.journaled(toolEvent({ status: "failed", error: "late", input: "x" }));

  const tools = published
    .map((entry) => entry.payload)
    .filter((payload) => payload.type === "answer_tool")
    .map((payload) => payload.data.tool);
  expect(tools[0]).toMatchObject({
    status: "running",
    input: "in",
    summary: "what",
    isNative: true,
    startedAt: "s1",
  });
  expect(tools[0]?.endedAt).toBeUndefined();
  expect(tools[1]).toMatchObject({
    status: "completed",
    input: "in",
    output: "out",
    summary: "what",
    isNative: true,
    startedAt: "s1",
    endedAt: "e1",
  });
  expect(tools[2]).toMatchObject({ status: "completed", endedAt: "e1" });
});

it("stamps a tool call with the clock when the event names no time", () => {
  const { answer, published } = setup();

  answer.journaled(toolEvent({ status: "failed", error: "bad", turn: 1 }));

  expect(published.at(-1)?.payload).toMatchObject({
    type: "answer_tool",
    data: {
      tool: {
        status: "failed",
        error: "bad",
        startedAt: new Date(START).toISOString(),
        endedAt: new Date(START).toISOString(),
      },
    },
  });
});

it("ignores tool calls after the answer was measured", () => {
  const { answer, types } = setup();
  answer.start();
  answer.complete();
  const count = types().length;

  answer.journaled(toolEvent());

  expect(types()).toHaveLength(count);
});

it("reports a steer to the readers", () => {
  const { answer, published } = setup();

  answer.journaled({ kind: "steer", messageId: "m0", status: "followUp" });
  answer.start();
  for (const status of ["followUp", "failed", "accepted"] as const)
    answer.journaled({ kind: "steer", messageId: "m1", status });

  const deliveries = published
    .map((entry) => entry.payload)
    .filter((payload) => payload.type === "answer_steer")
    .map((payload) => payload.data.delivery);
  expect(deliveries).toEqual(["waiting", "failed", "injected"]);
});

it("ignores entries that carry no answer", () => {
  const { answer, published } = setup();

  for (const event of [
    { kind: "session", isResumed: true },
    { kind: "phase" },
    { kind: "turn" },
    { kind: "usage" },
    { kind: "compaction" },
    { kind: "capabilities", canSteer: true },
  ] as unknown as ChatJobEvent[])
    answer.journaled(event);

  expect(published).toEqual([]);
});

it("stores every turn of a direct chat as its own answer", () => {
  const { answer, published } = setup({
    chatKind: "agent",
    isTurnStored: true,
    job: undefined,
  });

  answer.journaled(textEvent("one", 1));
  answer.journaled(textEvent("two", 2));
  answer.journaled({ kind: "answer", turn: 1, messageId: "m1" });
  answer.journaled({
    kind: "answer",
    turn: 2,
    messageId: "m2",
    isStopped: true,
  });
  answer.journaled({ kind: "answer", turn: 3, messageId: "m3" });

  const ends = published
    .map((entry) => entry.payload)
    .filter((payload) => payload.type === "answer_end")
    .map((payload) => payload.data);
  expect(ends.map((end) => [end.messageId, end.state])).toEqual([
    ["m1", "answered"],
    ["m2", "stopped"],
  ]);
  expect(ends[0]).not.toHaveProperty("job");
});

it("leaves the end of a group answer to the caller", () => {
  const { answer, types } = setup();
  answer.start();
  const count = types().length;

  answer.journaled({ kind: "answer", turn: 1, messageId: "m1" });
  answer.journaled({ kind: "end", state: "completed", errorCode: null });

  expect(types()).toHaveLength(count);
});

it("ends a direct chat with the end of the job", () => {
  const { answer, published } = setup({ isTurnStored: true, job: undefined });
  answer.start();

  for (const state of [
    "completed",
    "stopped",
    "failed",
    "interrupted",
  ] as const) {
    const turn =
      ["completed", "stopped", "failed", "interrupted"].indexOf(state) + 1;
    answer.start(turn);
    answer.journaled({ kind: "end", state, errorCode: null });
  }

  const ends = published
    .map((entry) => entry.payload)
    .filter((payload) => payload.type === "answer_end")
    .map((payload) => payload.data.state);
  expect(ends).toEqual(["answered", "stopped", "failed", "failed"]);
});

it("measures an answer once and settles open tool calls", () => {
  const { answer, published } = setup();
  answer.start();
  answer.journaled(toolEvent());
  clock += 2500;

  const first = answer.complete();
  clock += 1000;
  const second = answer.complete();

  expect(first).toMatchObject({ answerId: "answer-1", durationMs: 2500 });
  expect(first?.tools).toHaveLength(1);
  expect(second?.durationMs).toBe(2500);
  expect(
    published.filter((entry) => entry.payload.type === "answer_tool"),
  ).toHaveLength(2);
});

it("measures only what the chat stores", () => {
  const group = setup();
  const direct = setup({ isTurnStored: true });

  group.answer.start();
  direct.answer.start(2);

  expect(group.answer.complete(1)).toBeUndefined();
  expect(direct.answer.complete()).toBeUndefined();
  expect(direct.answer.complete(3)).toBeUndefined();
  expect(direct.answer.complete(2)?.answerId).toBe("answer-1");
});

it("never reports a negative duration", () => {
  const { answer } = setup();
  answer.start();
  clock -= 5000;

  expect(answer.complete()?.durationMs).toBe(0);
});

it("cancels running tool calls on request", () => {
  const { answer, published } = setup();
  answer.start();
  answer.journaled(toolEvent());
  answer.journaled(toolEvent({ callId: "t2", status: "completed" }));
  const count = published.length;

  answer.cancelTools();

  expect(published).toHaveLength(count + 1);
  expect(published.at(-1)?.payload).toMatchObject({
    type: "answer_tool",
    data: { tool: { callId: "t1", status: "cancelled" } },
  });
});

it("gives open answers the model and tells each kind of reader", () => {
  const { answer, published } = setup();
  answer.start();
  answer.finish({ messageId: null, state: "answered" });
  const count = published.length;

  answer.useModel(modelOf());

  expect(published).toHaveLength(count);

  const open = setup();
  open.answer.start();
  open.answer.useModel(modelOf());
  const snapshots = open.published.slice(1);
  expect(snapshots.map((entry) => entry.recipientIds)).toEqual([
    ["u2"],
    ["u1"],
  ]);
  expect(open.answer.snapshotsFor("u1")[0]).toMatchObject({
    model: { modelId: "vendor/model" },
  });
});

it("skips a kind of reader nobody belongs to", () => {
  const { answer, published } = setup({ thoughtRecipientIds: ["u1", "u2"] });
  answer.start();

  answer.useModel(modelOf());

  expect(published.slice(1).map((entry) => entry.recipientIds)).toEqual([
    ["u1", "u2"],
  ]);
});

it("confirms the model of an OpenRouter run", () => {
  const { answer, published } = setup();
  answer.start();
  answer.useModel(modelOf());
  answer.confirmModel({ model: "vendor/model", reasoningEffort: "high" });
  answer.confirmModel({ model: "vendor/model", reasoningEffort: "low" });

  const models = published
    .map((entry) => entry.payload)
    .filter((payload) => payload.type === "answer_snapshot")
    .map((payload) => payload.data.model);
  expect(models.at(-1)).toMatchObject({
    modelStatus: "confirmed",
    reasoningStatus: "requested",
  });
  expect(models.at(-3)).toMatchObject({ reasoningStatus: "confirmed" });
});

it("requests reasoning when the run names no effort", () => {
  const { answer, published } = setup();
  answer.start();
  answer.useModel(modelOf({ reasoningEffort: null }));

  answer.confirmModel({ model: "openrouter/vendor/model" });

  expect(published.at(-1)?.payload).toMatchObject({
    data: { model: { modelStatus: "confirmed", reasoningStatus: "requested" } },
  });
});

it("keeps no confirmation for another model or provider", () => {
  const none = setup();
  none.answer.start();
  none.answer.confirmModel({ model: "vendor/model" });
  const other = setup();
  other.answer.start();
  other.answer.useModel(modelOf({ provider: "anthropic" }));
  other.answer.confirmModel({ model: "vendor/model" });
  const unnamed = setup();
  unnamed.answer.start();
  unnamed.answer.useModel(modelOf());
  unnamed.answer.confirmModel({});
  const mismatch = setup();
  mismatch.answer.start();
  mismatch.answer.useModel(modelOf());
  mismatch.answer.confirmModel({ model: "vendor/other" });

  expect(none.published).toHaveLength(1);
  expect(other.published).toHaveLength(3);
  expect(unnamed.published).toHaveLength(3);
  expect(mismatch.published).toHaveLength(3);
});

it("ends a job that wrote no part and tells its end", () => {
  const withJob = setup();
  const withoutJob = setup({ job: undefined });

  withJob.answer.finish({ messageId: null, state: "stopped" });
  withoutJob.answer.finish({ messageId: null, state: "stopped" });

  expect(withJob.types()).toEqual(["answer_end"]);
  expect(withJob.published[0]?.payload).toMatchObject({
    data: { state: "stopped", job: { jobId: "j1" } },
  });
  expect(withoutJob.published).toEqual([]);
});

it("ends an answer once, flushes the thoughts and keeps the model", async () => {
  const recordModel = vi.fn(async () => undefined);
  const { answer, published, types } = setup({ recordModel });
  answer.start();
  answer.useModel(modelOf());
  answer.thought(1, "unfinished");

  answer.finish({ messageId: "m1", state: "answered" });
  answer.finish({ messageId: "m1", state: "failed" });
  await vi.advanceTimersByTimeAsync(0);

  expect(types().filter((type) => type === "answer_end")).toHaveLength(1);
  expect(
    published.some((entry) => entry.payload.type === "answer_thought"),
  ).toBe(true);
  expect(recordModel).toHaveBeenCalledTimes(1);
  expect(recordModel).toHaveBeenCalledWith("m1", modelOf());
  expect(answer.snapshotsFor("u1")[0]?.end).toMatchObject({
    messageId: "m1",
    state: "answered",
  });
});

it("keeps no model without a message, a model or a recorder", async () => {
  const recordModel = vi.fn(async () => undefined);
  const noMessage = setup({ recordModel });
  noMessage.answer.start();
  noMessage.answer.useModel(modelOf());
  noMessage.answer.finish({ messageId: null, state: "answered" });
  const noModel = setup({ recordModel });
  noModel.answer.start();
  noModel.answer.finish({ messageId: "m1", state: "answered" });
  const noRecorder = setup();
  noRecorder.answer.start();
  noRecorder.answer.useModel(modelOf());
  noRecorder.answer.finish({ messageId: "m1", state: "answered" });
  await vi.advanceTimersByTimeAsync(0);

  expect(recordModel).not.toHaveBeenCalled();
});

it("logs a model that could not be stored", async () => {
  const failure = new Error("db");
  const { answer } = setup({
    recordModel: async () => {
      throw failure;
    },
  });
  answer.start();
  answer.useModel(modelOf());

  answer.finish({ messageId: "m1", state: "answered" });
  await vi.advanceTimersByTimeAsync(0);

  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationLiveAnswer",
    failure,
    "warn",
  );
});

it("forgets expired answers and tells when the job can go", () => {
  const { answer } = setup({ isTurnStored: true });
  answer.start(1);
  answer.start(2);
  answer.finish({ messageId: null, state: "answered" });
  const endedAt = clock;

  expect(answer.forgetEndedBefore(endedAt)).toBe(false);
  expect(answer.snapshotsFor("u1")).toHaveLength(2);
  expect(answer.forgetEndedBefore(endedAt + 1)).toBe(true);
  expect(answer.snapshotsFor("u1")).toHaveLength(0);
});

it("keeps a running answer when the stream forgets", () => {
  const { answer } = setup();
  answer.start();

  expect(answer.forgetEndedBefore(START + 10_000)).toBe(false);
  expect(answer.snapshotsFor("u1")).toHaveLength(1);
});
