import { expect, it, vi } from "vitest";

import { tapLiveAnswer } from "./AgentCallAnswerTap";

import type { AnswerTap } from "./AgentCallAnswerTap";
import type { Mock } from "vitest";

import type { LiveAnswerSink } from "@/backend/service/conversation/ConversationLiveAnswer";

/** Casts a partial test double to the type the code under test expects. */
function stub<T>(value: unknown): T {
  return value as T;
}

function tap(): {
  text: Mock<AnswerTap["text"]>;
  stored: Mock<AnswerTap["stored"]>;
  ended: Mock<AnswerTap["ended"]>;
} {
  return { text: vi.fn(), stored: vi.fn(), ended: vi.fn() };
}

function inner(withConfirm: boolean): LiveAnswerSink {
  return {
    start: vi.fn(),
    complete: vi.fn(() => undefined),
    journaled: vi.fn(),
    thought: vi.fn(),
    cancelTools: vi.fn(),
    useModel: vi.fn(),
    finish: vi.fn(),
    ...(withConfirm ? { confirmModel: vi.fn() } : {}),
  };
}

it("forwards every report to the inner sink", () => {
  const sink = inner(true);
  const tapped = tapLiveAnswer(sink, tap());

  tapped.start(1);
  tapped.complete(1);
  tapped.journaled(stub<never>({ kind: "tool" }));
  tapped.thought(1, "t");
  tapped.cancelTools();
  tapped.useModel(stub<never>({}));
  tapped.confirmModel?.({ a: "b" });
  tapped.finish(stub<never>({}));

  expect(sink.start).toHaveBeenCalledWith(1);
  expect(sink.complete).toHaveBeenCalledWith(1);
  expect(sink.thought).toHaveBeenCalledWith(1, "t");
  expect(sink.cancelTools).toHaveBeenCalled();
  expect(sink.useModel).toHaveBeenCalled();
  expect(sink.confirmModel).toHaveBeenCalledWith({ a: "b" });
  expect(sink.finish).toHaveBeenCalled();
});

it("works without an inner sink", () => {
  const listener = tap();
  const tapped = tapLiveAnswer(undefined, listener);

  tapped.start(1);
  tapped.complete(1);
  tapped.thought(1, "t");
  tapped.cancelTools();
  tapped.useModel(stub<never>({}));
  tapped.journaled(stub<never>({ kind: "tool" }));
  tapped.finish(stub<never>({}));

  expect(tapped.confirmModel).toBeUndefined();
  expect(listener.ended).toHaveBeenCalledTimes(1);
});

it("has no confirmModel when the inner sink has none", () => {
  expect(tapLiveAnswer(inner(false), tap()).confirmModel).toBeUndefined();
});

it("tells the call about text, stored answers and the end", () => {
  const listener = tap();
  const tapped = tapLiveAnswer(inner(false), listener);

  tapped.journaled(
    stub<never>({
      kind: "text",
      turn: 2,
      delta: "x",
      isReset: true,
    }),
  );
  tapped.journaled(stub<never>({ kind: "answer", turn: 2, messageId: "m" }));
  tapped.journaled(stub<never>({ kind: "end" }));

  expect(listener.text).toHaveBeenCalledWith(2, "x", true);
  expect(listener.stored).toHaveBeenCalledWith(2, "m");
  expect(listener.ended).toHaveBeenCalledTimes(1);
});
