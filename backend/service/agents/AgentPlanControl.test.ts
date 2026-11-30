import { describe, expect, it } from "vitest";

import { emptyAgentPlan } from "@/definition/AgentPlan";

import {
  isEndedResumable,
  planControl,
  planResumeKind,
} from "./AgentPlanControl";

import type {
  AgentPlanRun,
  AgentPlanStepResult,
  AgentPlanView,
} from "@/definition/AgentPlan";
import type { AgentPlanRightsView } from "@/definition/AgentPlanTeam";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";

const OWNER = "owner";
const CONTEXT = { userId: OWNER, hasReservation: false };

function rights(
  overrides: Partial<AgentPlanRightsView> = {},
): AgentPlanRightsView {
  return {
    canRead: true,
    canEdit: true,
    canRun: true,
    canManageTeams: false,
    canChangeOwner: false,
    canDelete: false,
    isAdministrator: false,
    isAdminAccess: false,
    ...overrides,
  };
}

function planFixture(overrides: Partial<AgentPlanView> = {}): AgentPlanView {
  return {
    ...emptyAgentPlan(),
    id: "plan",
    ownerId: OWNER,
    projectId: "project",
    revision: 2,
    canEdit: true,
    projectName: "Project",
    github: null,
    nodes: [
      {
        id: "node",
        type: "agent",
        x: 0,
        y: 0,
        agentId: "agent",
        personalAgentId: null,
        instruction: "",
        bindings: {},
      },
    ],
    ...overrides,
  };
}

function stepOf(
  overrides: Partial<AgentPlanStepResult> = {},
): AgentPlanStepResult {
  return {
    id: "node",
    name: "Node",
    status: "failed",
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
    ...overrides,
  };
}

function codexSession(): AgentPlanSessionRecord {
  return {
    runner: "codex_cli",
    mode: "one_shot",
    instanceId: "instance",
    sessionId: null,
    processId: null,
    startedAt: null,
    turnEndedAt: null,
    endedAt: null,
    exit: null,
    closeout: "pending",
    leftoverProcesses: null,
    resultCode: null,
    requested: {
      runner: "codex_cli",
      connectionId: "connection",
      connectionName: "Connection",
      model: "model",
      reasoningEffort: null,
      options: null,
      unattended: "none",
      mcp: false,
      directory: null,
    },
    effective: null,
    definition: null,
    contract: null,
    acceptance: null,
    events: [],
  };
}

function runFixture(overrides: Partial<AgentPlanRun> = {}): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    planName: "Plan",
    planRevision: 1,
    userId: OWNER,
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "failed",
    stopRequested: false,
    steps: [],
    ...overrides,
  };
}

const pausedBoundary = {
  pausedAt: "2026-01-01T00:00:01.000Z",
  completedStepIds: [],
  pendingStepIds: ["node"],
  frontierStepIds: ["node"],
};

describe("planResumeKind", () => {
  it.each([
    {
      name: "a paused run",
      run: runFixture({ status: "paused" }),
      kind: "paused",
    },
    {
      name: "an open closeout",
      run: runFixture({ status: "work_done_closeout_open" }),
      kind: "closeout_open",
    },
    {
      name: "a stopped run",
      run: runFixture({ stopRequested: true }),
      kind: "stopped",
    },
    {
      name: "an interrupted run",
      run: runFixture({
        recovery: { state: "interrupted", requiresReconciliation: false },
      }),
      kind: "interrupted",
    },
    {
      name: "a recoverable run",
      run: runFixture({
        recovery: { state: "recoverable", requiresReconciliation: false },
      }),
      kind: "failed",
    },
    {
      name: "a step blocked by the business",
      run: runFixture({
        steps: [
          stepOf({
            failureStop: {
              failureClass: "harm",
              attempts: 1,
              maximumAttempts: 1,
              totalAttempts: 1,
            },
          }),
        ],
      }),
      kind: "blocked",
    },
    {
      name: "a step that failed for another class",
      run: runFixture({
        steps: [
          stepOf({
            failureStop: {
              failureClass: "form",
              attempts: 1,
              maximumAttempts: 3,
              totalAttempts: 1,
            },
          }),
          stepOf({ id: "other", status: "succeeded" }),
        ],
      }),
      kind: "failed",
    },
    {
      name: "a step that failed without a stop",
      run: runFixture({ steps: [stepOf()] }),
      kind: "failed",
    },
  ])("names $name", ({ run, kind }) => {
    expect(planResumeKind(run)).toBe(kind);
  });

  it.each([
    { name: "a running run", run: runFixture({ status: "running" }) },
    { name: "a succeeded run", run: runFixture({ status: "succeeded" }) },
    {
      name: "a failed Codex run",
      run: runFixture({
        steps: [stepOf({ session: codexSession() })],
      }),
    },
  ])("offers nothing for $name", ({ run }) => {
    expect(planResumeKind(run)).toBeNull();
  });
});

