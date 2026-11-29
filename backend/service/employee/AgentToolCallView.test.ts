import { expect, it } from "vitest";

import {
  foldJobToolCalls,
  foldToolCalls,
  virtualAgentAnswer,
} from "./AgentToolCallView";

import type { VirtualToolUse } from "@/definition/VirtualChat";
import type { ChatJobEntry, ChatJobToolEvent } from "@/definition/ChatJob";

function tool(
  callId: string,
  extra: Partial<ChatJobToolEvent> = {},
): ChatJobEntry {
  return {
    sequence: 1,
    event: {
      kind: "tool",
      callId,
      tool: `tool-${callId}`,
      status: "running",
      error: null,
      ...extra,
    },
  };
}

function answer(messageId: string | null): ChatJobEntry {
  return {
    sequence: 1,
    event: { kind: "answer", messageId } as unknown as ChatJobEntry["event"],
  };
}

it("falls back to the journal calls without a stored answer", () => {
  expect(virtualAgentAnswer(undefined)).toEqual({ toolUses: [] });
  const calls: VirtualToolUse[] = [
    { name: "a", detail: "", callId: "1", status: "running" },
  ];
  expect(virtualAgentAnswer(undefined, calls)).toEqual({ toolUses: calls });
});

it("shows the stored answer with its measured tools", () => {
  const result = virtualAgentAnswer({
    answerId: "x",
    durationMs: 5,
    tools: [
      {
        callId: "1",
        name: "t",
        status: "completed",
        startedAt: "2026-01-01T00:00:00.000Z",
        endedAt: "2026-01-01T00:00:01.000Z",
      },
    ],
  });

  expect(result.answerId).toBe("x");
  expect(result.answerDurationMs).toBe(5);
  expect(result.toolUses?.[0]?.durationMs).toBe(1000);
});

it("folds calls to their last state under the following answer", () => {
  const view = foldToolCalls([
    tool("1"),
    { sequence: 2, event: { kind: "end" } as unknown as ChatJobEntry["event"] },
    tool("2"),
    tool("1", {
      status: "failed",
      error: "boom",
      input: "i",
      output: "o",
      isNative: true,
      summary: "s",
      durationMs: 3,
    }),
    answer("m1"),
    tool("3"),
    answer(null),
    tool("4"),
  ]);

  expect(view.byMessage["m1"]?.map((use) => use.callId)).toEqual(["1", "2"]);
  expect(view.byMessage["m1"]?.[0]).toEqual({
    name: "tool-1",
    detail: "boom",
    callId: "1",
    status: "failed",
    input: "i",
    output: "o",
    isNative: true,
    summary: "s",
    durationMs: 3,
  });
  expect(view.byMessage["m1"]?.[1]?.detail).toBe("");
  expect(view.current.map((use) => use.callId)).toEqual(["3", "4"]);
});

it("keeps the current calls only of a running newest job", () => {
  const journals = [
    { job: { state: "running" as const }, events: [tool("1"), answer("m")] },
    { job: { state: "running" as const }, events: [tool("2")] },
  ];

  const running = foldJobToolCalls(journals);
  expect(Object.keys(running.byMessage)).toEqual(["m"]);
  expect(running.current).toHaveLength(1);

  const done = foldJobToolCalls([
    journals[0] ?? { job: { state: "running" as const }, events: [] },
    { job: { state: "completed" as const }, events: [tool("2")] },
  ]);
  expect(done.current).toEqual([]);
});
