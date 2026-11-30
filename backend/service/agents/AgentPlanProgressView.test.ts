import { describe, expect, it, vi } from "vitest";

import { withPlanProgress } from "./AgentPlanProgressView";

import type { AgentPlanRun } from "@/definition/AgentPlan";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

type Parts = Record<string, unknown>;

function checklist(items: Parts[], key = "T-1", id = "t1"): Parts {
  return {
    id,
    key,
    checklist: { contentHash: "hash", items },
  };
}

function stepOf(id: string, parts: Parts = {}): Parts {
  return { id, status: "running", ...parts };
}

function runOf(steps: Parts[], parts: Parts = {}): AgentPlanRun {
  return {
    id: "run",
    userId: "user",
    status: "running",
    steps,
    ...parts,
  } as unknown as AgentPlanRun;
}

interface Context {
  readonly read: ReturnType<typeof vi.fn>;
  readonly context: never;
}

function contextOf(parts: Parts = {}): Context {
  const read = vi
    .fn()
    .mockResolvedValue(checklist([{ id: "i1", text: "Item", checked: false }]));
  return {
    read,
    context: {
      projectId: "p",
      tasks: { checklist: read },
      ...parts,
    } as unknown as never,
  };
}

const session = (parts: Parts = {}): Parts => ({
  attemptId: "att",
  startedAt: "2026-01-01T00:00:00.000Z",
  contract: {
    tickets: [{ id: "t1" }],
    todos: [
      { id: "T1", text: "Plain", checked: false },
      { id: "T2", text: "Done", checked: true },
      {
        id: "T3",
        text: "Linked",
        ticket: { id: "t1", key: "T-1", itemId: "i1" },
      },
    ],
  },
  ...parts,
});

describe("withPlanProgress", () => {
  it("keeps steps without contract and tickets", async () => {
    const step = stepOf("s");
    const { context } = contextOf();
    const result = await withPlanProgress(runOf([step]), context);
    expect(result.steps[0]).toBe(step);
    expect(result).not.toHaveProperty("loops");
  });

  it("observes tickets of a live step and merges contract and ticket items", async () => {
    const { context, read } = contextOf({
      live: new Map([
        [
          "s",
          {
            attemptId: "att",
            updatedAt: "now",
            activity: "Working",
            todos: [{ id: "T3", status: "failed" }],
          },
        ],
      ]),
    });
    const step = stepOf("s", {
      session: session({
        acceptance: { todos: [{ id: "T1", status: "open" }] },
      }),
      execution: { attemptId: "x" },
    });
    const result = await withPlanProgress(runOf([step]), context);
    const progress = result.steps[0]?.progress;
    expect(read).toHaveBeenCalledTimes(1);
    expect(progress).toMatchObject({
      source: "live",
      availability: "observed",
      tickets: [{ id: "t1", key: "T-1", contentHash: "hash" }],
      scope: { runId: "run", stepId: "s", attemptId: "att" },
      activity: { text: "Working", reportedAt: "now" },
    });
    expect(progress?.todos).toEqual([
      expect.objectContaining({ contractId: "T1", status: "open" }),
      expect.objectContaining({ contractId: "T2", status: "done" }),
      expect.objectContaining({
        id: "t1:i1",
        contractId: "T3",
        status: "failed",
        ticket: { id: "t1", key: "T-1", itemId: "i1" },
      }),
    ]);
  });
});