describe("isEndedResumable", () => {
  it.each([
    { run: runFixture(), expected: true },
    { run: runFixture({ status: "work_done_closeout_open" }), expected: true },
    { run: runFixture({ status: "paused" }), expected: false },
    { run: runFixture({ stopRequested: true }), expected: false },
    {
      run: runFixture({ steps: [stepOf({ session: codexSession() })] }),
      expected: false,
    },
  ])("is $expected for $run.status", ({ run, expected }) => {
    expect(isEndedResumable(run)).toBe(expected);
  });
});

describe("planControl without a run", () => {
  it("offers to play a plan the person may run and edit", () => {
    expect(planControl(planFixture(), null, CONTEXT)).toEqual({
      runId: null,
      status: "idle",
      canPlay: true,
      canEdit: true,
      canPause: false,
      canResume: false,
      canStop: false,
      issue: null,
      planRevision: null,
      continuationVersion: 0,
      frontierStepIds: [],
    });
  });

  it("follows the run right apart from the edit right", () => {
    const control = planControl(
      planFixture({ rights: rights({ canRun: false }) }),
      null,
      CONTEXT,
    );
    expect(control.canPlay).toBe(false);
    expect(control.canEdit).toBe(true);
  });
});

describe("planControl for the executor", () => {
  it("lets the executor continue a paused run", () => {
    const control = planControl(
      planFixture(),
      runFixture({
        status: "paused",
        pauseBoundary: pausedBoundary,
        continuation: {
          version: 4,
          planRevision: 2,
          adoptedAt: "2026-01-01T00:00:02.000Z",
        },
      }),
      CONTEXT,
    );
    expect(control).toMatchObject({
      runId: "run",
      status: "paused",
      planRevision: 2,
      continuationVersion: 4,
      frontierStepIds: ["node"],
      canPlay: false,
      canRestart: false,
      canPause: false,
      canResume: true,
      canStop: true,
      resumeAction: "paused",
      resumeKind: "paused",
      issue: null,
    });
  });

  it("falls back to the revision of the run without a continuation", () => {
    const control = planControl(
      planFixture(),
      runFixture({ status: "running" }),
      CONTEXT,
    );
    expect(control).toMatchObject({
      planRevision: 1,
      continuationVersion: 0,
      frontierStepIds: [],
      canPause: true,
      canResume: false,
      canStop: true,
    });
  });

  it("does not pause a run that is stopping", () => {
    const control = planControl(
      planFixture(),
      runFixture({ status: "running", stopRequested: true }),
      CONTEXT,
    );
    expect(control.canPause).toBe(false);
  });

  it.each([
    {
      name: "without a pause boundary",
      run: runFixture({ status: "paused" }),
      issue: "plan_run_unavailable",
    },
    {
      name: "whose frontier node was deleted",
      run: runFixture({
        status: "paused",
        pauseBoundary: { ...pausedBoundary, frontierStepIds: ["deleted"] },
      }),
      issue: "plan_continuation_deleted",
    },
  ])("blocks a paused run $name", ({ run, issue }) => {
    const control = planControl(planFixture(), run, CONTEXT);
    expect(control.issue).toBe(issue);
    expect(control.canResume).toBe(false);
  });

  it("does not continue a paused run whose stop was requested", () => {
    const control = planControl(
      planFixture(),
      runFixture({
        status: "paused",
        pauseBoundary: pausedBoundary,
        stopRequested: true,
      }),
      CONTEXT,
    );
    expect(control.canResume).toBe(false);
  });

  it("restarts and recovers an ended run", () => {
    const control = planControl(planFixture(), runFixture(), CONTEXT);
    expect(control).toMatchObject({
      canPlay: true,
      canRestart: true,
      resumeAction: "recovery",
      resumeKind: "failed",
      canStop: false,
      canResume: false,
    });
  });
});

