import { describe, expect, it } from "vitest";

import {
  PICA_MOBILE_MAXIMUM_PLAN_ROWS,
  PICA_MOBILE_MAXIMUM_PLAN_TEXT_LENGTH,
} from "@/definition/PicaMobileProtocol";

import {
  diffPlanRows,
  selectPlanRows,
  toPlanRow,
  truncatePlanText,
} from "./PicaMobilePlanRows";

import type { AgentPlanOverviewRun } from "@/backend/service/agents/AgentPlanOverview";
import type {
  PicaMobilePlanRow,
  PicaMobilePlanRowChange,
} from "@/definition/PicaMobileProtocol";

const LIMIT = PICA_MOBILE_MAXIMUM_PLAN_TEXT_LENGTH;
const NOW = Date.parse("2026-01-03T00:00:00.000Z");
const PROJECT = { projectId: "pr", projectName: "Project" };

function run(
  overrides: Partial<AgentPlanOverviewRun> = {},
): AgentPlanOverviewRun {
  return {
    id: "run-1",
    status: "running",
    runningSteps: [],
    agent: null,
    completedSteps: 1,
    totalSteps: 3,
    failure: null,
    startedAt: "2026-01-02T03:04:05.000Z",
    at: "2026-01-02T03:04:05.000Z",
    resumeKind: null,
    state: "s1",
    ...overrides,
  };
}

function row(
  id: string,
  overrides: Partial<PicaMobilePlanRow> = {},
): PicaMobilePlanRow {
  return { id, name: id, status: "idle", ...overrides };
}

describe("truncatePlanText", () => {
  it("keeps a short text", () => {
    expect(truncatePlanText("short")).toBe("short");
  });

  it("cuts a long text to the limit", () => {
    expect(truncatePlanText("a".repeat(LIMIT + 5))).toHaveLength(LIMIT);
  });

  it("never ends in half a surrogate pair", () => {
    const text = `${"a".repeat(LIMIT - 1)}\u{1F600}tail`;

    expect(truncatePlanText(text)).toBe("a".repeat(LIMIT - 1));
  });

  it("keeps a cut that ends in a complete character", () => {
    const text = `${"a".repeat(LIMIT - 2)}\u{1F600}tail`;

    expect(truncatePlanText(text)).toHaveLength(LIMIT);
  });
});

describe("toPlanRow", () => {
  it("maps a plan without a run to idle", () => {
    expect(
      toPlanRow(
        { planId: "p", name: "Plan", ...PROJECT, run: null },
        { withState: false },
        NOW,
      ),
    ).toEqual({ id: "p", name: "Plan", ...PROJECT, status: "idle" });
  });

  it("refuses a plan identifier beyond the protocol", () => {
    expect(
      toPlanRow(
        { planId: "p".repeat(LIMIT + 1), name: "Plan", ...PROJECT, run: null },
        { withState: false },
        NOW,
      ),
    ).toBeNull();
  });

  it("maps the minimal run without optional fields", () => {
    expect(
      toPlanRow(
        {
          planId: "p",
          name: "Plan",
          ...PROJECT,
          run: run({ at: "not a date", status: "succeeded" }),
        },
        { withState: false },
        NOW,
      ),
    ).toEqual({
      id: "p",
      name: "Plan",
      ...PROJECT,
      status: "completed",
      runId: "run-1",
      done: 1,
      total: 3,
      startedAt: "2026-01-02T03:04:05.000Z",
    });
  });

  it("maps steps, failure, time and state of a run", () => {
    const entry = {
      planId: "p",
      name: "n".repeat(LIMIT + 1),
      ...PROJECT,
      run: run({
        runningSteps: ["one", "two"],
        agent: "Ed",
        failure: { code: "boom", stepName: "x".repeat(LIMIT + 1) },
        resumeKind: "failed",
      }),
    };

    expect(toPlanRow(entry, { withState: true }, NOW)).toMatchObject({
      name: "n".repeat(LIMIT),
      step: "one, two",
      agent: "Ed",
      attention: "failed",
      error: { code: "boom", step: "x".repeat(LIMIT) },
      at: "2026-01-02T03:04:05.000Z",
      state: "s1",
    });
  });
});

