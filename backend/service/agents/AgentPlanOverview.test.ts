import { beforeEach, describe, expect, it, vi } from "vitest";

import { activeStages, describePlanRun } from "./AgentPlanActiveRuns";
import { isPlanHistoryReadFailure } from "./AgentPlanControlAccess";
import {
  AgentPlanOverviewCache,
  AgentPlanOverviewService,
  PLAN_OVERVIEW_CHECK_MILLISECONDS,
  PLAN_OVERVIEW_MAXIMUM_EXPIRED_CHECKS,
  summarizePlanRun,
} from "./AgentPlanOverview";
import { planRunStateKey } from "./AgentPlanRunFingerprint";
import { readAuthorizedPlanRun } from "./AgentPlanRunReader";
import { failureReason } from "./AgentPlanRunTransitions";
import { readPlanSnapshot } from "./AgentPlanSnapshot";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

vi.mock("./AgentPlanActiveRuns", () => ({
  activeStages: vi.fn(),
  describePlanRun: vi.fn(),
}));
vi.mock("./AgentPlanControlAccess", () => ({
  isPlanHistoryReadFailure: vi.fn(),
}));
vi.mock("./AgentPlanRunFingerprint", () => ({ planRunStateKey: vi.fn() }));
vi.mock("./AgentPlanRunReader", () => ({ readAuthorizedPlanRun: vi.fn() }));
vi.mock("./AgentPlanRunTransitions", () => ({ failureReason: vi.fn() }));
vi.mock("./AgentPlanSnapshot", () => ({ readPlanSnapshot: vi.fn() }));

function step(id: string, status: string, name = id): object {
  return { id, status, name };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(planRunStateKey).mockReturnValue("key");
  vi.mocked(failureReason).mockReturnValue("reason");
  vi.mocked(activeStages).mockReturnValue(stubOf([]));
  vi.mocked(readPlanSnapshot).mockReturnValue(stubOf({ plan: "plan" }));
});

describe("AgentPlanOverviewCache", () => {
  const checked = { runId: "r", revision: 1, checkedAt: 1, run: null };

  it("binds a person and forgets other people's checks", () => {
    const cache = new AgentPlanOverviewCache();
    cache.bind("a");
    cache.set("p", checked);
    cache.bind("a");
    expect(cache.get("p")).toBe(checked);
    cache.bind("b");
    expect(cache.get("p")).toBeUndefined();
  });

  it("retains only plans that stay in the overview", () => {
    const cache = new AgentPlanOverviewCache();
    cache.set("p", checked);
    cache.set("q", checked);
    cache.retain(new Set(["p"]));
    expect(cache.get("p")).toBe(checked);
    expect(cache.get("q")).toBeUndefined();
  });
});

describe("summarizePlanRun", () => {
  it("counts planned steps and names running ones", () => {
    const run = {
      id: "run",
      status: "running",
      startedAt: "start",
      steps: [
        step("a", "succeeded"),
        step("b", "running", "B"),
        step("c", "skipped"),
        step("hidden", "succeeded"),
      ],
    };
    const stages = [
      [{ id: "a" }, { id: "missing" }],
      [{ id: "b", isAgent: true }, { id: "c" }],
    ];
    expect(summarizePlanRun(run as never, stages as never)).toEqual({
      id: "run",
      status: "running",
      runningSteps: ["B"],
      agent: "B",
      completedSteps: 1,
      totalSteps: 2,
      failure: null,
      startedAt: "start",
      at: "start",
      resumeKind: null,
      state: "key",
    });
  });

  it("describes a failed step, a failed run and a control error", () => {
    const failedStep = {
      id: "r",
      status: "running",
      startedAt: "s",
      steps: [step("a", "failed", "A")],
    };
    expect(summarizePlanRun(failedStep as never, []).failure).toEqual({
      code: "reason",
      stepName: "A",
    });
    const failedRun = {
      id: "r",
      status: "failed",
      startedAt: "s",
      endedAt: "e",
      steps: [],
    };
    const summary = summarizePlanRun(failedRun as never, []);
    expect(summary.failure).toEqual({ code: "reason", stepName: null });
    expect(summary.at).toBe("e");
    const controlError = {
      id: "r",
      status: "running",
      startedAt: "s",
      controlError: "x",
      steps: [],
    };
    expect(summarizePlanRun(controlError as never, []).failure).not.toBeNull();
  });
});

const summaries = [
  { id: "p1", name: "One", canEdit: true },
  { id: "p2", name: "Two", canEdit: false },
  { id: "p3", name: "Three", canEdit: false },
];

