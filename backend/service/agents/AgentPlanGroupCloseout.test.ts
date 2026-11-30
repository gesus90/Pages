import { beforeEach, expect, it, vi } from "vitest";

import { SerialQueue } from "@/backend/concurrency/SerialQueue";
import { emptyAgentPlan } from "@/definition/AgentPlan";

import { closeIdlePlanGroups } from "./AgentPlanGroupCloseout";
import { readPlanSnapshot } from "./AgentPlanSnapshot";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { ActivePlanRun } from "./AgentPlanRunState";

const mocks = vi.hoisted(() => ({
  readySteps: vi.fn(),
  canSchedule: vi.fn(),
  settlePlanRun: vi.fn(),
  hasPendingEvents: vi.fn(),
  logCaughtError: vi.fn(),
}));

vi.mock("./AgentPlanRunState", () => ({
  readySteps: mocks.readySteps,
  canSchedule: mocks.canSchedule,
}));
vi.mock("./AgentPlanRunSettle", () => ({ settlePlanRun: mocks.settlePlanRun }));
vi.mock("./branching/AgentPlanBranchSettle", () => ({
  hasPendingEvents: mocks.hasPendingEvents,
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logCaughtError,
}));

interface ActiveOptions {
  readonly status?: AgentPlanRun["status"];
  readonly stopRequested?: boolean;
  readonly isInterrupted?: boolean;
  readonly groups?: readonly object[];
  readonly nodes?: readonly object[];
  readonly edges?: readonly object[];
  readonly groupCloseout?: ActivePlanRun["groupCloseout"];
}

function activeRun(options: ActiveOptions = {}): ActivePlanRun {
  return {
    groupCloseout: options.groupCloseout ?? "open",
    hasPersistenceFailure: false,
    dispatched: new Set(),
    controllers: new Map(),
    executions: new Set(),
    isInterrupted: options.isInterrupted,
    snapshot: readPlanSnapshot({
      plan: {
        ...emptyAgentPlan(),
        id: "plan",
        nodes: options.nodes ?? [],
        edges: options.edges ?? [],
      },
      groups: options.groups,
      steps: [],
    }),
    view: {
      id: "run",
      planId: "plan",
      planName: "Plan",
      planRevision: 1,
      userId: "user",
      startedAt: "2026-01-01T00:00:00Z",
      status: options.status ?? "running",
      stopRequested: options.stopRequested ?? false,
      steps: [],
    },
  };
}

const update = vi.fn(async () => {});
const closeGroups = vi.fn(async () => {});

function close(runs: readonly ActivePlanRun[]): Promise<void> {
  return closeIdlePlanGroups(runs, {
    writes: new SerialQueue(),
    runs: { update },
    steps: { closeGroups },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readySteps.mockReturnValue([]);
  mocks.canSchedule.mockReturnValue(true);
  mocks.settlePlanRun.mockReturnValue(false);
  mocks.hasPendingEvents.mockReturnValue(false);
});

it("skips runs whose closeout already began", async () => {
  const run = activeRun({ groupCloseout: "closed" });
  await close([run]);
  expect(mocks.settlePlanRun).not.toHaveBeenCalled();
  expect(run.groupCloseout).toBe("closed");
});

it("closes the sessions of an idle run with groups and saves a settled result", async () => {
  mocks.settlePlanRun.mockReturnValue(true);
  const run = activeRun({ groups: [{ id: "g" }] });
  await close([run]);
  expect(update).toHaveBeenCalledWith(run.view);
  expect(closeGroups).toHaveBeenCalledWith("run");
  expect(run.groupCloseout).toBe("closed");
});

it("closes sessions of runs with loops or event ports but not of plain runs", async () => {
  const loop = activeRun({ nodes: [{ id: "l", type: "loop" }] });
  const event = activeRun({
    edges: [{ from: "a", to: "b", toPort: "event-in" }],
  });
  const plain = activeRun({ groups: [] });
  await close([loop, event, plain]);
  expect(closeGroups).toHaveBeenCalledTimes(2);
  expect(plain.groupCloseout).toBe("closed");
});

it("leaves busy runs open", async () => {
  const running = activeRun({ groups: [{ id: "g" }] });
  running.controllers.set("n", new AbortController());
  const ready = activeRun({ groups: [{ id: "g" }] });
  const events = activeRun({ groups: [{ id: "g" }] });
  const paused = activeRun({ groups: [{ id: "g" }], status: "paused" });
  mocks.readySteps.mockImplementation((entry: ActivePlanRun) =>
    entry === ready ? ["step"] : [],
  );
  mocks.hasPendingEvents.mockImplementation(
    (entry: ActivePlanRun) => entry === events,
  );
  await close([running, ready, events, paused]);
  expect(closeGroups).not.toHaveBeenCalled();
  expect(
    [running, ready, events, paused].map((entry) => entry.groupCloseout),
  ).toEqual(["open", "open", "open", "open"]);
});

it("treats interrupted, unschedulable and stopped runs as idle", async () => {
  const interrupted = activeRun({
    groups: [{ id: "g" }],
    isInterrupted: true,
    status: "paused",
  });
  const unschedulable = activeRun({ groups: [{ id: "g" }] });
  const stopped = activeRun({
    groups: [{ id: "g" }],
    status: "paused",
    stopRequested: true,
  });
  mocks.readySteps.mockImplementation((entry: ActivePlanRun) =>
    entry === interrupted ? ["step"] : [],
  );
  mocks.hasPendingEvents.mockImplementation(
    (entry: ActivePlanRun) => entry === unschedulable,
  );
  mocks.canSchedule.mockImplementation(
    (entry: ActivePlanRun) => entry !== unschedulable,
  );
  await close([interrupted, unschedulable, stopped]);
  expect(closeGroups).toHaveBeenCalledTimes(3);
  expect(interrupted.groupCloseout).toBe("closed");
  expect(unschedulable.groupCloseout).toBe("closed");
  expect(stopped.groupCloseout).toBe("closed");
});

it("logs a failing closeout and still marks the run closed", async () => {
  const failure = new Error("close failed");
  closeGroups.mockRejectedValueOnce(failure);
  const run = activeRun({ groups: [{ id: "g" }] });
  await close([run]);
  expect(mocks.logCaughtError).toHaveBeenCalledWith(
    "AgentPlanRunEngine",
    failure,
  );
  expect(run.groupCloseout).toBe("closed");
});
