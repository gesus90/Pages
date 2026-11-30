import { beforeEach, describe, expect, it, vi } from "vitest";

import { planReadiness } from "./branching/AgentPlanBranchEdges";
import { bindPlanBranchState } from "./branching/AgentPlanBranchPersistence";
import {
  canFinalize,
  canSchedule,
  countRunningPlanRequests,
  detachedStopRun,
  endedPlanRun,
  interruptedPlanRun,
  isRequestStep,
  isSuspendedPlanController,
  patchStep,
  readySteps,
  requestCancellation,
  suspendedOpenCodeSessions,
  updateBlocked,
} from "./AgentPlanRunState";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { ActivePlanRun } from "./AgentPlanRunState";

vi.mock("./AgentPlanGroupResults", () => ({
  withGroupResults: (run: unknown) => run,
}));
vi.mock("./branching/AgentPlanBranchPersistence", () => ({
  bindPlanBranchState: vi.fn(),
}));
vi.mock("./branching/AgentPlanBranchEdges", () => ({
  planReadiness: vi.fn(),
}));
vi.mock("./AgentPlanGraph", () => ({
  hasPlanPath: (
    edges: { from: string; to: string }[],
    from: string,
    to: string,
  ) => edges.some((edge) => edge.from === from && edge.to === to),
}));

type Parts = Record<string, unknown>;

function stepOf(id: string, status: string, parts: Parts = {}): Parts {
  return { id, status, ...parts };
}

function runOf(steps: Parts[], parts: Parts = {}): AgentPlanRun {
  return {
    id: "run",
    status: "running",
    stopRequested: false,
    steps,
    ...parts,
  } as unknown as AgentPlanRun;
}

function activeOf(view: AgentPlanRun, parts: Parts = {}): ActivePlanRun {
  return {
    view,
    snapshot: {
      plan: { nodes: [], edges: [] },
      steps: [],
      ...((parts.snapshot as object) ?? {}),
    },
    controllers: new Map(),
    executions: new Set(),
    dispatched: new Set(),
    groupCloseout: "closed",
    hasPersistenceFailure: false,
    ...parts,
    ...(parts.snapshot
      ? {
          snapshot: {
            plan: { nodes: [], edges: [] },
            steps: [],
            ...parts.snapshot,
          },
        }
      : {}),
  } as unknown as ActivePlanRun;
}

beforeEach(() => {
  vi.mocked(planReadiness).mockReset().mockReturnValue("ready");
  vi.mocked(bindPlanBranchState).mockReset();
});

describe("suspended sessions", () => {
  it("lists running OpenCode turns that are still pending", () => {
    const run = runOf([
      stepOf("a", "running", {
        session: { runner: "opencode", closeout: "pending", instanceId: "i" },
      }),
      stepOf("b", "running", {
        session: { runner: "opencode", closeout: "confirmed" },
      }),
      stepOf("c", "running", {
        session: { runner: "claude_code", closeout: "pending" },
      }),
      stepOf("d", "running"),
      stepOf("e", "succeeded", {
        session: { runner: "opencode", closeout: "pending" },
      }),
    ]);
    expect([...suspendedOpenCodeSessions(run)]).toEqual([["a", "i"]]);
  });

  it("recognizes suspended controllers directly and in loops", () => {
    const direct = activeOf(runOf([]), {
      suspended: new Map([["a", "i"]]),
      suspendedScripts: new Set(["b"]),
    });
    expect(isSuspendedPlanController(direct, "a")).toBe(true);
    expect(isSuspendedPlanController(direct, "b")).toBe(true);
    expect(isSuspendedPlanController(direct, "z")).toBe(false);
    const loopRun = runOf([], {
      loops: [
        { id: "other", iterations: [] },
        { id: "l1", iterations: [{ nodes: [stepOf("n1", "running")] }] },
        { id: "l2", iterations: [{ nodes: [stepOf("n2", "running")] }] },
        { id: "l3", iterations: [{ nodes: [stepOf("n3", "running")] }] },
      ],
    });
    const inLoop = activeOf(loopRun, {
      suspended: new Map([["n1", "i"]]),
      suspendedScripts: new Set(["n3"]),
    });
    expect(isSuspendedPlanController(inLoop, "l1")).toBe(true);
    expect(isSuspendedPlanController(inLoop, "l3")).toBe(true);
    expect(isSuspendedPlanController(inLoop, "l2")).toBe(false);
    expect(isSuspendedPlanController(inLoop, "missing")).toBe(false);
    expect(isSuspendedPlanController(activeOf(runOf([])), "x")).toBe(false);
    const bare = activeOf(
      runOf([], {
        loops: [{ id: "l", iterations: [{ nodes: [stepOf("n", "running")] }] }],
      }),
    );
    expect(isSuspendedPlanController(bare, "l")).toBe(false);
  });
});

