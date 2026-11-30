import { describe, expect, it } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { preparePlanContinuation } from "./AgentPlanContinuation";
import {
  loopIteration,
  loopRun,
  planScript,
  planStep,
  runOf,
  savedPlan,
  sessionRecord,
  stepResult,
  stepSnapshot,
} from "./recovery/AgentPlanRecoveryTestFixture";

import type {
  AgentPlan,
  AgentPlanNode,
  AgentPlanRun,
  AgentPlanStepResult,
} from "@/definition/AgentPlan";
import type { AgentPlanGroup } from "@/definition/AgentPlanGroup";
import type { AgentPlanLoop } from "@/definition/AgentPlanLoop";
import type {
  AgentPlanSnapshot,
  AgentPlanStepSnapshot,
} from "./AgentPlanSnapshot";

function plan(
  nodes: readonly AgentPlanNode[],
  overrides: Partial<AgentPlan> = {},
): AgentPlan {
  return savedPlan({ nodes, ...overrides });
}

function snapshot(
  base: AgentPlan,
  steps: readonly AgentPlanStepSnapshot[] = [],
  groups?: readonly AgentPlanGroup[],
): AgentPlanSnapshot {
  return { plan: base, steps, ...(groups ? { groups } : {}) };
}

function paused(
  completed: readonly string[] = [],
  overrides: Partial<AgentPlanRun> = {},
): AgentPlanRun {
  return runOf({
    status: "paused",
    pauseBoundary: {
      pausedAt: "2026-01-01T00:00:00Z",
      completedStepIds: completed,
      pendingStepIds: [],
      frontierStepIds: [],
    },
    ...overrides,
  });
}

function codeOf(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error: unknown) {
    return error instanceof AgentError ? error.code : "other";
  }
  return undefined;
}

function member(
  id: string,
  overrides: Partial<AgentPlanStepSnapshot> = {},
): AgentPlanStepSnapshot {
  return stepSnapshot({ step: planStep({ id }), name: id, ...overrides });
}

function group(id: string, stepIds: readonly string[]): AgentPlanGroup {
  return {
    id,
    type: "group",
    name: id,
    steps: stepIds.map((stepId) => planStep({ id: stepId })),
    parameters: [],
    bindings: {},
    x: 0,
    y: 0,
  };
}

function loopNode(id: string, name = "Loop"): AgentPlanLoop {
  return {
    id,
    type: "loop",
    name,
    steps: [planStep({ id: `${id}-member` })],
    edges: [],
    runs: 2,
    runsSource: "value",
    bindings: {},
    countMode: "max",
    sessionPolicy: "fresh",
    condition: null,
    x: 0,
    y: 0,
  };
}

const base = plan([]);

describe("completed groups", () => {
  it("keeps the members of a completed group", () => {
    const old = group("g", ["a"]);
    const run = paused(["g", "other"]);
    const previous = { ...snapshot(base), groups: [old, group("other", [])] };
    const same = { ...snapshot(base), groups: [old, group("other", [])] };
    expect(preparePlanContinuation(run, previous, same).run.status).toBe(
      "running",
    );
    expect(
      preparePlanContinuation(paused(["x"]), previous, snapshot(base)).run
        .status,
    ).toBe("running");
    expect(
      preparePlanContinuation(run, snapshot(base), snapshot(base)).run.status,
    ).toBe("running");
  });

  it("refuses a completed group that was removed or changed", () => {
    const previous = snapshot(base, [], [group("g", ["a"])]);
    for (const next of [
      snapshot(base),
      snapshot(base, [], [group("g", ["b"])]),
    ])
      expect(
        codeOf(() => preparePlanContinuation(paused(["g"]), previous, next)),
      ).toBe("plan_completed_changed");
  });
});

const groupPending = stepResult({
  id: "a",
  groupId: "g",
  session: sessionRecord({ closeout: "pending" }),
});
const groupPrevious = snapshot(base, [
  member("a", { groupId: "g" }),
  member("b", { groupId: "g" }),
  member("free"),
]);

describe("retained groups", () => {
  it("continues a started group while its session is open", () => {
    const next = snapshot(base, [
      member("a", { groupId: "g" }),
      member("b", { groupId: "g" }),
      member("free"),
      member("added"),
      member("added-group", { groupId: "h" }),
    ]);
    const run = paused(["a"], { steps: [groupPending] });
    expect(preparePlanContinuation(run, groupPrevious, next).run.status).toBe(
      "running",
    );
    const linked = stepResult({
      id: "other",
      session: sessionRecord({
        closeout: "pending",
        group: {
          groupId: "g",
          adapter: "codex_cli",
          role: "created",
          creatorStepId: "a",
          turn: 1,
          acpSessionId: null,
          nativeSessionId: null,
        },
      }),
    });
    expect(
      preparePlanContinuation(
        paused(["a"], { steps: [linked] }),
        groupPrevious,
        next,
      ).run.status,
    ).toBe("running");
  });

  it("detects a started group through a recorded group session", () => {
    const started = stepResult({
      id: "a",
      session: sessionRecord({
        group: {
          groupId: "g",
          adapter: "codex_cli",
          role: "created",
          creatorStepId: "a",
          turn: 1,
          acpSessionId: null,
          nativeSessionId: null,
        },
      }),
    });
    expect(
      codeOf(() =>
        preparePlanContinuation(
          paused([], { steps: [started] }),
          groupPrevious,
          groupPrevious,
        ),
      ),
    ).toBe("plan_group_session_lost");
  });
});

