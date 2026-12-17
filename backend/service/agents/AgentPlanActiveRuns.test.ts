import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import {
  activeStages,
  AgentPlanActiveRunService,
  describePlanRun,
} from "./AgentPlanActiveRuns";

import type { AgentPlan, AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanControl } from "@/definition/AgentPlanControl";
import type { PlanDependencies } from "./AgentPlanService";

const mocks = vi.hoisted(() => ({
  order: { current: [] as string[] },
  stages: { current: [] as string[][] },
  readRun: vi.fn(),
  structure: vi.fn(),
  snapshot: vi.fn(),
}));

vi.mock("@/definition/AgentPlanSequence", () => ({
  planFlowSequence: () => ({ order: mocks.order.current, gaps: [] }),
  planFlowStages: () => mocks.stages.current,
}));
vi.mock("./AgentPlanRunReader", () => ({
  readAuthorizedPlanRun: mocks.readRun,
}));
vi.mock("./AgentPlanRunStructure", () => ({
  planRunStructure: mocks.structure,
}));
vi.mock("./AgentPlanSnapshot", () => ({ readPlanSnapshot: mocks.snapshot }));

function planOf(nodes: readonly object[]): AgentPlan {
  return { nodes, edges: [] } as unknown as AgentPlan;
}

function run(id: string, status: AgentPlanRun["status"]): AgentPlanRun {
  return {
    id,
    planId: "plan-1",
    planRevision: 1,
    planName: "Plan",
    userId: "user-1",
    startedAt: "2026-01-01T00:00:00Z",
    status,
    stopRequested: false,
    steps: [],
  };
}

function control(runId: string, canResume: boolean): AgentPlanControl {
  return { runId, canResume } as unknown as AgentPlanControl;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.snapshot.mockReturnValue({ plan: planOf([]) });
  mocks.structure.mockReturnValue({ nodes: [] });
});

describe("activeStages", () => {
  it("numbers the work steps and leaves out everything a person does not wait for", () => {
    mocks.order.current = [
      "start",
      "a",
      "loop",
      "in",
      "out",
      "dec",
      "stack",
      "end",
      "empty",
    ];
    mocks.stages.current = [
      ["start"],
      ["a", "unknown", "unnumbered"],
      ["loop", "in", "out"],
      ["dec", "stack"],
      ["end"],
    ];
    const nodes = [
      { id: "start", type: "start" },
      { id: "a", type: "agent" },
      { id: "loop", type: "loop" },
      { id: "in", type: "jump", direction: "in" },
      { id: "out", type: "jump", direction: "out" },
      { id: "dec", type: "decision" },
      { id: "stack", type: "stack" },
      { id: "end", type: "end" },
      { id: "unnumbered", type: "agent" },
    ];
    expect(activeStages(planOf(nodes))).toEqual([
      [{ id: "a", number: 2, isLoop: false, isAgent: true }],
      [
        { id: "loop", number: 3, isLoop: true, isAgent: false },
        { id: "out", number: 5, isLoop: false, isAgent: false },
      ],
    ]);
  });
});

describe("describePlanRun", () => {
  const dependencies = {
    runs: { snapshot: vi.fn(async () => "stored") },
  } as unknown as Pick<PlanDependencies, "runs">;

  it("adds the structure and never asks the control of a running run", async () => {
    const readControl = vi.fn();
    const described = await describePlanRun(
      dependencies,
      run("r1", "running"),
      readControl,
    );
    expect(described).toMatchObject({
      stages: [],
      structure: { nodes: [] },
      canResume: false,
    });
    expect(mocks.snapshot).toHaveBeenCalledWith("stored");
    expect(readControl).not.toHaveBeenCalled();
  });

  it("lets a paused run resume only when its own control says so", async () => {
    const paused = run("r1", "paused");
    await expect(
      describePlanRun(dependencies, paused, async () => control("r1", true)),
    ).resolves.toMatchObject({ canResume: true });
    await expect(
      describePlanRun(dependencies, paused, async () => control("r1", false)),
    ).resolves.toMatchObject({ canResume: false });
    await expect(
      describePlanRun(dependencies, paused, async () => control("other", true)),
    ).resolves.toMatchObject({ canResume: false });
  });

  it("treats a lost right as no resume and passes other failures on", async () => {
    const paused = run("r1", "paused");
    await expect(
      describePlanRun(dependencies, paused, async () => {
        throw new AgentError("plan_access_denied");
      }),
    ).resolves.toMatchObject({ canResume: false });
    await expect(
      describePlanRun(dependencies, paused, async () => {
        throw new TypeError("broken");
      }),
    ).rejects.toThrow("broken");
  });
});

describe("AgentPlanActiveRunService", () => {
  function service(runs: readonly AgentPlanRun[]): {
    readonly service: AgentPlanActiveRunService;
    readonly controlOf: ReturnType<typeof vi.fn>;
  } {
    const controlOf = vi.fn(async () => control("r-paused", true));
    const dependencies = {
      runs: {
        active: vi.fn(async () => runs),
        snapshot: vi.fn(async () => "stored"),
      },
    } as unknown as PlanDependencies;
    return {
      service: new AgentPlanActiveRunService(dependencies, {
        control: controlOf,
      }),
      controlOf,
    };
  }

  it("lists the runs the person may still read and that are active", async () => {
    const paused = run("r-paused", "paused");
    mocks.readRun.mockImplementation(
      async (...call: [unknown, string, string]) => {
        const id = call[2];
        if (id === "r-denied") throw new AgentError("plan_access_denied");
        return id === "r-ended" ? run(id, "succeeded") : paused;
      },
    );
    const { service: active, controlOf } = service([
      run("r-denied", "running"),
      run("r-ended", "running"),
      paused,
    ]);
    const listed = await active.list("user-1");
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ run: paused, canResume: true });
    expect(controlOf).toHaveBeenCalledWith("user-1", "plan-1");
  });

  it("passes on a failure that is not a lost right", async () => {
    mocks.readRun.mockRejectedValue(new TypeError("broken"));
    await expect(
      service([run("r1", "running")]).service.list("user-1"),
    ).rejects.toThrow("broken");
  });
});