function serviceOf(
  latest: object[],
  now = 1_000,
): {
  service: AgentPlanOverviewService;
  snapshot: ReturnType<typeof vi.fn>;
  control: ReturnType<typeof vi.fn>;
  readableRun: ReturnType<typeof vi.fn>;
} {
  const snapshot = vi.fn().mockResolvedValue("snapshot");
  const control = vi.fn();
  const readableRun = vi.fn();
  return {
    snapshot,
    control,
    readableRun,
    service: new AgentPlanOverviewService(
      stubOf({
        access: { summaries: vi.fn().mockResolvedValue(summaries) },
        runs: { latestOwn: vi.fn().mockResolvedValue(latest), snapshot },
      }),
      stubOf({ control, readableRun }),
      () => now,
    ),
  };
}

const runOf = (id: string): object => ({
  id,
  status: "succeeded",
  startedAt: "s",
  steps: [],
});

describe("AgentPlanOverviewService", () => {
  it("uses the real clock by default", () => {
    expect(new AgentPlanOverviewService(stubOf({}), stubOf({}))).toBeInstanceOf(
      AgentPlanOverviewService,
    );
  });

  it("reads members, checks new runs and hides refused foreign plans", async () => {
    vi.mocked(readAuthorizedPlanRun).mockImplementation(async (...[, , id]) => {
      if (id === "r3") throw new Error("denied");
      return runOf(id) as never;
    });
    vi.mocked(isPlanHistoryReadFailure).mockReturnValue(true);
    const { service } = serviceOf([
      { id: "r2", planId: "p2", revision: 1 },
      { id: "r3", planId: "p3", revision: 1 },
    ]);
    const entries = await service.read("u", new AgentPlanOverviewCache());
    expect(entries.map((entry) => entry.planId)).toEqual(["p1", "p2"]);
    expect(entries[0]?.run).toBeNull();
    expect(entries[1]?.run?.id).toBe("r2");
  });

  it("checks written and expired runs, oldest first and limited", async () => {
    vi.mocked(readAuthorizedPlanRun).mockImplementation(
      async (...[, , id]) => runOf(id) as never,
    );
    const cache = new AgentPlanOverviewCache();
    const latest = [
      { id: "r1", planId: "p1", revision: 2 },
      { id: "r2", planId: "p2", revision: 1 },
      { id: "r3", planId: "p3", revision: 1 },
    ];
    const now = 1_000_000;
    const old = now - PLAN_OVERVIEW_CHECK_MILLISECONDS - 1;
    cache.bind("u");
    cache.set("p1", { runId: "r1", revision: 1, checkedAt: now, run: null });
    cache.set("p2", { runId: "r2", revision: 1, checkedAt: old, run: null });
    cache.set("p3", { runId: "r3", revision: 1, checkedAt: now, run: null });
    const { service, snapshot } = serviceOf(latest, now);
    await service.read("u", cache);
    expect(snapshot.mock.calls.map((call) => call[0])).toEqual(["r1", "r2"]);
    expect(PLAN_OVERVIEW_MAXIMUM_EXPIRED_CHECKS).toBeGreaterThan(0);
  });

  it("limits the expired checks of one read", async () => {
    vi.mocked(readAuthorizedPlanRun).mockImplementation(
      async (...[, , id]) => runOf(id) as never,
    );
    const many = Array.from(
      { length: PLAN_OVERVIEW_MAXIMUM_EXPIRED_CHECKS + 2 },
      (_, index) => ({ id: `p${index}`, name: "n", canEdit: true }),
    );
    const cache = new AgentPlanOverviewCache();
    cache.bind("u");
    const now = 10_000_000;
    for (const [index, plan] of many.entries())
      cache.set(plan.id, {
        runId: `r${index}`,
        revision: 1,
        checkedAt: now - PLAN_OVERVIEW_CHECK_MILLISECONDS - 100 + index,
        run: null,
      });
    const snapshot = vi.fn().mockResolvedValue("s");
    const service = new AgentPlanOverviewService(
      stubOf({
        access: { summaries: vi.fn().mockResolvedValue(many) },
        runs: {
          latestOwn: vi.fn().mockResolvedValue(
            many.map((plan, index) => ({
              id: `r${index}`,
              planId: plan.id,
              revision: 1,
            })),
          ),
          snapshot,
        },
      }),
      stubOf({}),
      () => now,
    );
    await service.read("u", cache);
    expect(snapshot).toHaveBeenCalledTimes(
      PLAN_OVERVIEW_MAXIMUM_EXPIRED_CHECKS,
    );
  });

  it("rethrows unexpected read errors", async () => {
    vi.mocked(readAuthorizedPlanRun).mockRejectedValue(new Error("boom"));
    vi.mocked(isPlanHistoryReadFailure).mockReturnValue(false);
    const { service } = serviceOf([{ id: "r1", planId: "p1", revision: 1 }]);
    await expect(
      service.read("u", new AgentPlanOverviewCache()),
    ).rejects.toThrow("boom");
  });
});

