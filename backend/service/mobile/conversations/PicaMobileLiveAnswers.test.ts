import { describe, expect, it } from "vitest";

import {
  mobileLivePart,
  mobileSnapshot,
  PicaMobileLiveAnswerSequence,
} from "./PicaMobileLiveAnswers";

import type { LiveAnswerSnapshot } from "@/definition/ConversationLiveAnswer";
import type { PicaMobileConversationEventPayload } from "@/definition/PicaMobileConversations";

function stub<T>(value: unknown): T {
  return value as T;
}

function payload(
  type: string,
  fields: Record<string, unknown> = {},
): PicaMobileConversationEventPayload {
  return stub<PicaMobileConversationEventPayload>({ type, data: fields });
}

function part(
  type: string,
  seq: number,
  fields: Record<string, unknown> = {},
): PicaMobileConversationEventPayload {
  return payload(type, { answerId: "a", seq, ...fields });
}

const tool = {
  callId: "call",
  name: "search",
  status: "completed",
  summary: "private",
  input: "private",
  output: "private",
  error: "private",
  startedAt: "start",
};
const shownTool = {
  callId: "call",
  name: "search",
  status: "completed",
  startedAt: "start",
};

describe("mobileSnapshot", () => {
  it("removes thoughts and the content of tool calls", () => {
    const snapshot = stub<LiveAnswerSnapshot>({
      answerId: "a",
      text: "hi",
      thought: { text: "private" },
      tools: [tool],
    });

    expect(mobileSnapshot(snapshot)).toEqual({
      answerId: "a",
      text: "hi",
      thought: null,
      tools: [shownTool],
    });
  });
});

describe("mobileLivePart", () => {
  it("never passes a thought on", () => {
    expect(mobileLivePart(part("answer_thought", 1))).toBeNull();
  });

  it("reduces the tool calls of parts and snapshots", () => {
    expect(mobileLivePart(part("answer_tool", 1, { tool }))).toEqual(
      part("answer_tool", 1, { tool: shownTool }),
    );
    expect(
      mobileLivePart(
        part("answer_snapshot", 1, { thought: {}, tools: [tool] }),
      ),
    ).toEqual(
      part("answer_snapshot", 1, { thought: null, tools: [shownTool] }),
    );
  });

  it.each([
    "message",
    "message_updated",
    "typing",
    "read",
    "conversation",
    "answer_text",
    "answer_steer",
    "answer_end",
    "answer_sync_complete",
  ])("passes %s on unchanged", (type) => {
    const given = payload(type, { id: "x" });

    expect(mobileLivePart(given)).toBe(given);
  });
});

describe("PicaMobileLiveAnswerSequence", () => {
  it("always sends what is no part of an answer", () => {
    const sequence = new PicaMobileLiveAnswerSequence();

    for (const type of [
      "message",
      "message_updated",
      "typing",
      "read",
      "conversation",
      "answer_sync_complete",
    ]) {
      expect(sequence.admit(payload(type))).toBe(true);
      expect(sequence.admit(payload(type))).toBe(true);
    }
  });

  it("drops parts a running snapshot already held", () => {
    const sequence = new PicaMobileLiveAnswerSequence();

    expect(sequence.admit(part("answer_snapshot", 3, { end: null }))).toBe(
      true,
    );
    for (const type of [
      "answer_text",
      "answer_thought",
      "answer_tool",
      "answer_steer",
      "answer_end",
    ])
      expect(sequence.admit(part(type, 3))).toBe(false);
    expect(sequence.admit(part("answer_text", 4))).toBe(true);
    expect(sequence.admit(part("answer_snapshot", 2, { end: null }))).toBe(
      true,
    );
  });

  it("forgets an answer once it ended", () => {
    for (const end of [
      part("answer_end", 2),
      part("answer_snapshot", 2, { end: { state: "answered" } }),
    ]) {
      const sequence = new PicaMobileLiveAnswerSequence();
      sequence.admit(part("answer_text", 1));

      expect(sequence.admit(end)).toBe(true);
      expect(sequence.admit(part("answer_text", 1))).toBe(true);
    }
  });
});
