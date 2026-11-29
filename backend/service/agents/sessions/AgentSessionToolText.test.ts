import { describe, expect, it } from "vitest";

import {
  activityEvent,
  describeInput,
  describeOutput,
  progressText,
  readCost,
  reportedModel,
  toolText,
} from "./AgentSessionToolText";

import type { SessionUpdate } from "@agentclientprotocol/sdk";

type ToolCallUpdate = Extract<
  SessionUpdate,
  { sessionUpdate: "tool_call_update" }
>;
type UsageUpdate = Extract<SessionUpdate, { sessionUpdate: "usage_update" }>;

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

function usageUpdate(fields: Partial<UsageUpdate> = {}): UsageUpdate {
  return { sessionUpdate: "usage_update", used: 1, size: 2, ...fields };
}

describe("describeInput", () => {
  it("returns nothing for a missing or empty input", () => {
    expect(describeInput(undefined)).toBe("");
    expect(describeInput(null)).toBe("");
    expect(describeInput({})).toBe("");
  });

  it("keeps and shortens a string input", () => {
    expect(describeInput("ls")).toBe("ls");
    expect(describeInput("x".repeat(3_001))).toBe(`${"x".repeat(3_000)} …`);
  });

  it("reads commands and subject fields", () => {
    expect(describeInput({ command: "git status" })).toBe("git status");
    expect(describeInput({ cmd: ["git", "log"] })).toBe("git log");
    expect(describeInput({ x: 1, query: "needle" })).toBe("needle");
  });

  it("falls back to the JSON of the input", () => {
    expect(describeInput({ path: 3 })).toBe('{"path":3}');
    expect(describeInput([1])).toBe("[1]");
  });
});

describe("describeOutput", () => {
  it("reads text content and diffs", () => {
    expect(
      describeOutput(
        outputUpdate({
          content: [
            { type: "content", content: { type: "text", text: "hi" } },
            {
              type: "content",
              content: { type: "image", data: "", mimeType: "image/png" },
            },
            { type: "diff", path: "a.ts", newText: "new" },
          ],
        }),
      ),
    ).toBe("hi\ndiff a.ts\nnew");
  });

  it("reads a raw string or the known fields of a raw record", () => {
    expect(describeOutput(outputUpdate({ rawOutput: "done" }))).toBe("done");
    expect(
      describeOutput(
        outputUpdate({ rawOutput: { stdout: "out", stderr: " ", extra: 1 } }),
      ),
    ).toBe("out");
  });

  it("falls back to JSON or nothing", () => {
    expect(describeOutput(outputUpdate({ rawOutput: { a: 1 } }))).toBe(
      '{"a":1}',
    );
    expect(describeOutput(outputUpdate({ rawOutput: 5 }))).toBe("");
    expect(describeOutput(outputUpdate())).toBe("");
  });
});

describe("toolText", () => {
  it("names a call without title by its kind", () => {
    expect(toolText({ title: " ", kind: "read", input: "" })).toBe(
      "read\n@kind read",
    );
  });

  it("adds the input and the output", () => {
    expect(
      toolText({ title: "Run", kind: "execute", input: "ls" }, "files"),
    ).toBe("Run\n@kind execute\n$ ls\nfiles");
  });
});

describe("activityEvent", () => {
  it("turns plans into events and drops entries beyond the limits", () => {
    const entries = Array.from({ length: 60 }, () => ({
      content: `  ${"z".repeat(250)}`,
      priority: "low" as const,
      status: "pending" as const,
    }));
    const event = activityEvent({ sessionUpdate: "plan", entries });
    const kept = entriesOf(event?.text ?? "");
    expect(event?.kind).toBe("plan");
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(40);
    expect(event?.text.length).toBeLessThanOrEqual(4_000);
  });

  it("keeps a short plan whole", () => {
    expect(
      activityEvent({
        sessionUpdate: "plan",
        entries: [{ content: " a ", priority: "high", status: "pending" }],
      })?.text,
    ).toBe('{"entries":[{"content":"a","status":"pending"}]}');
  });

  it("records modes and ignores other updates", () => {
    expect(
      activityEvent({
        sessionUpdate: "current_mode_update",
        currentModeId: "m",
      }),
    ).toEqual({ kind: "status", text: "mode m" });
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

  it("keeps todos and a text activity within their limits", () => {
    const text = progressText({
      todos: [{ id: "b".repeat(250), status: "s".repeat(30) }],
      activity: "w".repeat(250),
    });
    expect(JSON.parse(text ?? "")).toEqual({
      todos: [{ id: "b".repeat(200), status: "s".repeat(20) }],
      activity: "w".repeat(200),
    });
    expect(
      progressText({ todos: [{ id: "a", status: "done" }], activity: 1 }),
    ).toBe('{"todos":[{"id":"a","status":"done"}],"activity":null}');
  });
});

describe("readCost", () => {
  it("reads a finite amount with a currency", () => {
    expect(
      readCost(
        usageUpdate({ cost: { amount: 1.5, currency: "USDXXXXXXXXXXXX" } }),
      ),
    ).toEqual({ amount: 1.5, currency: "USDXXXXXXX" });
  });

  it("ignores a missing, infinite or currency-less cost", () => {
    expect(readCost(usageUpdate())).toBeNull();
    expect(
      readCost(usageUpdate({ cost: { amount: Infinity, currency: "USD" } })),
    ).toBeNull();
    expect(
      readCost(usageUpdate({ cost: { amount: 1, currency: "" } })),
    ).toBeNull();
  });
});

describe("reportedModel", () => {
  it("reads the Claude model key", () => {
    expect(
      reportedModel(usageUpdate({ _meta: { "_claude/model": "opus" } })),
    ).toBe("opus");
  });

  it("returns null without a usable model", () => {
    expect(reportedModel(usageUpdate())).toBeNull();
    expect(
      reportedModel(usageUpdate({ _meta: { "_claude/model": "" } })),
    ).toBeNull();
    expect(
      reportedModel(usageUpdate({ _meta: { "_claude/model": 1 } })),
    ).toBeNull();
  });
});