describe("patchStep and requestCancellation", () => {
  it("patches a single step and rebinds the branch state", () => {
    const active = activeOf(
      runOf([stepOf("a", "waiting"), stepOf("b", "waiting")]),
    );
    patchStep(active, "a", { status: "running" });
    expect(active.view.steps.map((step) => step.status)).toEqual([
      "running",
      "waiting",
    ]);
    expect(bindPlanBranchState).toHaveBeenCalledWith(active);
  });

  it("cancels waiting and paused work and flags running work", () => {
    const retry = { state: "waiting", nextAttemptAt: "later" };
    const active = activeOf(
      runOf(
        [
          stepOf("a", "waiting"),
          stepOf("b", "paused", { session: { retry } }),
          stepOf("c", "paused", { session: {} }),
          stepOf("d", "running"),
          stepOf("e", "succeeded"),
        ],
        { isWaitingForWorkspace: true },
      ),
    );
    requestCancellation(active);
    const [a, b, c, d, e] = active.view.steps;
    expect(active.view).toMatchObject({
      status: "stopping",
      stopRequested: true,
    });
    expect(a).toMatchObject({
      status: "cancelled",
      cancellation: "not_started",
    });
    expect(b?.session?.retry).toMatchObject({
      state: "cancelled",
      nextAttemptAt: null,
    });
    expect(c?.status).toBe("cancelled");
    expect(d).toMatchObject({ status: "running", cancellation: "requested" });
    expect(e?.status).toBe("succeeded");
  });
});

describe("updateBlocked", () => {
  it("blocks waiting steps behind failed or cancelled dependencies", () => {
    const active = activeOf(
      runOf([
        stepOf("a", "failed", { failedStepId: "root" }),
        stepOf("b", "waiting"),
        stepOf("c", "cancelled"),
        stepOf("d", "paused"),
        stepOf("e", "waiting"),
        stepOf("f", "running"),
      ]),
      {
        snapshot: {
          plan: {
            nodes: [],
            edges: [
              { from: "a", to: "b" },
              { from: "c", to: "d" },
            ],
          },
        },
      },
    );
    updateBlocked(active);
    const steps = active.view.steps;
    expect(steps[1]).toMatchObject({
      isBlocked: true,
      error: "plan_dependency_failed",
      blockedByStepId: "root",
    });
    expect(steps[3]).toMatchObject({ isBlocked: true, blockedByStepId: "c" });
    expect(steps[4]?.isBlocked).toBeUndefined();
  });
});

