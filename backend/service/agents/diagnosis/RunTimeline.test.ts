import { describe, expect, it } from "vitest";

import { buildRunTimeline } from "./RunTimeline";

import type { RunActivity } from "@/backend/database/repositories/diagnosis/AgentRunActivityRepository";
import type { AgentPlanRun } from "@/definition/AgentPlan";

const NOW = Date.parse("2024-01-01T01:00:00.000Z");
const OPTIONS = { now: NOW, stallMs: 600_000 };

function activity(
  overrides: Partial<Record<keyof RunActivity, [string, string]>> = {},
): RunActivity {
  const map = (key: keyof RunActivity): Map<string, string> =>
    new Map<string, string>(overrides[key] ? [overrides[key]] : []);
  return {
    attemptEvents: map("attemptEvents"),
    stepProgress: map("stepProgress"),
    attemptLogs: map("attemptLogs"),
  };
}

function run(overrides: object = {}): AgentPlanRun {
  return {
    id: "r",
    status: "running",
    startedAt: "2024-01-01T00:00:00.000Z",
    steps: [],
    ...overrides,
  } as unknown as AgentPlanRun;
}

const T = (minute: number): string =>
  `2024-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;

describe("buildRunTimeline", () => {
  it("lists start and end of a finished step", () => {
    const { entries, stalled } = buildRunTimeline(
      run({
        steps: [
          {
            id: "s",
            name: "S",
            status: "succeeded",
            script: { startedAt: T(1), endedAt: T(3), attemptId: "a1" },
          },
        ],
      }),
      activity(),
      OPTIONS,
    );

    expect(entries.map((entry) => entry.event)).toEqual([
      "started",
      "succeeded",
    ]);
    expect(entries[1]).toMatchObject({
      attemptId: "a1",
      durationMs: 120_000,
      reason: null,
      loopId: null,
    });
    expect(stalled).toEqual([]);
  });

  it("gives a failed step its error and falls back to run times", () => {
    const { entries } = buildRunTimeline(
      run({
        endedAt: T(9),
        steps: [
          { id: "a", name: "A", status: "failed", error: "plan_cycle" },
          { id: "b", name: "B", status: "cancelled" },
        ],
      }),
      activity(),
      OPTIONS,
    );

    expect(entries).toMatchObject([
      {
        stepId: "a",
        event: "failed",
        at: T(9),
        durationMs: null,
        reason: "plan_cycle",
        attemptId: "a:current",
      },
      { stepId: "b", event: "cancelled", at: T(9) },
    ]);
  });

  it("uses the start of the run when nothing else is known", () => {
    const { entries } = buildRunTimeline(
      run({ steps: [{ id: "a", name: "A", status: "failed", error: "x" }] }),
      activity(),
      OPTIONS,
    );

    expect(entries[0]?.at).toBe("2024-01-01T00:00:00.000Z");
  });
});

describe("buildRunTimeline (continued)", () => {
  it("shows retries with generated and given attempt identifiers", () => {
    const { entries } = buildRunTimeline(
      run({
        steps: [
          {
            id: "s",
            name: "S",
            status: "succeeded",
            session: {
              attemptId: "now",
              startedAt: T(5),
              endedAt: T(6),
              retry: {
                state: "done",
                attempts: [
                  { attemptId: "x1", endedAt: T(1), code: "c1" },
                  { endedAt: T(2), code: "c2" },
                  { endedAt: T(3), code: "c3" },
                ],
              },
            },
          },
        ],
      }),
      activity(),
      OPTIONS,
    );

    const retrying = entries.filter((entry) => entry.event === "retrying");
    expect(retrying.map((entry) => entry.attemptId)).toEqual([
      "s:2",
      "s:3",
      "now",
    ]);
    const failed = entries.filter((entry) => entry.event === "failed");
    expect(failed.map((entry) => entry.attemptId)).toEqual([
      "x1",
      "s:2",
      "s:3",
    ]);
  });

  it("names the wait of a retry", () => {
    const withNext = buildRunTimeline(
      run({
        steps: [
          {
            id: "s",
            name: "S",
            status: "running",
            session: {
              startedAt: T(5),
              retry: {
                state: "waiting",
                reason: "rate",
                nextAttemptAt: T(8),
                attempts: [{ endedAt: T(4), code: "c" }],
              },
            },
          },
        ],
      }),
      activity(),
      OPTIONS,
    ).entries.find((entry) => entry.event === "waiting");
    expect(withNext).toMatchObject({
      at: T(4),
      reason: `rate; next attempt ${T(8)}`,
    });

    const withoutNext = buildRunTimeline(
      run({
        steps: [
          {
            id: "s",
            name: "S",
            status: "running",
            session: {
              retry: { state: "waiting", reason: "rate", attempts: [] },
            },
          },
        ],
      }),
      activity(),
      OPTIONS,
    ).entries.find((entry) => entry.event === "waiting");
    expect(withoutNext).toMatchObject({ at: T(0), reason: "rate" });
  });
});

describe("buildRunTimeline (continued)", () => {
  it("marks only the first waiting step as waiting for the workspace", () => {
    const { entries } = buildRunTimeline(
      run({
        isWaitingForWorkspace: true,
        workspaceWait: { reason: "other" },
        steps: [
          {
            id: "a",
            name: "A",
            status: "waiting",
            script: { startedAt: T(2) },
          },
          { id: "b", name: "B", status: "waiting" },
          { id: "c", name: "C", status: "waiting", isBlocked: true },
        ],
      }),
      activity(),
      OPTIONS,
    );

    const waiting = entries.filter((entry) => entry.event === "waiting");
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({
      stepId: "a",
      reason: "workspace_busy: other",
    });

    const reserved = buildRunTimeline(
      run({
        isWaitingForWorkspace: true,
        steps: [{ id: "a", name: "A", status: "waiting" }],
      }),
      activity(),
      OPTIONS,
    ).entries[0];
    expect(reserved?.reason).toBe("workspace_busy: reserved");
  });

  it("shows pause and resume", () => {
    const { entries } = buildRunTimeline(
      run({
        pauseBoundary: { pausedAt: T(1) },
        steps: [
          {
            id: "a",
            name: "A",
            status: "running",
            script: { startedAt: T(4) },
          },
          { id: "b", name: "B", status: "paused", script: { startedAt: T(0) } },
          { id: "c", name: "C", status: "paused" },
        ],
      }),
      activity(),
      OPTIONS,
    );

    expect(entries.find((entry) => entry.event === "resumed")).toMatchObject({
      stepId: "a",
      durationMs: 180_000,
      reason: "run_paused",
    });
    expect(entries.filter((entry) => entry.event === "paused")).toHaveLength(2);
  });

  it("pauses at the start time when the run has no boundary", () => {
    const { entries } = buildRunTimeline(
      run({
        steps: [
          { id: "b", name: "B", status: "paused", script: { startedAt: T(3) } },
        ],
      }),
      activity(),
      OPTIONS,
    );

    expect(entries.find((entry) => entry.event === "paused")?.at).toBe(T(3));
  });
});

describe("buildRunTimeline (continued)", () => {
  it("places loop members and drops the loop step itself", () => {
    const { entries } = buildRunTimeline(
      run({
        steps: [
          {
            id: "loop",
            name: "Loop",
            status: "running",
            script: { startedAt: T(1) },
          },
        ],
        loops: [
          {
            id: "loop",
            iterations: [
              {
                number: 2,
                nodes: [
                  {
                    id: "m",
                    name: "M",
                    status: "succeeded",
                    script: { startedAt: T(2), endedAt: T(3) },
                  },
                ],
              },
            ],
          },
        ],
      }),
      activity(),
      OPTIONS,
    );

    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      stepId: "m",
      loopId: "loop",
      iteration: 2,
    });
  });

  it("keeps the input order of entries with the same time", () => {
    const { entries } = buildRunTimeline(
      run({
        steps: [
          {
            id: "a",
            name: "A",
            status: "failed",
            error: "x",
            script: { startedAt: T(1), endedAt: T(2) },
          },
          {
            id: "b",
            name: "B",
            status: "failed",
            error: "x",
            script: { startedAt: T(1), endedAt: T(2) },
          },
        ],
      }),
      activity(),
      OPTIONS,
    );

    expect(entries.map((entry) => `${entry.stepId}:${entry.event}`)).toEqual([
      "a:started",
      "b:started",
      "a:failed",
      "b:failed",
    ]);
  });
});

const running = (extra: object = {}): object => ({
  id: "s",
  name: "S",
  status: "running",
  script: { startedAt: T(1), attemptId: "a1" },
  ...extra,
});

function stalledOf(
  steps: readonly object[],
  options: {
    status?: string;
    activityOverrides?: Parameters<typeof activity>[0];
  } = {},
): readonly object[] {
  return buildRunTimeline(
    run({ steps, ...(options.status ? { status: options.status } : {}) }),
    activity(options.activityOverrides),
    OPTIONS,
  ).stalled;
}

describe("buildRunTimeline stalled steps", () => {
  it("reports a silent running step by its newest sign of life", () => {
    expect(
      stalledOf([running()], {
        activityOverrides: { attemptLogs: ["a1", T(20)] },
      }),
    ).toEqual([
      {
        stepId: "s",
        attemptId: "a1",
        lastEventAt: T(20),
        stalledForMs: NOW - Date.parse(T(20)),
      },
    ]);
  });

  it("accepts a progress report as a sign of life", () => {
    expect(
      stalledOf([running()], {
        activityOverrides: { stepProgress: ["s", T(55)] },
      }),
    ).toEqual([]);
  });

  it("accepts a session activity as a sign of life", () => {
    expect(
      stalledOf([running({ session: { activity: { reportedAt: T(58) } } })], {
        activityOverrides: { attemptEvents: ["a1", T(2)] },
      }),
    ).toEqual([]);
  });

  it("ignores steps that are not running", () => {
    expect(stalledOf([running({ status: "waiting" })])).toEqual([]);
  });

  it.each(["failed", "paused"])("ignores a run that is %s", (status) => {
    expect(stalledOf([running()], { status })).toEqual([]);
  });

  it("ignores a step without any sign of life", () => {
    expect(stalledOf([{ id: "s", name: "S", status: "running" }])).toEqual([]);
  });
});

describe("buildRunTimeline unusual times", () => {
  it("leaves the duration open when the times run backwards", () => {
    const { entries } = buildRunTimeline(
      run({
        steps: [
          {
            id: "a",
            name: "A",
            status: "succeeded",
            script: { startedAt: T(5), endedAt: T(2) },
          },
        ],
      }),
      activity(),
      OPTIONS,
    );

    expect(
      entries.find((entry) => entry.event === "succeeded")?.durationMs,
    ).toBeNull();
  });

  it("pauses at the start of the run for a step without any time", () => {
    const { entries } = buildRunTimeline(
      run({ steps: [{ id: "c", name: "C", status: "paused" }] }),
      activity(),
      OPTIONS,
    );

    expect(entries[0]).toMatchObject({ event: "paused", at: T(0) });
  });
});