describe("retained groups, part 2", () => {
  it("refuses a started group whose session is gone or whose runtime changed", () => {
    expect(
      codeOf(() =>
        preparePlanContinuation(paused(["a"]), groupPrevious, groupPrevious),
      ),
    ).toBe("plan_group_session_lost");
    const changed = snapshot(base, [
      member("a", { groupId: "g" }),
      member("b", { groupId: "g", model: "other-model" }),
    ]);
    expect(
      codeOf(() =>
        preparePlanContinuation(
          paused(["a"], { steps: [groupPending] }),
          groupPrevious,
          changed,
        ),
      ),
    ).toBe("plan_context_changed");
  });

  it("refuses to move members between groups", () => {
    const moved = snapshot(base, [member("a"), member("b", { groupId: "g" })]);
    expect(
      codeOf(() =>
        preparePlanContinuation(paused(["a"]), groupPrevious, moved),
      ),
    ).toBe("plan_completed_changed");
    expect(
      codeOf(() =>
        preparePlanContinuation(
          paused(["a"], { steps: [groupPending] }),
          groupPrevious,
          snapshot(base, [member("a", { groupId: "g" }), member("b")]),
        ),
      ),
    ).toBe("plan_context_changed");
    const unstarted = snapshot(base, [member("free", { groupId: "g" })]);
    expect(
      preparePlanContinuation(paused(), groupPrevious, unstarted).run.status,
    ).toBe("running");
  });
});

describe("started loops", () => {
  const loop = loopNode("loop");
  const loopPlan = plan([loop]);
  const started = loopRun({ id: "loop" });

  function run(
    completed: readonly string[] = [],
    loops = [started],
  ): AgentPlanRun {
    return paused(completed, { loops });
  }

  it("skips loops that have not counted and keeps pending loops of the same shape", () => {
    const previous = snapshot(loopPlan, [member("m", { loopId: "loop" })]);
    expect(
      preparePlanContinuation(
        run([], [loopRun({ id: "loop", count: null })]),
        previous,
        snapshot(plan([loopNode("loop", "Renamed")])),
      ).run.status,
    ).toBe("running");
    const next = snapshot(loopPlan, [
      member("m", { loopId: "loop" }),
      member("new", { loopId: "loop" }),
    ]);
    expect(preparePlanContinuation(run(), previous, next).run.status).toBe(
      "running",
    );
  });

  it("refuses runtime changes of pending members and changed loops", () => {
    const previous = snapshot(loopPlan, [member("m", { loopId: "loop" })]);
    const changedMember = snapshot(loopPlan, [
      member("m", { loopId: "loop", model: "other" }),
    ]);
    expect(
      codeOf(() => preparePlanContinuation(run(), previous, changedMember)),
    ).toBe("plan_context_changed");
    const renamed = snapshot(plan([loopNode("loop", "Renamed")]));
    expect(
      codeOf(() => preparePlanContinuation(run(), previous, renamed)),
    ).toBe("plan_context_changed");
    expect(
      codeOf(() => preparePlanContinuation(run(), previous, snapshot(base))),
    ).toBe("plan_context_changed");
  });

  it("keeps completed loops only when loop and members are unchanged", () => {
    const previous = snapshot(loopPlan, [member("m", { loopId: "loop" })]);
    expect(
      preparePlanContinuation(run(["loop"]), previous, previous).run.status,
    ).toBe("running");
    expect(
      codeOf(() =>
        preparePlanContinuation(
          run(["loop"]),
          previous,
          snapshot(loopPlan, [member("m", { loopId: "loop", model: "x" })]),
        ),
      ),
    ).toBe("plan_context_changed");
  });
});

