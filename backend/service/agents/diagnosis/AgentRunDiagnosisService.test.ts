import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { createAgentCursor } from "../AgentCursor";
import { AgentRunDiagnosisService } from "./AgentRunDiagnosisService";

import type { AgentRunDiagnosisParts } from "./AgentRunDiagnosisService";

const PLANS = [
  { id: "p1", name: "One", projectId: "a", projectName: "A", extra: 1 },
  { id: "p2", name: "Two", projectId: "b", projectName: "B", extra: 2 },
];

const row = (overrides: object = {}): object => ({
  runId: "r1",
  planId: "p1",
  planName: "One",
  projectId: "a",
  status: "failed",
  startedAt: "s",
  endedAt: "e",
  startedById: "u1",
  failedStepId: "st",
  errorClass: "model",
  errorCode: "x",
  ...overrides,
});

interface Setup {
  readonly service: AgentRunDiagnosisService;
  readonly parts: {
    readonly reader: { readonly read: Mock; readonly describeStarter: Mock };
    readonly plans: { readonly summaries: Mock };
    readonly failures: {
      readonly count: Mock;
      readonly search: Mock;
      readonly groups: Mock;
      readonly totalFailedSteps: Mock;
    };
    readonly logs: { readonly read: Mock };
  };
}

function create(overrides: Partial<Record<string, unknown>> = {}): Setup {
  const parts = {
    reader: {
      read: vi.fn(),
      describeStarter: vi.fn((id: string) =>
        Promise.resolve({ id, displayName: `n-${id}` }),
      ),
    },
    plans: { summaries: vi.fn().mockResolvedValue(PLANS) },
    failures: {
      count: vi.fn().mockResolvedValue(1),
      search: vi.fn().mockResolvedValue([row()]),
      groups: vi.fn().mockResolvedValue([]),
      totalFailedSteps: vi.fn().mockResolvedValue(0),
    },
    indexer: { refresh: vi.fn().mockResolvedValue(undefined) },
    logs: { read: vi.fn() },
    activity: {
      read: vi.fn().mockResolvedValue({
        attemptEvents: new Map(),
        stepProgress: new Map(),
        attemptLogs: new Map(),
      }),
    },
    settings: { read: vi.fn().mockResolvedValue({ stallMinutes: 10 }) },
    now: () => Date.parse("2024-01-01T01:00:00.000Z"),
    ...overrides,
  };
  return {
    parts,
    service: new AgentRunDiagnosisService(
      parts as unknown as AgentRunDiagnosisParts,
    ),
  };
}

function reasonOf(error: unknown): unknown {
  return (error as { details?: { reason?: string } }).details?.reason;
}

describe("visiblePlans", () => {
  it("reduces the summaries to the filter fields", async () => {
    const { service } = create();

    await expect(service.visiblePlans("u")).resolves.toEqual([
      { id: "p1", name: "One", projectId: "a", projectName: "A" },
      { id: "p2", name: "Two", projectId: "b", projectName: "B" },
    ]);
  });
});

