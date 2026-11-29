import { describe, expect, it } from "vitest";

import {
  PROGRESS_TOOL,
  TODO_LIST_TOOL,
  activityEvent,
  describeCall,
  describeInput,
  describeOutput,
  progressText,
  reportedCall,
  reportedToolName,
  todoListEvent,
  toolText,
} from "./AgentSessionRecorderEvents";

import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type { ToolCallState } from "./AgentSessionRecorderEvents";

type ToolCallUpdate = Extract<
  SessionUpdate,
  { sessionUpdate: "tool_call_update" }
>;

function outputUpdate(fields: Partial<ToolCallUpdate> = {}): ToolCallUpdate {
  return { sessionUpdate: "tool_call_update", toolCallId: "call", ...fields };
}

function entriesOf(text: string): readonly unknown[] {
  const parsed: unknown = JSON.parse(text);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("entries" in parsed) ||
    !Array.isArray(parsed.entries)
  )
    return [];
  return parsed.entries;
}

function state(fields: Partial<ToolCallState> = {}): ToolCallState {
  return {
    callId: "call-1",
    title: "Run",
    kind: "execute",
    input: "",
    ...fields,
  };
}

describe("tool name patterns", () => {
  it("recognizes the progress tool and the task list tool", () => {
    expect(PROGRESS_TOOL.test("mcp update_step_progress")).toBe(true);
    expect(TODO_LIST_TOOL.test("todowrite")).toBe(true);
    expect(TODO_LIST_TOOL.test("3 todos")).toBe(true);
    expect(TODO_LIST_TOOL.test("todowrite more")).toBe(false);
  });
});

describe("describeInput", () => {
  it("returns nothing for a missing input", () => {
    expect(describeInput(undefined)).toBe("");
    expect(describeInput(null)).toBe("");
    expect(describeInput({})).toBe("");
  });

  it("keeps a string input and shortens a long one", () => {
    expect(describeInput("ls")).toBe("ls");
    expect(describeInput("x".repeat(3_001))).toBe(`${"x".repeat(3_000)} …`);
  });

  it("reads commands as text or word list", () => {
    expect(describeInput({ command: "git status" })).toBe("git status");
    expect(describeInput({ cmd: ["git", "log", 1] })).toBe("git log 1");
  });

  it("reads the first named subject field", () => {
    for (const field of [
      "file_path",
      "filePath",
      "path",
      "pattern",
      "query",
      "url",
    ]) {
      expect(describeInput({ other: 1, [field]: "target" })).toBe("target");
    }
  });

  it("falls back to the JSON of the input", () => {
    expect(describeInput({ path: 3 })).toBe('{"path":3}');
    expect(describeInput(5)).toBe("5");
    expect(describeInput([1])).toBe("[1]");
  });
});

describe("reportedToolName", () => {
  it("reads the Claude Code tool name", () => {
    expect(reportedToolName({ claudeCode: { toolName: " Bash " } })).toBe(
      "Bash",
    );
    expect(
      reportedToolName({ claudeCode: { toolName: "n".repeat(130) } }),
    ).toHaveLength(120);
  });

  it("returns an empty text without a name", () => {
    expect(reportedToolName({ claudeCode: { toolName: 4 } })).toBe("");
    expect(reportedToolName({ claudeCode: {} })).toBe("");
    expect(reportedToolName(undefined)).toBe("");
  });
});

describe("reportedCall", () => {
  it("keeps an input that is no codex wrapper", () => {
    const input = { command: "ls" };
    expect(reportedCall(input, undefined)).toEqual({ toolName: "", input });
    expect(reportedCall("text", { claudeCode: { toolName: "Bash" } })).toEqual({
      toolName: "Bash",
      input: "text",
    });
  });

  it("rejects wrappers with unusable parts", () => {
    const wrappers = [
      { server: "pages", tool: "read" },
      { server: 1, tool: "read", arguments: {} },
      { server: "pages", tool: 1, arguments: {} },
      { server: "pa ges", tool: "read", arguments: {} },
      { server: "pa.ges", tool: "read", arguments: {} },
      { server: "pages", tool: "re ad", arguments: {} },
    ];
    for (const wrapper of wrappers) {
      expect(reportedCall(wrapper, null).input).toBe(wrapper);
    }
  });

  it("unwraps a codex MCP call", () => {
    const wrapper = { server: "pages", tool: "read", arguments: { id: 1 } };
    expect(reportedCall(wrapper, null)).toEqual({
      toolName: "mcp__pages__read",
      input: { id: 1 },
    });
    expect(
      reportedCall(wrapper, { claudeCode: { toolName: "Named" } }).toolName,
    ).toBe("Named");
    expect(
      reportedCall({ ...wrapper, tool: "t".repeat(200) }, null).toolName,
    ).toHaveLength(120);
  });
});