describe("withPlanProgress (ticket state)", () => {
  it("derives the state of ticket entries from checks and reported titles", async () => {
    const items = [
      { id: "a", text: "A", checked: true },
      { id: "b", text: "B", checked: false },
      { id: "c", text: "C", checked: false },
      { id: "d", text: "D", checked: false },
    ];
    const read = vi.fn().mockResolvedValue(checklist(items));
    const context = {
      projectId: "p",
      tasks: { checklist: read },
      stepTickets: { s: ["t1", "t1"] },
    } as unknown as never;
    const reportedAt = "2026-01-02T00:00:00.000Z";
    const step = stepOf("s", {
      session: {
        startedAt: "2026-01-01T00:00:00.000Z",
        activity: { reportedAt, titles: ["T-1#b work", "T-1#c"] },
      },
    });
    const result = await withPlanProgress(runOf([step]), context);
    const todos = result.steps[0]?.progress?.todos ?? [];
    expect(todos.map((todo) => todo.status)).toEqual([
      "done",
      "active",
      "active",
      "open",
    ]);
    expect(todos[0]).not.toHaveProperty("contractId");
    expect(result.steps[0]?.progress?.scope).toMatchObject({ attemptId: null });
    const old = stepOf("s", {
      session: {
        startedAt: "2026-01-03T00:00:00.000Z",
        activity: { reportedAt, titles: ["T-1#b"] },
      },
    });
    const stale = await withPlanProgress(runOf([old]), context);
    expect(stale.steps[0]?.progress?.todos[1]?.status).toBe("open");
    const idle = stepOf("s", { status: "succeeded", session: {} });
    const finished = await withPlanProgress(runOf([idle]), context);
    expect(finished.steps[0]?.progress?.todos[1]?.status).toBe("open");
    const noTitleMatch = stepOf("s", {
      session: {
        startedAt: "2026-01-01T00:00:00.000Z",
        activity: { reportedAt, titles: ["other"] },
      },
    });
    const none = await withPlanProgress(runOf([noTitleMatch]), context);
    expect(none.steps[0]?.progress?.todos[1]?.status).toBe("open");
  });

  it("reads a ticket shared by several steps once", async () => {
    const { context, read } = contextOf({
      stepTickets: { a: ["t1"], b: ["t1"] },
    });
    await withPlanProgress(runOf([stepOf("a"), stepOf("b")]), context);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("shows the historical contract of an ended step without reading tickets", async () => {
    const { context, read } = contextOf({
      live: new Map([["s", { attemptId: "other", updatedAt: "n", todos: [] }]]),
    });
    const step = stepOf("s", {
      status: "succeeded",
      session: {
        contract: { tickets: [], todos: [{ id: "T1", text: "Plain" }] },
        acceptance: { todos: [{ id: "T1", status: "done" }] },
      },
    });
    const result = await withPlanProgress(runOf([step]), context);
    expect(read).not.toHaveBeenCalled();
    expect(result.steps[0]?.progress).toMatchObject({
      source: "historical",
      todos: [{ status: "done" }],
    });
    expect(result.steps[0]?.progress).not.toHaveProperty("activity");
  });
});

describe("withPlanProgress (ticket state) (history and failures)", () => {
  it("reads the tickets of a live step that has a contract without ticket ids", async () => {
    const { context, read } = contextOf({
      live: new Map([
        [
          "s",
          {
            attemptId: undefined,
            updatedAt: "n",
            todos: [{ id: "T1", status: "active" }],
          },
        ],
      ]),
    });
    const step = stepOf("s", {
      session: {
        contract: { tickets: [], todos: [{ id: "T1", text: "Plain" }] },
      },
    });
    const result = await withPlanProgress(runOf([step]), context);
    expect(read).not.toHaveBeenCalled();
    expect(result.steps[0]?.progress).toMatchObject({
      source: "live",
      availability: "observed",
      todos: [{ status: "active" }],
    });
  });

  it("marks the progress unavailable when a ticket cannot be read", async () => {
    const read = vi.fn().mockRejectedValue(new Error("denied"));
    const context = {
      projectId: "p",
      tasks: { checklist: read },
    } as unknown as never;
    const contract = {
      tickets: [{ id: "t1" }],
      todos: [
        { id: "A", text: "a", checked: true },
        { id: "B", text: "b" },
        { id: "C", text: "c" },
      ],
    };
    const step = stepOf("s", {
      session: {
        contract,
        acceptance: { todos: [{ id: "C", status: "failed" }] },
      },
    });
    const result = await withPlanProgress(runOf([step]), context);
    expect(result.steps[0]?.progress).toMatchObject({
      availability: "unavailable",
    });
    expect(result.steps[0]?.progress?.todos.map((todo) => todo.status)).toEqual(
      ["done", "missing", "failed"],
    );
  });

  it("projects the nodes of loops and judges the run status", async () => {
    const { context } = contextOf();
    const contract = { tickets: [{ id: "t1" }], todos: [] };
    const node = stepOf("n", { status: "paused", session: { contract } });
    const run = runOf([], {
      status: "completed",
      loops: [{ id: "l", iterations: [{ nodes: [node] }] }],
    });
    const result = await withPlanProgress(run, context);
    expect(result.loops?.[0]?.iterations[0]?.nodes[0]?.progress).toMatchObject({
      source: "live",
    });
    const pausedRun = runOf([], {
      status: "paused",
      loops: [
        {
          id: "l",
          iterations: [
            {
              nodes: [
                stepOf("n", {
                  status: "waiting",
                  session: { contract: { tickets: [], todos: [] } },
                }),
              ],
            },
          ],
        },
      ],
    });
    const second = await withPlanProgress(pausedRun, context);
    expect(second.loops?.[0]?.iterations[0]?.nodes[0]?.progress?.source).toBe(
      "historical",
    );
  });
});