describe("scheduling", () => {
  const nodes = [
    { id: "a", type: "agent" },
    { id: "b", type: "agent" },
    { id: "d", type: "decision" },
    { id: "m", type: "decision", mode: "model" },
  ];

  it("lists the ready frontier except boolean decisions", () => {
    vi.mocked(planReadiness).mockImplementation(
      (...args) => (args[2] === "b" ? "blocked" : "ready") as never,
    );
    const active = activeOf(
      runOf([
        stepOf("a", "waiting"),
        stepOf("b", "waiting"),
        stepOf("d", "waiting"),
        stepOf("m", "waiting"),
      ]),
      { snapshot: { plan: { nodes, edges: [] } } },
    );
    const ids = readySteps(active).map((node) => node.id);
    expect(ids).not.toContain("b");
    expect(ids).toContain("a");
    expect(ids).not.toContain("d");
    const blocked = activeOf(
      runOf([
        stepOf("a", "waiting", { isBlocked: true }),
        stepOf("b", "running"),
      ]),
      { snapshot: { plan: { nodes, edges: [] } } },
    );
    expect(readySteps(blocked)).toEqual([]);
  });
});

describe("scheduling (readiness and finalization)", () => {
  it("schedules only a clean running run", () => {
    expect(canSchedule(activeOf(runOf([])))).toBe(true);
    for (const parts of [
      { view: runOf([], { stopRequested: true }) },
      { isHandingOver: true },
      { view: runOf([], { status: "paused" }) },
      { view: runOf([], { controlError: "x" }) },
      { hasPersistenceFailure: true },
    ])
      expect(canSchedule(activeOf(parts.view ?? runOf([]), parts))).toBe(false);
  });

  it("finalizes only when everything is quiet", () => {
    const nodes = [{ id: "a", type: "agent" }];
    const quiet = (view: AgentPlanRun, parts: Parts = {}): ActivePlanRun =>
      activeOf(view, { snapshot: { plan: { nodes, edges: [] } }, ...parts });
    expect(canFinalize(quiet(runOf([stepOf("a", "succeeded")])))).toBe(true);
    expect(
      canFinalize(
        quiet(runOf([stepOf("a", "succeeded")]), {
          hasPersistenceFailure: true,
        }),
      ),
    ).toBe(false);
    expect(
      canFinalize(
        quiet(runOf([stepOf("a", "succeeded")]), {
          controllers: new Map([["a", new AbortController()]]),
        }),
      ),
    ).toBe(false);
    expect(
      canFinalize(
        quiet(runOf([stepOf("a", "succeeded")]), { groupCloseout: "open" }),
      ),
    ).toBe(false);
    const ready = quiet(runOf([stepOf("a", "waiting")]));
    expect(canFinalize(ready)).toBe(false);
    expect(
      canFinalize(
        quiet(runOf([stepOf("a", "waiting")]), { isInterrupted: true }),
      ),
    ).toBe(true);
    const pending = {
      branching: { pending: [{}] },
    };
    expect(canFinalize(quiet(runOf([stepOf("a", "succeeded")]), pending))).toBe(
      false,
    );
    expect(
      canFinalize(
        quiet(
          runOf([stepOf("a", "succeeded")], { stopRequested: true }),
          pending,
        ),
      ),
    ).toBe(true);
    expect(
      canFinalize(
        quiet(runOf([stepOf("a", "succeeded")], { status: "paused" })),
      ),
    ).toBe(false);
    expect(
      canFinalize(
        quiet(
          runOf([stepOf("a", "succeeded")], {
            status: "paused",
            stopRequested: true,
          }),
        ),
      ),
    ).toBe(true);
    expect(
      canFinalize(
        quiet(runOf([stepOf("a", "succeeded")], { status: "paused" }), {
          isInterrupted: true,
        }),
      ),
    ).toBe(true);
  });
});

