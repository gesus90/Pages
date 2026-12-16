import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { ProjectAccessDeniedError } from "@/backend/error/ProjectErrors";

import {
  AgentPlanDashboardRunService,
  DASHBOARD_RUN_LIMIT,
} from "./AgentPlanDashboardRuns";
import {
  planStep,
  runOf,
  savedPlan,
  stepResult,
} from "./recovery/AgentPlanRecoveryTestFixture";

import type { AgentPlanDashboardRunRow } from "@/backend/database/repositories/agent/AgentPlanDashboardRunRepository";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { ReadableRun } from "./diagnosis/AgentPlanRunTeamReader";
import type { AgentPlanDashboardRunParts } from "./AgentPlanDashboardRuns";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

const SUMMARY = double({ id: "plan", name: "Plan", projectName: "Project" });

const SNAPSHOT = {
  plan: savedPlan({
    nodes: [
      { id: "start", type: "start", x: 0, y: 0 },
      planStep(),
      { id: "end", type: "end", x: 0, y: 0 },
    ],
    edges: [
      { from: "start", to: "step", fromPort: "flow-out", toPort: "flow-in" },
      { from: "step", to: "end", fromPort: "flow-out", toPort: "flow-in" },
    ],
  }),
  steps: [],
};

function rowOf(id: string, planId = "plan"): AgentPlanDashboardRunRow {
  return { id, planId, userId: "me", startedAt: "s", status: "running" };
}

function readableOf(run: Partial<AgentPlanRun>, hidden = false): ReadableRun {
  return {
    run: runOf({ userId: "me", ...run }),
    startedBy: double({ displayName: "Me" }),
    hiddenFields: [],
    hiddenSources: hidden ? [double({})] : [],
  };
}

interface Options {
  readonly summaries?: () => Promise<never>;
  readonly active?: readonly AgentPlanDashboardRunRow[];
  readonly ended?: readonly AgentPlanDashboardRunRow[];
  readonly runs?: Record<string, ReadableRun | Error>;
  readonly snapshot?: () => Promise<unknown>;
  readonly now?: () => number;
}

function fixture(options: Options = {}): {
  readonly service: AgentPlanDashboardRunService;
  readonly openEndsOf: ReturnType<
    typeof vi.fn<AgentPlanDashboardRunParts["rows"]["openEndsOf"]>
  >;
} {
  const openEndsOf = vi.fn<AgentPlanDashboardRunParts["rows"]["openEndsOf"]>(
    async () => options.ended ?? [],
  );
  const service = new AgentPlanDashboardRunService({
    dependencies: {
      access: double({
        summaries: options.summaries ?? (async () => [SUMMARY]),
      }),
      runs: double({
        snapshot: options.snapshot ?? (async () => SNAPSHOT),
      }),
    },
    plans: {
      readableRun: async (userId: string, runId: string) => {
        const found = options.runs?.[runId];
        if (!found || found instanceof Error) throw found;
        return found;
      },
    },
    rows: { activeOfPlans: async () => options.active ?? [], openEndsOf },
    now: options.now,
  });
  return { service, openEndsOf };
}

const EMPTY = { needsAttention: [], running: [] };

describe("visible plans", () => {
  it.each([
    new AgentError("plan_access_denied"),
    new ProjectAccessDeniedError(),
  ])("lists nothing when the plans are refused with %s", async (error) => {
    const { service, openEndsOf } = fixture({
      summaries: async () => {
        throw error;
      },
    });
    expect(await service.read("me")).toEqual(EMPTY);
    expect(openEndsOf).not.toHaveBeenCalled();
  });

  it("lists nothing without a plan and passes other failures on", async () => {
    const none = fixture({ summaries: async () => [] as never });
    expect(await none.service.read("me")).toEqual(EMPTY);
    const broken = fixture({
      summaries: async () => {
        throw new Error("storage");
      },
    });
    await expect(broken.service.read("me")).rejects.toThrow("storage");
  });

  it("asks only for ended runs of the last fourteen days", async () => {
    const { service, openEndsOf } = fixture({
      now: () => Date.parse("2026-01-15T00:00:00.000Z"),
    });
    await service.read("me");
    expect(openEndsOf).toHaveBeenCalledWith("me", ["plan"], {
      since: "2026-01-01T00:00:00.000Z",
      limit: DASHBOARD_RUN_LIMIT,
    });
  });
});

describe("running runs", () => {
  it("names the step and progress of a readable run", async () => {
    const { service } = fixture({
      active: [rowOf("run")],
      runs: {
        run: readableOf({
          status: "running",
          steps: [stepResult({ status: "running" })],
        }),
      },
    });
    const { running } = await service.read("me");
    expect(running).toEqual([
      expect.objectContaining({
        planName: "Plan",
        projectName: "Project",
        isOwn: true,
        startedByName: "Me",
        isWaitingForWorkspace: false,
        details: { stepName: "Step", completedSteps: 0, totalSteps: 1 },
      }),
    ]);
  });

  it("drops ended, unreadable and foreign-plan runs", async () => {
    const { service } = fixture({
      active: [rowOf("ended"), rowOf("lost"), rowOf("elsewhere", "other")],
      runs: {
        ended: readableOf({ status: "succeeded" }),
        lost: new AgentExecutionError("agent_not_found" as never),
      },
    });
    expect((await service.read("me")).running).toEqual([]);
  });

  it("passes a failed read of a run on", async () => {
    const { service } = fixture({
      active: [rowOf("run")],
      runs: { run: new Error("storage") },
    });
    await expect(service.read("me")).rejects.toThrow("storage");
  });

  it("leaves out details of hidden content and damaged snapshots", async () => {
    const running = { status: "running" } as const;
    const hidden = fixture({
      active: [rowOf("run")],
      runs: { run: readableOf(running, true) },
    });
    expect((await hidden.service.read("me")).running[0]?.details).toBeNull();
    for (const snapshot of [
      async () => ({}),
      async () => {
        throw new AgentError("plan_run_unavailable");
      },
    ]) {
      const damaged = fixture({
        active: [rowOf("run")],
        runs: { run: readableOf(running) },
        snapshot,
      });
      expect((await damaged.service.read("me")).running[0]?.details).toBeNull();
    }
    const broken = fixture({
      active: [rowOf("run")],
      runs: { run: readableOf(running) },
      snapshot: async () => {
        throw new Error("storage");
      },
    });
    await expect(broken.service.read("me")).rejects.toThrow("storage");
  });

  it("names the failed step, or none", async () => {
    const stages = { status: "pausing" } as const;
    const failed = fixture({
      active: [rowOf("run")],
      runs: {
        run: readableOf({
          ...stages,
          steps: [stepResult({ status: "failed" })],
        }),
      },
    });
    expect((await failed.service.read("me")).running[0]?.details).toMatchObject(
      { stepName: "Step" },
    );
    const idle = fixture({
      active: [rowOf("run")],
      runs: { run: readableOf(stages) },
    });
    expect((await idle.service.read("me")).running[0]?.details).toMatchObject({
      stepName: null,
    });
  });
});

describe("runs that need attention", () => {
  it("keeps the kinds that wait for their starter", async () => {
    const { service } = fixture({
      ended: [rowOf("failed"), rowOf("stopped"), rowOf("gone", "other")],
      runs: {
        failed: readableOf({ id: "failed" }),
        stopped: readableOf({ id: "stopped", stopRequested: true }),
      },
    });
    const { needsAttention } = await service.read("me");
    expect(needsAttention.map((run) => [run.runId, run.kind])).toEqual([
      ["failed", "failed"],
    ]);
  });
});
