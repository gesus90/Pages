import { describe, expect, it } from "vitest";

import {
  toDashboardRun,
  toPicaMobileFlowStatus,
  toPicaMobileNotificationRunStatus,
  toPicaMobileRunStatus,
} from "./PicaMobileRunMapping";

import type {
  AgentPlanActiveRun,
  AgentPlanActiveStep,
} from "@/backend/service/agents/AgentPlanActiveRuns";
import type { PicaMobileDashboardRun } from "@/definition/PicaMobileProtocol";
import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";

type RunStatus = AgentPlanRun["status"];

function result(
  id: string,
  status: string,
  extra: Record<string, unknown> = {},
): AgentPlanStepResult {
  return {
    id,
    name: `Name ${id}`,
    status,
    isBlocked: false,
    ...extra,
  } as unknown as AgentPlanStepResult;
}

function planned(
  id: string,
  number: number,
  isLoop = false,
): AgentPlanActiveStep {
  return { id, number, isLoop, isAgent: false };
}

function entry(
  steps: readonly AgentPlanStepResult[],
  stages: readonly (readonly AgentPlanActiveStep[])[],
  status: RunStatus = "running",
): AgentPlanActiveRun {
  return {
    run: {
      id: "run",
      planId: "plan",
      planName: "Plan",
      userId: "u1",
      status,
      steps,
    },
    stages,
    canResume: true,
  } as unknown as AgentPlanActiveRun;
}

describe("run status mapping", () => {
  it("names run states for the protocol", () => {
    expect(toPicaMobileRunStatus("succeeded")).toBe("completed");
    expect(toPicaMobileRunStatus("work_done_closeout_open")).toBe("failed");
    expect(toPicaMobileRunStatus("paused")).toBe("paused");
  });

  it("names run states for notifications", () => {
    expect(toPicaMobileNotificationRunStatus("work_done_closeout_open")).toBe(
      "failed",
    );
    expect(toPicaMobileNotificationRunStatus("succeeded")).toBe("succeeded");
  });

  it("names node states for the flow", () => {
    expect(toPicaMobileFlowStatus({ status: "skipped" })).toBe("skipped");
    expect(toPicaMobileFlowStatus({ status: "waiting", isBlocked: true })).toBe(
      "blocked",
    );
    expect(toPicaMobileFlowStatus({ status: "succeeded" })).toBe("completed");
    expect(toPicaMobileFlowStatus({ status: "failed", isBlocked: false })).toBe(
      "failed",
    );
  });
});

describe("toDashboardRun", () => {
  it("maps stages as step, parallel and loop", () => {
    const run = toDashboardRun(
      entry(
        [
          result("a", "succeeded"),
          result("b", "running"),
          result("c", "waiting", { isBlocked: true }),
          result("d", "running"),
        ],
        [
          [planned("a", 2)],
          [planned("b", 3), planned("c", 4)],
          [planned("d", 5, true)],
        ],
      ),
    );

    expect(run).toMatchObject({
      id: "run",
      planId: "plan",
      name: "Plan",
      startedByAccountId: "u1",
      status: "running",
      canResume: true,
    });
    expect(run.stages.map((stage) => stage.kind)).toEqual([
      "step",
      "parallel",
      "loop",
    ]);
    expect(run.stages[1]).toEqual({
      id: "stage-b",
      kind: "parallel",
      steps: [
        { id: "b", number: 3, name: "Name b", status: "running" },
        { id: "c", number: 4, name: "Name c", status: "blocked" },
      ],
    });
    expect(run).not.toHaveProperty("ticket");
  });

  it("leaves out skipped, missing and empty stages", () => {
    const run = toDashboardRun(
      entry(
        [result("a", "skipped"), result("b", "running")],
        [
          [planned("a", 2)],
          [planned("x", 3)],
          [planned("a", 2), planned("b", 3)],
        ],
      ),
    );

    expect(run.stages).toHaveLength(1);
    expect(run.stages[0]?.steps.map((step) => step.id)).toEqual(["b"]);
  });

  it("names the one ticket every step works on", () => {
    const withTickets = (...keys: string[][]): PicaMobileDashboardRun =>
      toDashboardRun(
        entry(
          keys.map((list, index) =>
            result(`s${index}`, "running", {
              progress: { tickets: list.map((key) => ({ key })) },
            }),
          ),
          [],
        ),
      );

    expect(withTickets(["T-1"], ["T-1"])).toMatchObject({ ticket: "T-1" });
    expect(withTickets(["T-1"], ["T-2"])).not.toHaveProperty("ticket");
    expect(
      toDashboardRun(
        entry(
          [result("a", "running", { progress: {} }), result("b", "running")],
          [],
        ),
      ),
    ).not.toHaveProperty("ticket");
  });
});