describe("planControl issues of the executor", () => {
  it("names a wait for the workspace first", () => {
    const control = planControl(
      planFixture(),
      runFixture({
        status: "running",
        isWaitingForWorkspace: true,
        workspaceWaitingSince: "2026-01-01T00:00:03.000Z",
        workspaceWait: {
          resource: "/work",
          reason: "writer",
          runId: null,
          jobId: null,
          attemptId: null,
        },
        waitReason: "capacity",
        controlError: "plan_step_failed",
      }),
      CONTEXT,
    );
    expect(control).toMatchObject({
      issue: "plan_workspace_waiting",
      isWaitingForWorkspace: true,
      workspaceWaitingSince: "2026-01-01T00:00:03.000Z",
      workspaceWait: { resource: "/work" },
      waitReason: "capacity",
    });
  });

  it("names a wait for the workspace without its start", () => {
    const control = planControl(
      planFixture(),
      runFixture({ status: "running", isWaitingForWorkspace: true }),
      CONTEXT,
    );
    expect(control.isWaitingForWorkspace).toBe(true);
    expect(control).not.toHaveProperty("workspaceWaitingSince");
  });

  it("names the control error", () => {
    const control = planControl(
      planFixture(),
      runFixture({ controlError: "plan_stop_unconfirmed" }),
      CONTEXT,
    );
    expect(control.issue).toBe("plan_stop_unconfirmed");
  });

  it("names the error of the failed step", () => {
    const control = planControl(
      planFixture(),
      runFixture({
        steps: [stepOf({ status: "succeeded" }), stepOf({ error: "boom" })],
      }),
      CONTEXT,
    );
    expect(control.issue).toBe("boom");
  });

  it.each([
    { name: "a failed step without an error", steps: [stepOf()] },
    { name: "no failed step", steps: [] },
  ])(
    "names a failed closeout for $name when a reservation remains",
    ({ steps }) => {
      const control = planControl(planFixture(), runFixture({ steps }), {
        userId: OWNER,
        hasReservation: true,
      });
      expect(control.issue).toBe("plan_closeout_failed");
    },
  );

  it("names nothing for a reservation of an active run", () => {
    const control = planControl(
      planFixture(),
      runFixture({ status: "running" }),
      { userId: OWNER, hasReservation: true },
    );
    expect(control.issue).toBeNull();
  });
});

describe("planControl for Codex runs", () => {
  const codexSteps = [stepOf({ status: "running", session: codexSession() })];

  it.each([
    { status: "running" as const, canStop: true },
    { status: "pausing" as const, canStop: true },
    { status: "paused" as const, canStop: true },
    { status: "stopping" as const, canStop: false },
    { status: "failed" as const, canStop: false },
  ])("lets Stop reach $status: $canStop", ({ status, canStop }) => {
    const control = planControl(
      planFixture(),
      runFixture({ status, steps: codexSteps, pauseBoundary: pausedBoundary }),
      CONTEXT,
    );
    expect(control.canStop).toBe(canStop);
    expect(control.startWithoutConfirmation).toBe(true);
    expect(control.resumeAction).toBe("paused");
  });
});

describe("planControl for another reader", () => {
  const stranger = { userId: "stranger", hasReservation: false };

  it("hides the run of another executor and blocks its continuation", () => {
    const control = planControl(
      planFixture(),
      runFixture({
        status: "paused",
        pauseBoundary: pausedBoundary,
        waitReason: "capacity",
        continuation: {
          version: 4,
          planRevision: 2,
          adoptedAt: "2026-01-01T00:00:02.000Z",
        },
      }),
      stranger,
    );
    expect(control).toMatchObject({
      runId: null,
      planRevision: null,
      continuationVersion: 0,
      frontierStepIds: [],
      canPause: false,
      canResume: false,
      canStop: false,
      canRestart: false,
      issue: null,
      resumeBlocker: "own_run_required",
    });
    expect(control).not.toHaveProperty("resumeKind");
    expect(control.waitReason).toBeUndefined();
  });

  it("blocks the continuation of an ended run of another executor", () => {
    const control = planControl(planFixture(), runFixture(), stranger);
    expect(control.resumeBlocker).toBe("own_run_required");
  });

  it("names no blocker for a run nobody can continue", () => {
    const control = planControl(
      planFixture(),
      runFixture({ status: "running" }),
      stranger,
    );
    expect(control).not.toHaveProperty("resumeBlocker");
  });

  it("names no blocker for a reader without the run right", () => {
    const control = planControl(
      planFixture({ rights: rights({ canRun: false }) }),
      runFixture(),
      stranger,
    );
    expect(control).not.toHaveProperty("resumeBlocker");
    expect(control.canPlay).toBe(false);
  });

  it("lets an administrator control the run of another executor", () => {
    const control = planControl(
      planFixture({ rights: rights({ isAdministrator: true }) }),
      runFixture({ status: "running" }),
      stranger,
    );
    expect(control).toMatchObject({
      runId: "run",
      canPause: true,
      canStop: true,
    });
    expect(control).not.toHaveProperty("resumeBlocker");
  });
});
