import { expect, it } from "vitest";

import { PicaAcpToolCalls, TOOL_CALL_TEXT_LIMIT } from "./PicaAcpToolCalls";

import type { SessionUpdate } from "@agentclientprotocol/sdk";

function updateOf(fields: Record<string, unknown>): SessionUpdate {
  return {
    sessionUpdate: "tool_call",
    toolCallId: "call-1",
    ...fields,
  } as unknown as SessionUpdate;
}

it("exposes the text limit", () => {
  expect(TOOL_CALL_TEXT_LIMIT).toBe(4_000);
});

it("ignores updates that are no tool calls", () => {
  const calls = new PicaAcpToolCalls();
  expect(
    calls.read(updateOf({ sessionUpdate: "agent_message_chunk" }), 1),
  ).toBeNull();
});

it("skips the compaction and the Pages tools", () => {
  const calls = new PicaAcpToolCalls();
  for (const toolName of ["compact", "mcp__pages__read"])
    expect(
      calls.read(updateOf({ _meta: { claudeCode: { toolName } } }), 1),
    ).toBeNull();
  expect(calls.running()).toEqual([]);
});

it("reads a call with a command and merges its later updates", () => {
  const calls = new PicaAcpToolCalls();
  expect(
    calls.read(
      updateOf({
        _meta: { claudeCode: { toolName: "Bash" } },
        rawInput: { command: "ls" },
        status: "in_progress",
        title: "  Run ls  ",
      }),
      2,
    ),
  ).toEqual({
    callId: "call-1",
    error: null,
    input: "ls",
    isNative: true,
    status: "running",
    tool: "Run ls",
    turn: 2,
  });
  expect(calls.running()).toHaveLength(1);
  expect(
    calls.read(
      updateOf({
        content: [
          { content: { text: "out", type: "text" }, type: "content" },
          { content: { type: "image" }, type: "content" },
          { newText: "", oldText: "", path: "/a", type: "diff" },
          { terminalId: "t1", type: "terminal" },
        ],
        sessionUpdate: "tool_call_update",
        status: "completed",
      }),
      3,
    ),
  ).toEqual({
    callId: "call-1",
    error: null,
    input: "ls",
    isNative: true,
    output: "out\ndiff /a\nterminal t1",
    status: "completed",
    tool: "Run ls",
    turn: 2,
  });
  expect(calls.running()).toEqual([]);
});

it("describes inputs and outputs of every shape", () => {
  const calls = new PicaAcpToolCalls();
  const read = (
    id: string,
    fields: Record<string, unknown>,
  ): ReturnType<PicaAcpToolCalls["read"]> =>
    calls.read(updateOf({ toolCallId: id, ...fields }), 1);
  expect(read("a", { rawInput: "text", rawOutput: { b: 1 } })).toMatchObject({
    input: "text",
    output: '{\n  "b": 1\n}',
  });
  expect(read("b", { rawInput: [1], rawOutput: null })).toMatchObject({
    input: "[\n  1\n]",
  });
  expect(read("c", { rawInput: { command: 3 } })).toMatchObject({
    input: '{\n  "command": 3\n}',
  });
  expect(read("d", { rawInput: 5, content: [] })).toMatchObject({
    input: "5",
  });
  expect(read("e", { rawInput: null })).not.toHaveProperty("input");
});

it("bounds long text and masks nothing extra", () => {
  const calls = new PicaAcpToolCalls();
  const event = calls.read(
    updateOf({ rawInput: "x".repeat(TOOL_CALL_TEXT_LIMIT + 1) }),
    1,
  );
  expect(event?.input).toBe(`${"x".repeat(TOOL_CALL_TEXT_LIMIT)}\n[…]`);
});

it("derives title and status from what the update carries", () => {
  const calls = new PicaAcpToolCalls();
  const read = (
    id: string,
    fields: Record<string, unknown>,
  ): ReturnType<PicaAcpToolCalls["read"]> =>
    calls.read(updateOf({ toolCallId: id, ...fields }), 1);
  expect(
    read("a", { _meta: { claudeCode: { toolName: "Read" } } }),
  ).toMatchObject({
    status: "running",
    tool: "Read",
  });
  expect(read("b", {})).toMatchObject({ tool: "tool" });
  expect(read("c", { _meta: "text" })).toMatchObject({ tool: "tool" });
  expect(read("d", { _meta: { claudeCode: "x" } })).toMatchObject({
    tool: "tool",
  });
  expect(read("e", { _meta: { claudeCode: { toolName: 5 } } })).toMatchObject({
    tool: "tool",
  });
  expect(read("f", { status: "failed" })).toMatchObject({ status: "failed" });
  expect(read("g", { status: "pending" })).toMatchObject({ status: "running" });
  const unknownStatus = { sessionUpdate: "tool_call_update", status: "other" };
  expect(read("h", unknownStatus)).toMatchObject({ status: "running" });
  expect(read("h", { ...unknownStatus, status: "completed" })).toMatchObject({
    status: "completed",
  });
  expect(read("h", unknownStatus)).toMatchObject({ status: "completed" });
  expect(read("i", { status: "other" })).toMatchObject({ status: "running" });
});