describe("AgentPlanOverviewService readPlan", () => {
  it("reports plans that left the overview", async () => {
    const { service } = serviceOf([{ id: "r3", planId: "p3", revision: 1 }]);
    expect(await service.readPlan("u", "unknown")).toEqual({ kind: "gone" });
    expect(await service.readPlan("u", "p2")).toEqual({ kind: "gone" });
  });

  it("reports an editable plan without a run", async () => {
    const { service } = serviceOf([]);
    expect(await service.readPlan("u", "p1")).toEqual({
      kind: "ok",
      run: null,
    });
  });

  it("hides a refused run unless the person edits the plan", async () => {
    vi.mocked(readAuthorizedPlanRun).mockRejectedValue(new Error("denied"));
    vi.mocked(isPlanHistoryReadFailure).mockReturnValue(true);
    const { service } = serviceOf([
      { id: "r1", planId: "p1", revision: 1 },
      { id: "r2", planId: "p2", revision: 1 },
    ]);
    expect(await service.readPlan("u", "p1")).toEqual({
      kind: "ok",
      run: null,
    });
    expect(await service.readPlan("u", "p2")).toEqual({ kind: "gone" });
  });

  it("describes the latest run with its revision", async () => {
    vi.mocked(readAuthorizedPlanRun).mockResolvedValue(runOf("r1") as never);
    vi.mocked(describePlanRun).mockImplementation(async (...[, , control]) => {
      await control?.("run-id");
      return stubOf({ described: true });
    });
    const { service, control } = serviceOf([
      { id: "r1", planId: "p1", revision: 4 },
    ]);
    expect(await service.readPlan("u", "p1")).toEqual({
      kind: "ok",
      run: { described: true, revision: 4 },
    });
    expect(control).toHaveBeenCalledWith("u", "run-id");
  });
});

describe("AgentPlanOverviewService readPlan of a given run", () => {
  const readable = (run: object, hiddenSources: string[] = []): object => ({
    run,
    hiddenSources,
  });

  it("reports a plan the person may not read", async () => {
    const { service, readableRun } = serviceOf([]);
    expect(await service.readPlan("u", "unknown", "r9")).toEqual({
      kind: "gone",
    });
    expect(readableRun).not.toHaveBeenCalled();
  });

  it("hides a run whose history the person may not read", async () => {
    vi.mocked(isPlanHistoryReadFailure).mockReturnValue(true);
    const { service, readableRun } = serviceOf([]);
    readableRun.mockRejectedValue(new Error("denied"));
    expect(await service.readPlan("u", "p1", "r9")).toEqual({ kind: "gone" });
  });

  it("rethrows an unexpected failure of the run read", async () => {
    vi.mocked(isPlanHistoryReadFailure).mockReturnValue(false);
    const { service, readableRun } = serviceOf([]);
    readableRun.mockRejectedValue(new Error("boom"));
    await expect(service.readPlan("u", "p1", "r9")).rejects.toThrow("boom");
  });

  it("keeps a run of another plan or with hidden sources closed", async () => {
    const { service, readableRun } = serviceOf([]);
    readableRun.mockResolvedValueOnce(
      readable({ id: "r9", planId: "other", userId: "u" }),
    );
    expect(await service.readPlan("u", "p1", "r9")).toEqual({ kind: "gone" });
    readableRun.mockResolvedValueOnce(
      readable({ id: "r9", planId: "p1", userId: "u" }, ["source"]),
    );
    expect(await service.readPlan("u", "p1", "r9")).toEqual({ kind: "gone" });
  });

  it("describes an own run with its control and a foreign run without", async () => {
    const controls: unknown[] = [];
    vi.mocked(describePlanRun).mockImplementation(async (...[, , control]) => {
      controls.push(control);
      await control?.("run-id");
      return stubOf({ described: true });
    });
    const { service, readableRun, control } = serviceOf([]);
    readableRun.mockResolvedValueOnce(
      readable({ id: "r9", planId: "p1", userId: "u" }),
    );
    expect(await service.readPlan("u", "p1", "r9")).toEqual({
      kind: "ok",
      run: { described: true },
    });
    expect(control).toHaveBeenCalledWith("u", "run-id");
    readableRun.mockResolvedValueOnce(
      readable({ id: "r8", planId: "p1", userId: "someone" }),
    );
    await service.readPlan("u", "p1", "r8");
    expect(controls[1]).toBeNull();
  });
});