describe("toPlanRow limits", () => {
  it("leaves out the project whose identifier exceeds the protocol", () => {
    expect(
      toPlanRow(
        {
          planId: "p",
          name: "Plan",
          projectId: "q".repeat(LIMIT + 1),
          projectName: "Project",
          run: null,
        },
        { withState: false },
        NOW,
      ),
    ).toEqual({ id: "p", name: "Plan", status: "idle" });
  });

  it("names no attention for a run that started before the window", () => {
    const mapped = toPlanRow(
      {
        planId: "p",
        name: "n",
        ...PROJECT,
        run: run({
          resumeKind: "failed",
          startedAt: "2020-01-01T00:00:00.000Z",
        }),
      },
      { withState: false },
      NOW,
    );

    expect(mapped).not.toHaveProperty("attention");
  });

  it("maps a failure without a step name", () => {
    const mapped = toPlanRow(
      {
        planId: "p",
        name: "n",
        ...PROJECT,
        run: run({ failure: { code: "boom", stepName: null } }),
      },
      { withState: false },
      NOW,
    );

    expect(mapped?.error).toEqual({ code: "boom", step: null });
  });
});

describe("selectPlanRows", () => {
  it("orders the classes and the rows within them", () => {
    const rows = [
      row("idle-b"),
      row("idle-a"),
      row("failed", { status: "failed" }),
      row("paused", { status: "paused" }),
      row("run", { status: "running" }),
      row("pausing", { status: "pausing" }),
      row("stopping", { status: "stopping" }),
      row("run-error", {
        status: "running",
        error: { code: "x", step: null },
      }),
    ];

    expect(selectPlanRows(rows).map((item) => item.id)).toEqual([
      "run-error",
      "pausing",
      "run",
      "stopping",
      "paused",
      "failed",
      "idle-a",
      "idle-b",
    ]);
  });

  it("puts the newest time first and rows without a time last", () => {
    const rows = [
      row("none-b"),
      row("old", { at: "2026-01-01T00:00:00.000Z" }),
      row("none-a"),
      row("new", { at: "2026-02-01T00:00:00.000Z" }),
    ];

    expect(selectPlanRows(rows).map((item) => item.id)).toEqual([
      "new",
      "old",
      "none-a",
      "none-b",
    ]);
  });

  it("falls back to the name and the identifier", () => {
    const rows = [
      row("2", { name: "same" }),
      row("1", { name: "same" }),
      row("3", { name: "other" }),
      row("1", { name: "same" }),
    ];

    expect(selectPlanRows(rows).map((item) => item.id)).toEqual([
      "3",
      "1",
      "1",
      "2",
    ]);
  });

  it("keeps at most the maximum number of rows", () => {
    const rows = Array.from(
      { length: PICA_MOBILE_MAXIMUM_PLAN_ROWS + 3 },
      (_, index) => row(`p${index}`),
    );

    expect(selectPlanRows(rows)).toHaveLength(PICA_MOBILE_MAXIMUM_PLAN_ROWS);
  });
});

describe("diffPlanRows", () => {
  it("returns new rows in full, changed fields and removed plans", () => {
    const before = row("a", {
      status: "running",
      step: "one",
      error: { code: "x", step: null },
    });
    const previous = new Map([
      ["a", before],
      ["b", row("b")],
      ["c", row("c")],
    ]);
    const next = [
      row("a", { status: "paused", error: { code: "x", step: null } }),
      row("c"),
      row("d"),
    ];

    const change = diffPlanRows(previous, next);

    expect(change.removed).toEqual(["b"]);
    expect(change.plans).toHaveLength(2);
    const changed: PicaMobilePlanRowChange | undefined = change.plans[0];
    expect(changed).toMatchObject({ id: "a", status: "paused", step: null });
    expect(changed?.error).toBeUndefined();
    expect(change.plans[1]).toEqual(row("d"));
  });
});