describe("describeCall", () => {
  it("describes nothing for a non-record input", () => {
    expect(describeCall("text", "mcp__a__b")).toBe("");
    expect(describeCall(null, "")).toBe("");
  });

  it("prefers the description of the call", () => {
    expect(describeCall({ description: "\n  First line \nsecond" }, "")).toBe(
      "First line",
    );
    expect(describeCall({ description: "d".repeat(300) }, "").length).toBe(200);
  });

  it("ignores a blank description and non-MCP tools", () => {
    expect(describeCall({ description: " ", path: "a" }, "Bash")).toBe("");
    expect(describeCall({ description: 3 }, "")).toBe("");
  });

  it("names the subject of an MCP call", () => {
    expect(describeCall({ ticketId: "T-1", id: 2 }, "mcp__p__t")).toBe("T-1");
    expect(describeCall({ ticketId: " ", key: 7 }, "mcp__p__t")).toBe("7");
    expect(describeCall({ title: "a\nb" }, "mcp__p__t")).toBe("a");
    expect(
      describeCall({ path: `${"p".repeat(300)}` }, "mcp__p__t"),
    ).toHaveLength(200);
  });

  it("lists the first plain arguments without bookkeeping keys", () => {
    expect(
      describeCall(
        {
          operationId: "op",
          expectedRevision: "3",
          nested: {},
          alpha: "one",
          beta: 2,
          gamma: "three",
        },
        "mcp__p__t",
      ),
    ).toBe("alpha=one beta=2");
    expect(describeCall({ alpha: "\nx\ny" }, "mcp__p__t")).toBe("alpha=x");
    expect(describeCall({ nested: {} }, "mcp__p__t")).toBe("");
  });
});

describe("describeOutput of content and raw output", () => {
  it("reads text content, unfences it and lists diffs", () => {
    const output = describeOutput(
      outputUpdate({
        content: [
          {
            type: "content",
            content: { type: "text", text: "```sh\nhi\n```" },
          },
          { type: "content", content: { type: "text", text: "plain" } },
          {
            type: "content",
            content: { type: "image", data: "", mimeType: "image/png" },
          },
          { type: "diff", path: "a.ts", newText: "new" },
        ],
      }),
    );
    expect(output).toEqual({
      text: "hi\nplain\ndiff a.ts\nnew",
      isLimited: false,
      exitCode: null,
    });
  });

  it("reads a raw string output when content is empty", () => {
    expect(describeOutput(outputUpdate({ rawOutput: "done" })).text).toBe(
      "done",
    );
  });

  it("reads the known fields of a raw record", () => {
    const output = describeOutput(
      outputUpdate({
        rawOutput: { stdout: "out", stderr: " ", output: "o", extra: 1 },
      }),
    );
    expect(output.text).toBe("o\nout");
  });

  it("falls back to the JSON of a record without known fields", () => {
    expect(describeOutput(outputUpdate({ rawOutput: { a: 1 } })).text).toBe(
      '{"a":1}',
    );
  });
});

describe("describeOutput of MCP results and exit codes", () => {
  it("reads the result of an MCP call", () => {
    const text = (rawOutput: unknown): string =>
      describeOutput(outputUpdate({ rawOutput })).text;
    expect(text({ result: null, error: "boom" })).toBe("boom");
    expect(text({ result: null, error: { message: "bad" } })).toBe("bad");
    expect(text({ result: null, error: { message: " " } })).toBe(
      '{"result":null,"error":{"message":" "}}',
    );
    expect(text({ result: null, error: 4 })).toBe('{"result":null,"error":4}');
    expect(
      text({
        result: {
          content: [
            { type: "text", text: "a" },
            { type: "image" },
            { type: "text", text: 1 },
            { type: "text", text: "b" },
          ],
        },
        error: null,
      }),
    ).toBe("a\nb");
    expect(
      text({ result: { content: [{ type: "image" }] }, error: null }),
    ).toBe('{"result":{"content":[{"type":"image"}]},"error":null}');
    expect(text({ result: {}, error: null })).toBe(
      '{"result":{},"error":null}',
    );
    expect(text({ result: "r" })).toBe("r");
  });

  it("returns an empty text for an unreadable raw output", () => {
    expect(describeOutput(outputUpdate({ rawOutput: 5 })).text).toBe("");
    expect(describeOutput(outputUpdate()).text).toBe("");
  });

  it("flags and shortens a long output", () => {
    const output = describeOutput(
      outputUpdate({ rawOutput: "y".repeat(3_500) }),
    );
    expect(output.isLimited).toBe(true);
    expect(output.text).toBe(`${"y".repeat(3_000)} …`);
  });

  it("reads the exit code from the raw output or the terminal meta", () => {
    const code = (fields: Partial<ToolCallUpdate>): number | null =>
      describeOutput(outputUpdate(fields)).exitCode;
    expect(code({ rawOutput: { exit_code: 2 } })).toBe(2);
    expect(code({ rawOutput: { exitCode: 3 } })).toBe(3);
    expect(code({ rawOutput: { returncode: 0 } })).toBe(0);
    expect(code({ rawOutput: { exit_code: 1.5 } })).toBeNull();
    expect(code({ rawOutput: { exit_code: "1" } })).toBeNull();
    expect(code({ _meta: { terminal_exit: { exit_code: 4 } } })).toBe(4);
    expect(code({ _meta: { terminal_exit: { exit_code: 4.5 } } })).toBeNull();
    expect(code({ _meta: { terminal_exit: {} } })).toBeNull();
    expect(
      code({
        rawOutput: { exit_code: 1 },
        _meta: { terminal_exit: { exit_code: 9 } },
      }),
    ).toBe(1);
  });
});