describe("listRuns", () => {
  it("lists runs with named starters", async () => {
    const { service, parts } = create();

    const list = await service.listRuns("u", { projectId: "a" });

    expect(parts.failures.search).toHaveBeenCalledWith(
      expect.objectContaining({ planIds: ["p1"], projectId: "a" }),
      { offset: 0, limit: 20 },
    );
    expect(list).toMatchObject({
      total: 1,
      nextCursor: null,
      hiddenFields: [],
      runs: [
        {
          runId: "r1",
          status: "failed",
          startedBy: { id: "u1", displayName: "n-u1" },
        },
      ],
    });
  });

  it("falls back to the identifier of an unnamed starter", async () => {
    const { service, parts } = create();
    parts.reader.describeStarter.mockResolvedValue({
      id: "other",
      displayName: "x",
    });

    const list = await service.listRuns("u", {});

    expect(list.runs[0]?.startedBy).toEqual({ id: "u1", displayName: "u1" });
  });

  it("continues with a cursor until everything is listed", async () => {
    const { service, parts } = create();
    parts.failures.count.mockResolvedValue(3);

    const first = await service.listRuns("u", { limit: 1 });
    expect(first.nextCursor).not.toBeNull();

    parts.failures.search.mockClear();
    await service.listRuns("u", { limit: 1, cursor: first.nextCursor });
    expect(parts.failures.search).toHaveBeenCalledWith(expect.anything(), {
      offset: 1,
      limit: 1,
    });
  });

  it("stops the cursor at an empty page", async () => {
    const { service, parts } = create();
    parts.failures.count.mockResolvedValue(5);
    parts.failures.search.mockResolvedValue([]);

    expect((await service.listRuns("u", {})).nextCursor).toBeNull();
  });

  it("rejects a plan the person cannot see", async () => {
    const { service } = create();

    await expect(
      service.listRuns("u", { planId: "nope" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects a cursor of another query or with a bad offset", async () => {
    const { service } = create();
    const foreign = createAgentCursor("other", "1");

    await expect(
      service.listRuns("u", { cursor: foreign }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });

    const context = JSON.stringify([
      "u",
      "runs.list",
      {
        planIds: ["p1", "p2"],
        projectId: null,
        planId: null,
        status: null,
        stepId: null,
        errorClass: null,
        startedById: null,
        from: null,
        to: null,
      },
    ]);
    for (const after of ["abc", "-1"]) {
      const error = await service
        .listRuns("u", { cursor: createAgentCursor(context, after) })
        .catch((caught: unknown) => caught);
      expect(reasonOf(error)).toBe("cursor_invalid");
    }
  });
});

describe("summarizeFailures", () => {
  it("maps the groups and limits the example runs", async () => {
    const { service, parts } = create();
    parts.failures.groups.mockResolvedValue([
      {
        errorClass: "model",
        planId: "p1",
        planName: "One",
        stepId: "s",
        stepLabel: "S",
        count: 2,
        firstAt: "f",
        lastAt: "l",
        exampleRunIds: ["1", "2", "3", "4", "5", "6", "7"],
      },
      {
        errorClass: null,
        planId: null,
        planName: null,
        stepId: null,
        stepLabel: null,
        count: 1,
        firstAt: "f",
        lastAt: "l",
        exampleRunIds: [],
      },
    ]);
    parts.failures.totalFailedSteps.mockResolvedValue(3);

    const summary = await service.summarizeFailures("u", { groupBy: "step" });

    expect(parts.failures.groups).toHaveBeenCalledWith(
      expect.anything(),
      "step",
      20,
    );
    expect(summary.totalFailedSteps).toBe(3);
    expect(summary.groups[0]?.exampleRunIds).toHaveLength(5);
    expect(summary.groups[0]?.hint).toEqual(expect.any(String));
    expect(summary.groups[1]?.hint).toBeNull();
  });
});

describe("timeline", () => {
  const readable = (hiddenFields: string[] = []): object => ({
    run: {
      id: "r1",
      planId: "p1",
      status: "failed",
      startedAt: "2024-01-01T00:00:00.000Z",
      steps: [],
    },
    startedBy: { id: "u", displayName: "U" },
    hiddenFields,
  });

  it("builds the timeline of a readable run", async () => {
    const { service, parts } = create();
    parts.reader.read.mockResolvedValue(readable());

    await expect(service.timeline("u", { runId: "r1" })).resolves.toEqual({
      runId: "r1",
      planId: "p1",
      status: "failed",
      entries: [],
      stalled: [],
      startedBy: { id: "u", displayName: "U" },
      hiddenFields: [],
    });
  });

  it("names the hidden step labels and works with the real clock", async () => {
    const { service, parts } = create({ now: undefined });
    parts.reader.read.mockResolvedValue(readable(["steps.name"]));

    const result = await service.timeline("u", { runId: "r1" });

    expect(result.hiddenFields).toEqual(["entries.stepLabel"]);
  });
});

describe("logs", () => {
  const readable = (hiddenSources: string[] = []): object => ({
    run: { id: "r1" },
    hiddenSources,
  });
  const line = (id: number, overrides: object = {}): object => ({
    id,
    at: "t",
    level: "info",
    source: "agent",
    stepId: "s",
    attemptId: "a",
    message: "hello",
    isFiltered: false,
    ...overrides,
  });

  it("returns the lines and no cursor at the end", async () => {
    const { service, parts } = create();
    parts.reader.read.mockResolvedValue(readable());
    parts.logs.read.mockResolvedValue({ rows: [line(1)], hasMore: false });

    const page = await service.logs("u", { runId: "r1" });

    expect(page).toMatchObject({
      nextCursor: null,
      isTruncated: false,
      hiddenFields: [],
      entries: [{ message: "hello", isFiltered: false }],
    });
    expect(parts.logs.read).toHaveBeenCalledWith(
      expect.objectContaining({ runId: "r1", after: 0, limit: 200 }),
    );
  });

  it("hides CLI lines of a reader with hidden sources", async () => {
    const { service, parts } = create();
    parts.reader.read.mockResolvedValue(readable(["wiki"]));
    parts.logs.read.mockResolvedValue({
      rows: [line(1, { source: "cli" }), line(2)],
      hasMore: true,
    });

    const page = await service.logs("u", { runId: "r1" });

    expect(page.entries[0]).not.toHaveProperty("message");
    expect(page.entries[0]?.isFiltered).toBe(true);
    expect(page.hiddenFields).toEqual(["entries.message"]);
    expect(page.nextCursor).not.toBeNull();

    parts.logs.read.mockClear();
    parts.logs.read.mockResolvedValue({ rows: [], hasMore: false });
    await service.logs("u", { runId: "r1", cursor: page.nextCursor });
    expect(parts.logs.read).toHaveBeenCalledWith(
      expect.objectContaining({ after: 2 }),
    );
  });

  it("marks truncated and filtered messages", async () => {
    const { service, parts } = create();
    parts.reader.read.mockResolvedValue(readable());
    parts.logs.read.mockResolvedValue({
      rows: [
        line(1, { message: "x".repeat(9000) }),
        line(2, { isFiltered: true }),
      ],
      hasMore: false,
    });

    const page = await service.logs("u", { runId: "r1" });

    expect(page.isTruncated).toBe(true);
    expect(page.entries.map((entry) => entry.isFiltered)).toEqual([true, true]);
  });

  it("cuts a page that would exceed the response size", async () => {
    const { service, parts } = create();
    parts.reader.read.mockResolvedValue(readable());
    const big = "word ".repeat(1600);
    parts.logs.read.mockResolvedValue({
      rows: Array.from({ length: 300 }, (_, index) =>
        line(index + 1, { message: big }),
      ),
      hasMore: false,
    });

    const page = await service.logs("u", { runId: "r1" });

    expect(page.entries.length).toBeLessThan(300);
    expect(page.isTruncated).toBe(true);
    expect(page.nextCursor).not.toBeNull();
  });
});
