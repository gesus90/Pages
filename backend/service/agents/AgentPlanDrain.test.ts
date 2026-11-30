import { beforeEach, expect, it, vi } from "vitest";

import { emptyAgentPlan } from "@/definition/AgentPlan";

import { completePlanDrain } from "./AgentPlanDrain";
import { readPlanSnapshot } from "./AgentPlanSnapshot";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { ActivePlanRun } from "./AgentPlanRunState";

vi.mock("./recovery/AgentPlanCheckpoint", () => ({
  createPlanCheckpoint: vi.fn(() => ({ version: 1 })),
}));

function result(
  id: string,
  status: AgentPlanStepResult["status"],
): AgentPlanStepResult {
  return {
    id,
    name: id,
    status,
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
  };
}

function active(options: {
  readonly status?: AgentPlanRun["status"];
  readonly nodeTypes: readonly string[];
  readonly steps: readonly AgentPlanStepResult[];
  readonly edges?: readonly { from: string; to: string }[];
  readonly controlError?: AgentPlanRun["controlError"];
}): ActivePlanRun {
  const snapshot = readPlanSnapshot({
    plan: {
      ...emptyAgentPlan(),
      id: "plan",
      nodes: options.nodeTypes.map((type, index) => ({
        id: `n${index}`,
        type,
      })),
      edges: options.edges ?? [],
    },
    steps: [],
  });
  return {
    groupCloseout: "open",
    hasPersistenceFailure: false,
    dispatched: new Set(),
    controllers: new Map(),
    executions: new Set(),
    snapshot,
    view: {
      id: "run",
      planId: "plan",
      planName: "Plan",
      planRevision: 1,
      userId: "user",
      startedAt: "2026-01-01T00:00:00Z",
      status: options.status ?? "pausing",
      stopRequested: false,
      controlError: options.controlError,
      steps: options.steps,
    },
  };
}

const update = vi.fn(async () => {});

beforeEach(() => {
  update.mockClear();
});

it("ignores runs that are not pausing, still executing or failed a control", async () => {
  const steps = [result("n0", "waiting")];
  await completePlanDrain(
    active({ status: "running", nodeTypes: ["end"], steps }),
    { update },
  );
  const busy = active({ nodeTypes: ["end"], steps });
  busy.controllers.set("n0", new AbortController());
  await completePlanDrain(busy, { update });
  await completePlanDrain(
    active({ nodeTypes: ["end"], steps, controlError: "plan_step_failed" }),
    { update },
  );
  expect(update).not.toHaveBeenCalled();
});

it("leaves the run alone when nothing remains or a non-end node remains", async () => {
  await completePlanDrain(
    active({ nodeTypes: ["end"], steps: [result("n0", "succeeded")] }),
    { update },
  );
  await completePlanDrain(
    active({
      nodeTypes: ["end", "agent"],
      steps: [result("n0", "waiting"), result("n1", "waiting")],
    }),
    { update },
  );
  expect(update).not.toHaveBeenCalled();
});

it("keeps an end that still waits on an unfinished predecessor", async () => {
  const run = active({
    nodeTypes: ["end", "end"],
    steps: [result("n0", "waiting"), result("n1", "waiting")],
    edges: [{ from: "n1", to: "n0" }],
  });
  await completePlanDrain(run, { update });
  expect(update).not.toHaveBeenCalled();
});

it("acknowledges every remaining ready end as succeeded", async () => {
  const run = active({
    nodeTypes: ["end", "end", "agent"],
    steps: [
      result("n0", "waiting"),
      result("n1", "waiting"),
      result("n2", "skipped"),
    ],
  });
  await completePlanDrain(run, { update });
  expect(update).toHaveBeenCalledTimes(2);
  expect(run.view.steps.map((step) => step.status)).toEqual([
    "succeeded",
    "succeeded",
    "skipped",
  ]);
});