describe("retry routing", () => {
  const retrying = stepResult({
    id: "a",
    status: "failed",
    session: sessionRecord({
      retry: {
        state: "waiting",
        reason: "transient",
        nextAttemptAt: null,
        resetAt: null,
        attempts: [],
      },
    }),
  });
  const previous = snapshot(base, [member("a")]);

  it("keeps the routing of a retrying step", () => {
    const run = paused([], {
      steps: [
        retrying,
        stepResult({
          id: "ok",
          status: "succeeded",
          session: retrying.session,
        }),
        stepResult({ id: "plain", status: "failed" }),
      ],
    });
    expect(preparePlanContinuation(run, previous, previous).run.status).toBe(
      "running",
    );
  });

  it("refuses a different step, provider, connection, model or effort", () => {
    const run = paused([], { steps: [retrying] });
    const changes: readonly Partial<AgentPlanStepSnapshot>[] = [
      { provider: "claude_code" },
      { connectionId: "c" },
      { model: "other" },
      { reasoningEffort: "high" },
    ];
    for (const change of changes)
      expect(
        codeOf(() =>
          preparePlanContinuation(
            run,
            previous,
            snapshot(base, [member("a", change)]),
          ),
        ),
      ).toBe("plan_context_changed");
    expect(
      codeOf(() => preparePlanContinuation(run, previous, snapshot(base))),
    ).toBe("plan_context_changed");
    expect(
      codeOf(() => preparePlanContinuation(run, snapshot(base), previous)),
    ).toBe("plan_context_changed");
  });
});

function adoptedNodes(): readonly AgentPlanNode[] {
  return [
    planStep({ id: "kept" }),
    planStep({ id: "named" }),
    planStep({
      id: "configured",
      configuration: {
        name: "Pinned",
        revision: 1,
        modelProfileId: "",
        model: "m",
        provider: null,
        reasoningEffort: null,
        template: { markdown: "", parameters: [], directoryParameter: null },
      },
    }),
    planStep({ id: "bare" }),
    planScript({ id: "script", role: "closeout" }),
    {
      id: "closeout",
      type: "git_closeout",
      name: "Closeout",
      role: "closeout",
      checkCommand: "",
      timeoutSeconds: 1,
      bindings: {},
      x: 0,
      y: 0,
    },
    {
      id: "stack",
      type: "stack",
      name: "Stack",
      entries: [],
      x: 0,
      y: 0,
    },
    loopNode("loop"),
    { id: "decision", type: "decision", x: 0, y: 0 },
    { id: "variable", type: "variable", name: "v", x: 0, y: 0 },
  ];
}

function endedWithResults(): AgentPlanRun {
  return paused([], {
    continuation: { version: 2, planRevision: 3, adoptedAt: "then" },
    loops: [loopRun({ id: "loop" })],
    steps: [
      stepResult({ id: "kept", status: "succeeded" }),
      stepResult({
        id: "named",
        status: "failed",
        activation: 2,
        history: [],
        session: sessionRecord({
          retry: {
            state: "waiting",
            reason: "transient",
            nextAttemptAt: null,
            resetAt: null,
            attempts: [],
          },
        }),
        trigger: { kind: "event", sources: [], promptLength: 0 },
      }),
      stepResult({ id: "bare", status: "failed" }),
      stepResult({ id: "script", status: "failed" }),
    ],
  });
}

describe("resumed run", () => {
  it("adopts the saved plan and numbers the adoption", () => {
    const adopted = plan(adoptedNodes(), {
      revision: 4,
      edges: [
        { from: "stack", to: "kept", fromPort: "flow-out", toPort: "flow-in" },
      ],
    });
    const previousRun = endedWithResults();
    const result = preparePlanContinuation(
      previousRun,
      snapshot(adopted, [member("named")]),
      snapshot(adopted, [member("named", { name: "Named" })]),
    );
    expect(result.run.continuation).toMatchObject({
      version: 3,
      planRevision: 4,
    });
    expect(result.run.status).toBe("running");
    expect(result.run.pauseBoundary).toBeUndefined();
    const names = new Map(
      result.run.steps.map((step): [string, AgentPlanStepResult] => [
        step.id,
        step,
      ]),
    );
    expect(names.get("kept")?.status).toBe("succeeded");
    expect(names.get("named")).toMatchObject({
      name: "Named",
      status: "waiting",
    });
    expect(names.get("configured")?.name).toBe("Pinned");
    expect(names.get("bare")?.name).toBe("agent");
    expect(names.get("script")).toMatchObject({
      name: "Script",
      role: "closeout",
    });
    expect(names.get("closeout")?.name).toBe("Closeout");
    expect(names.get("stack")?.name).toBe("Stack");
    expect(names.get("decision")?.name).toBe("decision");
    expect(names.has("loop")).toBe(true);
    expect(result.run.loops).toHaveLength(1);
    expect(loopIteration().number).toBe(1);
  });

  it("starts without a continuation count and without loops", () => {
    const result = preparePlanContinuation(
      paused(),
      snapshot(base),
      snapshot(base),
    );
    expect(result.run.continuation?.version).toBe(1);
    expect(result.run.loops).toBeUndefined();
  });

  it("finds a loop of the adopted plan that the run did not know", () => {
    const adopted = plan([loopNode("fresh")]);
    const result = preparePlanContinuation(
      paused([], { loops: [] }),
      snapshot(base),
      snapshot(adopted),
    );
    expect(result.run.loops?.[0]?.id).toBe("fresh");
  });
});