describe("interrupted and detached runs", () => {
  it("fails interrupted nodes and re-queues unstarted ones", () => {
    const run = interruptedPlanRun(
      runOf(
        [
          stepOf("a", "running"),
          stepOf("b", "cancelled", { cancellation: "not_started" }),
          stepOf("c", "running", { script: {} }),
          stepOf("d", "succeeded"),
        ],
        {
          loops: [
            { id: "l", iterations: [{ nodes: [stepOf("n", "running")] }] },
          ],
        },
      ),
    );
    expect(run).toMatchObject({
      status: "failed",
      recovery: { state: "interrupted" },
    });
    expect(run.steps[0]).toMatchObject({
      status: "failed",
      error: "plan_interrupted",
    });
    expect(run.steps[1]).toMatchObject({ status: "waiting", error: null });
    expect(run.steps[2]?.error).toBe("plan_script_interrupted");
    expect(run.steps[3]?.status).toBe("succeeded");
    expect(run.loops?.[0]?.iterations[0]?.nodes[0]?.status).toBe("failed");
    expect(interruptedPlanRun(runOf([])).loops).toBeUndefined();
  });

  it("stops a detached run and settles it", () => {
    const run = detachedStopRun(
      runOf([
        stepOf("a", "waiting"),
        stepOf("b", "paused"),
        stepOf("c", "running", { execution: { target: { kind: "remote" } } }),
        stepOf("d", "succeeded"),
      ]),
    );
    expect(run.status).toBe("stopping");
    expect(run.steps[0]?.status).toBe("cancelled");
    expect(run.steps[2]).toMatchObject({
      status: "running",
      cancellation: "requested",
    });
    const local = detachedStopRun(
      runOf([
        stepOf("c", "running", { execution: { target: { kind: "local" } } }),
        stepOf("e", "running"),
      ]),
    );
    expect(local.status).toBe("cancelled");
    expect(local.steps[0]).toMatchObject({
      status: "failed",
      error: "plan_interrupted",
    });
    const done = detachedStopRun(runOf([stepOf("a", "waiting")]));
    expect(done.status).toBe("cancelled");
    const unconfirmed = detachedStopRun(
      runOf([stepOf("a", "succeeded", { session: { closeout: "pending" } })]),
    );
    expect(unconfirmed.status).toBe("failed");
  });
});

describe("request steps", () => {
  const snapshot = {
    remoteSteps: [{ step: { id: "r" } }],
    steps: [
      { step: { id: "api" }, provider: "openrouter" },
      { step: { id: "acp" }, provider: "claude_code" },
    ],
    plan: {
      nodes: [
        { id: "scr", type: "script" },
        { id: "git", type: "git_closeout" },
        { id: "acp", type: "agent" },
        { id: "other", type: "agent" },
      ],
      edges: [],
    },
  };

  it("counts local request agents and scripts but no remote steps", () => {
    const active = activeOf(runOf([]), { snapshot });
    expect(isRequestStep(active, "r")).toBe(false);
    expect(isRequestStep(active, "api")).toBe(false);
    expect(isRequestStep(active, "scr")).toBe(true);
    expect(isRequestStep(active, "git")).toBe(true);
    expect(isRequestStep(active, "acp")).toBe(false);
    expect(isRequestStep(active, "other")).toBe(false);
    const local = activeOf(runOf([]), {
      snapshot: {
        ...snapshot,
        remoteSteps: undefined,
        steps: [{ step: { id: "x" }, provider: "api" }],
      },
    });
    expect(isRequestStep(local, "x")).toBe(true);
  });

  it("sums the running requests of all runs", () => {
    const active = activeOf(runOf([]), {
      snapshot,
      controllers: new Map([
        ["scr", new AbortController()],
        ["acp", new AbortController()],
        ["git", new AbortController()],
      ]),
    });
    expect(countRunningPlanRequests([active, active])).toBe(4);
    expect(countRunningPlanRequests([])).toBe(0);
  });
});

describe("endedPlanRun", () => {
  it("keeps an existing end and stamps a missing one", () => {
    expect(
      endedPlanRun(runOf([], { endedAt: "kept" }), "failed"),
    ).toMatchObject({
      status: "failed",
      endedAt: "kept",
    });
    expect(endedPlanRun(runOf([]), "failed").endedAt).toBeTypeOf("string");
  });
});