describe("toolText", () => {
  it("names a call without title by its kind", () => {
    expect(toolText(state({ title: " " }))).toBe(
      "execute\n@kind execute\n@call call-1",
    );
  });

  it("lists every marker the call carries", () => {
    const text = toolText(
      state({
        callId: " id\u0001-1 ",
        toolName: "Bash\n x",
        about: "does\tthings",
        input: "\n  first line  \nsecond",
      }),
      { text: "result", isLimited: true, exitCode: 0 },
    );
    expect(text).toBe(
      [
        "Run",
        "@kind execute",
        "@call id-1",
        "@tool Bash x",
        "@about does things",
        "@exit 0",
        "@limited",
        "$ first line",
        "result",
      ].join("\n"),
    );
  });

  it("omits markers of a call without them", () => {
    expect(
      toolText(state({ callId: " ", input: "  \n " }), {
        text: "",
        isLimited: false,
        exitCode: null,
      }),
    ).toBe("Run\n@kind execute\n$ ");
  });

  it("cuts a long call identity", () => {
    expect(toolText(state({ callId: "c".repeat(300) }))).toBe(
      `Run\n@kind execute\n@call ${"c".repeat(200)}`,
    );
  });
});

describe("todoListEvent", () => {
  it("reads the list of the input and maps its states", () => {
    const event = todoListEvent(
      {
        todos: [
          { content: "a", status: "cancelled" },
          { content: "b", status: "active" },
          { content: "c", status: "custom" },
          { content: " ", status: "pending" },
          { content: 3, status: "pending" },
          { content: "d", status: 1 },
          "text",
        ],
      },
      undefined,
    );
    expect(event?.kind).toBe("plan");
    expect(JSON.parse(event?.text ?? "")).toEqual({
      entries: [
        { content: "a", status: "failed" },
        { content: "b", status: "in_progress" },
        { content: "c", status: "custom" },
      ],
    });
  });

  it("reads the list of the output metadata", () => {
    const event = todoListEvent(
      {},
      { metadata: { todos: [{ content: "x", status: "done" }] } },
    );
    expect(JSON.parse(event?.text ?? "")).toEqual({
      entries: [{ content: "x", status: "completed" }],
    });
  });

  it("returns nothing without a readable list", () => {
    expect(todoListEvent(undefined, undefined)).toBeNull();
    expect(todoListEvent({ todos: "no" }, null)).toBeNull();
    expect(todoListEvent({ todos: [] }, null)).toBeNull();
    expect(
      todoListEvent({ todos: [{ content: " ", status: "open" }] }, null),
    ).toBeNull();
  });

  it("keeps the list within the entry and size limits", () => {
    const todos = Array.from({ length: 60 }, (_, index) => ({
      content: `${index}`.padEnd(250, "z"),
      status: "pending",
    }));
    const event = todoListEvent({ todos }, null);
    const entries = entriesOf(event?.text ?? "");
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.length).toBeLessThan(40);
    expect(event?.text.length).toBeLessThanOrEqual(4_000);
  });
});

describe("activityEvent", () => {
  it("turns plans and modes into events", () => {
    expect(
      activityEvent({
        sessionUpdate: "plan",
        entries: [{ content: " step ", priority: "high", status: "pending" }],
      }),
    ).toEqual({
      kind: "plan",
      text: '{"entries":[{"content":"step","status":"pending"}]}',
    });
    expect(
      activityEvent({
        sessionUpdate: "current_mode_update",
        currentModeId: "m",
      }),
    ).toEqual({ kind: "status", text: "mode m" });
  });

  it("ignores any other update", () => {
    expect(
      activityEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "x" },
      }),
    ).toBeNull();
  });
});

describe("progressText", () => {
  it("returns nothing without readable todos", () => {
    expect(progressText(null)).toBeNull();
    expect(progressText({ todos: "x" })).toBeNull();
    expect(
      progressText({ todos: [{ id: 1, status: "open" }, "x"] }),
    ).toBeNull();
    expect(progressText({ todos: [{ id: "a", status: 1 }] })).toBeNull();
  });

  it("maps states and keeps the activity", () => {
    const text = progressText({
      todos: [
        { id: "a", status: "in_progress" },
        { id: "b".repeat(250), status: "s".repeat(30) },
      ],
      activity: "w".repeat(250),
    });
    expect(JSON.parse(text ?? "")).toEqual({
      todos: [
        { id: "a", status: "active" },
        { id: "b".repeat(200), status: "s".repeat(20) },
      ],
      activity: "w".repeat(200),
    });
  });

  it("uses a null activity when none is text", () => {
    expect(
      progressText({ todos: [{ id: "a", status: "done" }], activity: 1 }),
    ).toBe('{"todos":[{"id":"a","status":"done"}],"activity":null}');
  });
});
