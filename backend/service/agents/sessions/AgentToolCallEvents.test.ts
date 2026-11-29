import { describe, expect, it } from "vitest";

import { AgentToolCallEvents } from "./AgentToolCallEvents";

import type { SessionUpdate } from "@agentclientprotocol/sdk";

type ToolCall = Extract<SessionUpdate, { sessionUpdate: "tool_call" }>;
type ToolCallUpdate = Extract<
  SessionUpdate,
  { sessionUpdate: "tool_call_update" }
>;

function call(fields: Partial<ToolCall> = {}): ToolCall {
  return {
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "Run",
    ...fields,
  };
}

function change(fields: Partial<ToolCallUpdate> = {}): ToolCallUpdate {
  return { sessionUpdate: "tool_call_update", toolCallId: "c1", ...fields };
}

describe("AgentToolCallEvents", () => {
  it("ignores updates that are no tool call", () => {
    const events = new AgentToolCallEvents();
    expect(
      events.event({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "x" },
      }),
    ).toBeNull();
  });
});

describe("AgentToolCallEvents tool calls", () => {
  it("records the start of a call whose input is known", () => {
    const events = new AgentToolCallEvents();
    expect(
      events.event(
        call({
          kind: "execute",
          rawInput: { command: "ls", description: "List" },
          _meta: { claudeCode: { toolName: "mcp__x__y" } },
        }),
      ),
    ).toEqual({
      kind: "tool_started",
      text: "Run\n@kind execute\n@call c1\n@tool mcp__x__y\n@about List\n$ ls",
      dedupeKey: "tool:c1:started",
    });
  });

  it("waits for the arguments of a call announced without them", () => {
    const events = new AgentToolCallEvents();
    expect(events.event(call())).toBeNull();
    expect(events.event(change({ rawInput: {} }))).toBeNull();
    expect(
      events.event(
        change({ rawInput: { path: "a.ts" }, title: "Read", kind: "read" }),
      ),
    ).toEqual({
      kind: "tool_started",
      text: "Read\n@kind read\n@call c1\n$ a.ts",
      dedupeKey: "tool:c1:started",
    });
    expect(events.event(change({ rawInput: { path: "a.ts" } }))).toBeNull();
  });

  it("keeps what an earlier update knew when a later one repeats null", () => {
    const events = new AgentToolCallEvents();
    events.event(
      call({
        rawInput: { command: "ls", description: "List" },
        _meta: { claudeCode: { toolName: "Bash" } },
      }),
    );
    expect(events.event(change({ rawInput: null }))).toBeNull();
    expect(
      events.event(change({ status: "completed", rawOutput: "files" })),
    ).toEqual({
      kind: "tool_completed",
      text: "Run\n@kind other\n@call c1\n@tool Bash\n@about List\n$ ls\nfiles",
      dedupeKey: "tool:c1:completed",
    });
  });

  it("describes a call of an update that was never announced", () => {
    const events = new AgentToolCallEvents();
    expect(
      events.event(
        change({
          status: "failed",
          rawInput: { command: "make" },
          rawOutput: { exit_code: 2, stderr: "bad" },
        }),
      ),
    ).toEqual({
      kind: "tool_failed",
      text: "other\n@kind other\n@call c1\n@exit 2\n$ make\nbad",
      dedupeKey: "tool:c1:failed",
    });
  });

  it("keeps the earlier description when a later input names none", () => {
    const events = new AgentToolCallEvents();
    events.event(
      call({
        rawInput: { command: "ls", description: "List" },
        _meta: { claudeCode: { toolName: "Bash" } },
      }),
    );
    events.event(change({ rawInput: { command: "ls -la" } }));
    expect(events.event(change({ status: "completed" }))?.text).toContain(
      "@about List\n$ ls -la",
    );
  });

  it("does not announce an update without a status again", () => {
    const events = new AgentToolCallEvents();
    events.event(call({ rawInput: { command: "ls" } }));
    expect(events.event(change({ status: "in_progress" }))).toBeNull();
  });
});

describe("AgentToolCallEvents progress reports", () => {
  const progressInput = {
    todos: [{ id: "a", status: "done" }],
    activity: "working",
  };

  it("turns a completed report into a progress event", () => {
    const events = new AgentToolCallEvents();
    expect(
      events.event(
        call({
          title: "mcp__pages__update_step_progress",
          rawInput: progressInput,
        }),
      ),
    ).toBeNull();
    expect(events.event(change({ status: "completed" }))).toEqual({
      kind: "progress",
      text: '{"todos":[{"id":"a","status":"done"}],"activity":"working"}',
      dedupeKey: "tool:c1:progress",
    });
  });

  it("keeps the raw input of a later update of the report", () => {
    const events = new AgentToolCallEvents();
    events.event(call({ title: "update_step_progress" }));
    events.event(change({ rawInput: progressInput }));
    expect(events.event(change({ status: "completed" }))?.kind).toBe(
      "progress",
    );
  });

  it("records a failed or unreadable report as a tool line", () => {
    const events = new AgentToolCallEvents();
    events.event(
      call({ title: "update_step_progress", rawInput: progressInput }),
    );
    expect(events.event(change({ status: "failed" }))?.kind).toBe(
      "tool_failed",
    );
    events.event(
      call({ toolCallId: "c2", title: "update_step_progress", rawInput: {} }),
    );
    expect(
      events.event(change({ toolCallId: "c2", status: "completed" }))?.kind,
    ).toBe("tool_completed");
  });

  it("does not keep the raw input of an update that sent none", () => {
    const events = new AgentToolCallEvents();
    events.event(call({ title: "update_step_progress" }));
    expect(events.event(change({ status: "completed" }))?.kind).toBe(
      "tool_completed",
    );
  });
});

describe("AgentToolCallEvents task list of OpenCode", () => {
  const todos = { todos: [{ content: "step", status: "pending" }] };
  const plan = {
    kind: "plan",
    text: '{"entries":[{"content":"step","status":"pending"}]}',
  };

  it("turns the calls of the list into plan events", () => {
    const events = new AgentToolCallEvents();
    expect(
      events.event(
        call({ kind: "other", title: "todowrite", rawInput: todos }),
      ),
    ).toEqual(plan);
    expect(events.event(change({ rawInput: todos }))).toEqual(plan);
    expect(
      events.event(
        change({
          status: "completed",
          title: "1 todos",
          rawOutput: { metadata: todos },
        }),
      ),
    ).toEqual(plan);
    // The ended call is forgotten; a later update is an ordinary tool update.
    expect(events.event(change({ status: "completed" }))?.kind).toBe(
      "tool_completed",
    );
  });

  it("changes no list when the call failed", () => {
    const events = new AgentToolCallEvents();
    events.event(call({ kind: "other", title: "todowrite", rawInput: todos }));
    expect(events.event(change({ status: "failed" }))).toBeNull();
  });

  it("treats a call of another kind as an ordinary tool", () => {
    const events = new AgentToolCallEvents();
    expect(
      events.event(
        call({ kind: "read", title: "todowrite", rawInput: { path: "a" } }),
      )?.kind,
    ).toBe("tool_started");
    expect(
      events.event(
        call({
          toolCallId: "c2",
          title: "todowrite",
          rawInput: { path: "b" },
        }),
      )?.kind,
    ).toBe("tool_started");
  });
});
