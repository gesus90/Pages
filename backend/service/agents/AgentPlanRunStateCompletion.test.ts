import { beforeEach, describe, expect, it, vi } from "vitest";

import { planReadiness } from "./branching/AgentPlanBranchEdges";
import { bindPlanBranchState } from "./branching/AgentPlanBranchPersistence";
import {
  finalPlanStatus,
  hasUnconfirmedCloseout,
  hasUnconfirmedRunCloseout,
  isCompletedPlanRun,
  isWorkDoneCloseoutOpen,
  settleDetachedRun,
  settlePlanPause,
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

describe("completion", () => {
  it("tells an unconfirmed closeout from every source", () => {
    const sources: Parts[] = [
      { remote: { closeout: "pending" } },
      { remote: { closeout: "failed" } },
      { session: { closeout: "pending" } },
      { session: { closeout: "failed" } },
      { script: { closeout: "pending" } },
      { script: { closeout: "failed" } },
    ];
    for (const source of sources)
      expect(
        hasUnconfirmedRunCloseout(runOf([stepOf("a", "succeeded", source)])),
      ).toBe(true);
    expect(hasUnconfirmedRunCloseout(runOf([stepOf("a", "succeeded")]))).toBe(
      false,
    );
    expect(
      hasUnconfirmedRunCloseout(
        runOf([], {
          loops: [{ id: "l", cleanup: "failed", sessions: [], iterations: [] }],
        }),
      ),
    ).toBe(true);
  });

  it("completes a run only when every part succeeded", () => {
    const ok = (parts: Parts = {}): Parts => stepOf("a", "succeeded", parts);
    expect(isCompletedPlanRun(runOf([ok()]))).toBe(true);
    expect(isCompletedPlanRun(runOf([]))).toBe(false);
    expect(isCompletedPlanRun(runOf([ok()], { stopRequested: true }))).toBe(
      false,
    );
    expect(isCompletedPlanRun(runOf([ok()], { controlError: "x" }))).toBe(
      false,
    );
    expect(
      isCompletedPlanRun(runOf([ok({ session: { closeout: "pending" } })])),
    ).toBe(false);
    expect(
      isCompletedPlanRun(
        runOf([ok()], { pauseBoundary: { pendingStepIds: ["a"] } }),
      ),
    ).toBe(false);
    expect(
      isCompletedPlanRun(
        runOf([ok()], { pauseBoundary: { pendingStepIds: [] } }),
      ),
    ).toBe(true);
    for (const bad of [
      { isBlocked: true },
      { error: "e" },
      { session: { resultCode: -1 } },
      { session: { acceptance: { verdict: "rejected" } } },
    ])
      expect(isCompletedPlanRun(runOf([ok(bad)]))).toBe(false);
    for (const good of [
      { session: { acceptance: { verdict: "accepted" } } },
      { session: { acceptance: { verdict: "rejected" } }, passed: false },
      { session: {} },
    ])
      expect(isCompletedPlanRun(runOf([ok(good)]))).toBe(true);
    expect(isCompletedPlanRun(runOf([stepOf("a", "skipped")]))).toBe(true);
    expect(isCompletedPlanRun(runOf([stepOf("a", "waiting")]))).toBe(false);
  });
});

describe("completion (loops)", () => {
  it("judges loops by their status, error, iterations and nodes", () => {
    const loop = (parts: Parts): Parts => ({
      id: "l",
      status: "succeeded",
      sessions: [],
      iterations: [{ status: "succeeded", nodes: [stepOf("n", "succeeded")] }],
      ...parts,
    });
    const completed = (parts: Parts): boolean =>
      isCompletedPlanRun(
        runOf([stepOf("a", "succeeded")], { loops: [loop(parts)] }),
      );
    expect(completed({})).toBe(true);
    expect(completed({ status: "skipped", iterations: [] })).toBe(true);
    expect(completed({ status: "running" })).toBe(false);
    expect(completed({ error: "e" })).toBe(false);
    expect(completed({ iterations: [{ status: "failed", nodes: [] }] })).toBe(
      false,
    );
    expect(
      completed({
        iterations: [{ status: "succeeded", error: "e", nodes: [] }],
      }),
    ).toBe(false);
    expect(
      completed({
        iterations: [{ status: "succeeded", nodes: [stepOf("n", "failed")] }],
      }),
    ).toBe(false);
  });
});

describe("completion (closeout work)", () => {
  it("recognizes a run whose only open work is a closeout step", () => {
    const done = stepOf("a", "succeeded");
    const closeout = stepOf("c", "failed", { role: "closeout" });
    expect(isWorkDoneCloseoutOpen(runOf([done, closeout]))).toBe(true);
    expect(isWorkDoneCloseoutOpen(runOf([done]))).toBe(false);
    expect(isWorkDoneCloseoutOpen(runOf([done, stepOf("x", "failed")]))).toBe(
      false,
    );
    expect(
      isWorkDoneCloseoutOpen(runOf([done, closeout], { stopRequested: true })),
    ).toBe(false);
    expect(
      isWorkDoneCloseoutOpen(runOf([done, closeout], { controlError: "e" })),
    ).toBe(false);
    expect(
      isWorkDoneCloseoutOpen(
        runOf([
          done,
          closeout,
          stepOf("u", "succeeded", { session: { closeout: "pending" } }),
        ]),
      ),
    ).toBe(false);
    expect(
      isWorkDoneCloseoutOpen(runOf([done, closeout, stepOf("w", "running")])),
    ).toBe(false);
  });

  it("lets steps wait behind the closeout directly or as a group", () => {
    const closeout = stepOf("c", "failed", { role: "closeout" });
    const behind = (parts: Parts): Parts =>
      stepOf("w", "waiting", { isBlocked: true, ...parts });
    expect(
      isWorkDoneCloseoutOpen(
        runOf([closeout, behind({ blockedByStepId: "c" })]),
      ),
    ).toBe(true);
    expect(
      isWorkDoneCloseoutOpen(
        runOf([closeout, behind({ blockedByStepId: "zz" })]),
      ),
    ).toBe(false);
    expect(
      isWorkDoneCloseoutOpen(runOf([closeout, stepOf("w", "waiting")])),
    ).toBe(false);
    expect(
      isWorkDoneCloseoutOpen(
        runOf([closeout, stepOf("w", "paused", { isBlocked: true })]),
      ),
    ).toBe(false);
    const group = behind({ id: "grp" });
    const member = behind({ id: "m", groupId: "grp", blockedByStepId: "c" });
    expect(isWorkDoneCloseoutOpen(runOf([closeout, group, member]))).toBe(true);
    const loose = behind({ id: "m", groupId: "grp", blockedByStepId: "no" });
    expect(isWorkDoneCloseoutOpen(runOf([closeout, group, loose]))).toBe(false);
  });

  it("lets loops settle or wait behind the closeout", () => {
    const closeout = stepOf("c", "failed", { role: "closeout" });
    const loop = { id: "l", status: "running", sessions: [], iterations: [] };
    const waiting = stepOf("l", "waiting", {
      isBlocked: true,
      blockedByStepId: "c",
    });
    expect(
      isWorkDoneCloseoutOpen(runOf([closeout, waiting], { loops: [loop] })),
    ).toBe(true);
    expect(
      isWorkDoneCloseoutOpen(
        runOf([closeout, stepOf("l", "succeeded")], { loops: [loop] }),
      ),
    ).toBe(false);
    expect(
      isWorkDoneCloseoutOpen(
        runOf([closeout], { loops: [{ ...loop, status: "skipped" }] }),
      ),
    ).toBe(true);
  });
});

describe("settleDetachedRun", () => {
  it("leaves a run with a running step alone", () => {
    const run = runOf([stepOf("a", "running")]);
    expect(settleDetachedRun(run)).toBe(run);
  });

  it("ends runs by their state", () => {
    const done = [stepOf("a", "succeeded")];
    expect(
      settleDetachedRun(
        runOf(done, { status: "stopping", stopRequested: true }),
      ).status,
    ).toBe("cancelled");
    for (const status of ["running", "pausing"])
      expect(
        settleDetachedRun(runOf(done, { status, recovery: {} })),
      ).toMatchObject({
        status: "succeeded",
        recovery: undefined,
      });
    const closeout = [
      stepOf("a", "succeeded"),
      stepOf("c", "failed", { role: "closeout" }),
    ];
    expect(
      settleDetachedRun(runOf(closeout, { status: "pausing" })).status,
    ).toBe("work_done_closeout_open");
    const failed = [stepOf("a", "failed")];
    for (const status of ["running", "stopping"])
      expect(
        settleDetachedRun(runOf(failed, { status })).recovery,
      ).toMatchObject({
        state: "interrupted",
      });
    expect(settleDetachedRun(runOf(failed, { status: "pausing" })).status).toBe(
      "pausing",
    );
    expect(settleDetachedRun(runOf(failed, { status: "paused" })).status).toBe(
      "paused",
    );
  });
});

describe("settlePlanPause", () => {
  const nodes = [
    { id: "a", type: "agent" },
    { id: "b", type: "agent" },
    { id: "g", type: "agent" },
  ];

  function pausing(
    steps: Parts[],
    parts: Parts & { view?: Parts } = {},
  ): ActivePlanRun {
    const { view, ...rest } = parts;
    return activeOf(runOf(steps, { status: "pausing", ...view }), {
      snapshot: { plan: { nodes, edges: [] }, groups: [{ id: "g" }] },
      ...rest,
    });
  }

  it("does nothing unless the run is pausing and quiet", () => {
    const running = activeOf(runOf([stepOf("a", "paused")]));
    settlePlanPause(running);
    expect(running.view.status).toBe("running");
    const busy = pausing([stepOf("a", "paused")], {
      controllers: new Map([["a", new AbortController()]]),
    });
    settlePlanPause(busy);
    expect(busy.view.status).toBe("pausing");
  });

  it("keeps pausing after a failure, a control error or without open work", () => {
    for (const active of [
      pausing([stepOf("a", "paused"), stepOf("f", "failed")]),
      pausing([
        stepOf("a", "paused"),
        stepOf("f", "waiting", { isBlocked: true }),
      ]),
      pausing([stepOf("a", "paused")], { view: { controlError: "x" } }),
      pausing([stepOf("a", "succeeded")]),
    ]) {
      settlePlanPause(active);
      expect(active.view.status).toBe("pausing");
    }
  });

  it("keeps pausing when nothing is ready to start again", () => {
    vi.mocked(planReadiness).mockReturnValue("blocked" as never);
    const active = pausing([stepOf("a", "paused")]);
    settlePlanPause(active);
    expect(active.view.status).toBe("pausing");
  });

  it("pauses at a boundary with the frontier of ready and running work", () => {
    const active = pausing(
      [
        stepOf("a", "paused"),
        stepOf("b", "running"),
        stepOf("g", "paused"),
        stepOf("done", "succeeded"),
      ],
      {
        suspended: new Map([["b", "i"]]),
        controllers: new Map([["b", new AbortController()]]),
      },
    );
    settlePlanPause(active);
    expect(active.view.status).toBe("paused");
    expect(active.view.pauseBoundary).toMatchObject({
      completedStepIds: ["done"],
      pendingStepIds: ["a", "b"],
      frontierStepIds: ["b", "a"],
    });
  });

  it("carries results on their way back to an agent", () => {
    const active = pausing([stepOf("a", "paused")], {
      branching: {
        pending: [{ targetId: "a" }, { targetId: "z" }, { targetId: "z" }],
      },
    });
    settlePlanPause(active);
    expect(active.view.pauseBoundary).toMatchObject({
      pendingStepIds: ["a", "z"],
      frontierStepIds: ["a", "z"],
    });
    const onlyReturning = pausing([stepOf("done", "succeeded")], {
      branching: { pending: [{ targetId: "z" }] },
    });
    settlePlanPause(onlyReturning);
    expect(onlyReturning.view.pauseBoundary?.pendingStepIds).toEqual(["z"]);
  });

  it("has no group ids without groups in the snapshot", () => {
    const active = activeOf(
      runOf([stepOf("a", "paused")], { status: "pausing" }),
      {
        snapshot: { plan: { nodes, edges: [] }, groups: undefined },
      },
    );
    settlePlanPause(active);
    expect(active.view.status).toBe("paused");
  });
});

describe("final status", () => {
  it("decides by stop, closeout, closeout work and failure", () => {
    const ok = [stepOf("a", "succeeded")];
    expect(
      finalPlanStatus(activeOf(runOf(ok, { stopRequested: true })), false),
    ).toBe("cancelled");
    const pending = activeOf(
      runOf([stepOf("a", "succeeded", { session: { closeout: "failed" } })]),
    );
    expect(hasUnconfirmedCloseout(pending)).toBe(true);
    expect(finalPlanStatus(pending, false)).toBe("failed");
    expect(
      finalPlanStatus(
        activeOf(
          runOf([
            stepOf("a", "succeeded"),
            stepOf("c", "failed", { role: "closeout" }),
          ]),
        ),
        true,
      ),
    ).toBe("work_done_closeout_open");
    expect(finalPlanStatus(activeOf(runOf(ok)), true)).toBe("failed");
    expect(
      finalPlanStatus(activeOf(runOf(ok, { controlError: "x" })), false),
    ).toBe("failed");
    expect(finalPlanStatus(activeOf(runOf(ok)), false)).toBe("succeeded");
  });
});
