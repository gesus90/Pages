import { beforeEach, describe, expect, it, vi } from "vitest";

import { SerialQueue } from "@/backend/concurrency/SerialQueue";

import { createLoopHost } from "./AgentPlanLoopEngineHost";
import {
  iterationOf,
  loopRecord,
  nodeResult,
  planNode,
} from "./AgentPlanLoopTestFixture";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { ActivePlanRun } from "../AgentPlanRunState";
import type { LoopHostDependencies } from "./AgentPlanLoopEngineHost";

const mocks = vi.hoisted(() => ({
  logCaughtError: vi.fn(),
  wait: vi.fn(),
  canSchedule: vi.fn(),
  triggeredPlanStackView: vi.fn(),
  planStackResult: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logCaughtError,
}));
vi.mock("../AgentPlanPauseGate", () => ({
  planPauseGate: () => ({ wait: mocks.wait }),
}));
vi.mock("../AgentPlanRunState", () => ({ canSchedule: mocks.canSchedule }));
vi.mock("../stack/AgentPlanStackTrigger", () => ({
  triggeredPlanStackView: mocks.triggeredPlanStackView,
  planStackResult: mocks.planStackResult,
}));

function runOf(fields: Partial<AgentPlanRun> = {}): AgentPlanRun {
  return {
    id: "run-1",
    status: "running",
    stopRequested: false,
    steps: [],
    loops: [loopRecord(), loopRecord({ id: "loop-2" })],
    ...fields,
  } as unknown as AgentPlanRun;
}

function activeOf(
  view: AgentPlanRun,
  controllers: AbortController[] = [],
): ActivePlanRun {
  return {
    view,
    snapshot: { plan: { nodes: [planNode({ id: "stack-1", type: "stack" })] } },
    controllers: new Map(
      controllers.map((entry, index) => [`n${index}`, entry]),
    ),
    hasPersistenceFailure: false,
  } as unknown as ActivePlanRun;
}

function setup(
  view: AgentPlanRun = runOf(),
  controllers: AbortController[] = [],
): {
  active: ActivePlanRun;
  update: ReturnType<typeof vi.fn>;
  authorize: ReturnType<typeof vi.fn>;
  host: ReturnType<typeof createLoopHost>;
  signal: AbortSignal;
} {
  const active = activeOf(view, controllers);
  const update = vi.fn(async () => {});
  const authorize = vi.fn(async () => {});
  const signal = new AbortController().signal;
  const dependencies: LoopHostDependencies = {
    writes: new SerialQueue(),
    runs: { update },
    authorize,
  };
  return {
    active,
    update,
    authorize,
    signal,
    host: createLoopHost(active, signal, dependencies),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("createLoopHost reads", () => {
  it("exposes the run, snapshot, signal and loop lookup", () => {
    const { active, host, signal, authorize } = setup();
    expect(host.signal).toBe(signal);
    expect(host.run()).toBe(active.view);
    expect(host.snapshot()).toBe(active.snapshot);
    expect(host.authorize).toBe(authorize);
    expect(host.current("loop-2")?.id).toBe("loop-2");
    expect(host.current("gone")).toBeUndefined();
  });

  it("finds no loop in a run without loops", () => {
    const { host } = setup({ ...runOf(), loops: undefined });
    expect(host.current("loop-1")).toBeUndefined();
  });

  it("asks the engine whether work may start and waits on the pause gate", async () => {
    const { host, active } = setup();
    mocks.canSchedule.mockReturnValue(true);
    mocks.wait.mockResolvedValue(undefined);
    expect(host.canDispatch()).toBe(true);
    expect(mocks.canSchedule).toHaveBeenCalledWith(active);
    await host.waitUntilRunning?.();
    expect(mocks.wait).toHaveBeenCalledWith(host.signal);
  });

  it("is pausing for pausing and paused runs only", () => {
    const status = (value: AgentPlanRun["status"]): boolean =>
      setup(runOf({ status: value })).host.isPausing();
    expect(status("pausing")).toBe(true);
    expect(status("paused")).toBe(true);
    expect(status("running")).toBe(false);
  });
});

describe("createLoopHost update", () => {
  it("stores the changed loop with the run", async () => {
    const { active, host, update } = setup();
    const next = await host.update("loop-1", (record) => ({
      ...record,
      name: "Changed",
    }));
    expect(next.name).toBe("Changed");
    expect(active.view.loops?.map((entry) => entry.name)).toEqual([
      "Changed",
      "Loop",
    ]);
    expect(update).toHaveBeenCalledWith(active.view);
  });

  it("refuses a loop without recorded state", async () => {
    const { host } = setup();
    await expect(host.update("gone", (record) => record)).rejects.toThrow(
      "no recorded state",
    );
  });

  it("returns the record unchanged once a stop was requested", async () => {
    const { host, update, active } = setup(runOf({ stopRequested: true }));
    const change = vi.fn();
    const record = await host.update("loop-1", change);
    expect(record).toBe(active.view.loops?.[0]);
    expect(change).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("restores the view and stops all work when the write fails", async () => {
    const first = new AbortController();
    const second = new AbortController();
    const { host, active, update } = setup(runOf(), [first, second]);
    const before = active.view;
    const failure = new Error("write failed");
    update.mockRejectedValue(failure);
    await expect(
      host.update("loop-1", (record) => ({ ...record, name: "X" })),
    ).rejects.toBe(failure);
    expect(active.view).toBe(before);
    expect(active.hasPersistenceFailure).toBe(true);
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(true);
    expect(mocks.logCaughtError).toHaveBeenCalledWith(
      "AgentPlanLoopEngineHost",
      failure,
    );
  });
});

describe("createLoopHost triggerStack", () => {
  const target = { number: 1, stackId: "stack-1" };
  const handover = { handed: true };

  function arrange(view: AgentPlanRun): ReturnType<typeof setup> {
    const context = setup(view);
    mocks.triggeredPlanStackView.mockReturnValue({
      view: { ...view, steps: [nodeResult({ id: "triggered" })] },
      handover,
    });
    mocks.planStackResult.mockReturnValue({ status: "succeeded" });
    return context;
  }

  it("stores the handover and the iteration's stack node in one write", async () => {
    const view = runOf({
      loops: [
        loopRecord({
          iterations: [
            iterationOf(1, [nodeResult({ id: "stack-1", status: "waiting" })]),
          ],
        }),
      ],
    });
    const { host, active, update } = arrange(view);
    await expect(host.triggerStack("loop-1", target)).resolves.toBe(handover);
    expect(mocks.triggeredPlanStackView).toHaveBeenCalledWith(
      view,
      expect.objectContaining({ id: "stack-1" }),
      { loopId: "loop-1", iteration: 1 },
    );
    expect(active.view.steps.map((entry) => entry.id)).toEqual(["triggered"]);
    expect(active.view.loops?.[0]?.iterations[0]?.nodes[0]?.status).toBe(
      "succeeded",
    );
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("refuses an unknown loop or a node that is no stack", async () => {
    const { host } = arrange(runOf());
    await expect(host.triggerStack("gone", target)).rejects.toThrow(
      "no recorded state",
    );
    await expect(
      host.triggerStack("loop-1", { number: 1, stackId: "other" }),
    ).rejects.toThrow("no recorded state");
  });

  it("restores the view when the write fails", async () => {
    const view = runOf();
    const { host, active, update } = arrange(view);
    update.mockRejectedValue(new Error("write failed"));
    await expect(host.triggerStack("loop-1", target)).rejects.toThrow(
      "write failed",
    );
    expect(active.view).toBe(view);
  });
});
