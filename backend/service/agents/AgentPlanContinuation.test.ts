import { describe, expect, it } from "vitest";

import {
  AgentError,
  AgentPlanSkippedStepError,
} from "@/backend/error/AgentErrors";

import {
  planWritingWorkspaces,
  prepareRecoveredPlan,
  preparePlanContinuation,
} from "./AgentPlanContinuation";
import {
  planScript,
  planStep,
  runOf,
  savedPlan,
  stepResult,
  stepSnapshot,
  workspace,
} from "./recovery/AgentPlanRecoveryTestFixture";

import type {
  AgentPlan,
  AgentPlanNode,
  AgentPlanRun,
} from "@/definition/AgentPlan";
import type { AgentPlanSnapshot } from "./AgentPlanSnapshot";
import type { RemotePlanStep } from "./AgentPlanRemoteExecution";
import type { RunnerExecution } from "@/definition/RunnerExecution";
import type { AgentPlanRemoteTarget } from "@/definition/AgentPlanExecution";

const REMOTE_TARGET: AgentPlanRemoteTarget = {
  kind: "remote",
  connectionId: "00000000-0000-4000-8000-000000000002",
  connectionName: "Remote",
  connectionRevision: 1,
  workspaceId: "workspace",
  workspaceRevision: 1,
  workspaceName: "Workspace",
  path: "/workspace",
};

const ROUTE = {
  connectionId: "00000000-0000-4000-8000-000000000003",
  workspaceId: "00000000-0000-4000-8000-000000000004",
  catalogRevision: "1",
};

function remote(
  id: string,
  program: RunnerExecution["program"],
): RemotePlanStep {
  return {
    step: planStep({ id }),
    target: REMOTE_TARGET,
    command: {
      version: 1,
      revision: 1,
      workspace: "/workspace",
      timeoutSeconds: 60,
      outputBytes: 1024,
      input: "",
      program,
    },
    inputs: {},
  };
}

function snapshot(
  graph: AgentPlan,
  extras: Partial<AgentPlanSnapshot> = {},
): AgentPlanSnapshot {
  return { plan: graph, steps: [], ...extras };
}

function plan(
  nodes: readonly AgentPlanNode[],
  overrides: Partial<AgentPlan> = {},
): AgentPlan {
  return savedPlan({ nodes, ...overrides });
}

function paused(overrides: Partial<AgentPlanRun> = {}): AgentPlanRun {
  return runOf({
    status: "paused",
    pauseBoundary: {
      pausedAt: "2026-01-01T00:00:00Z",
      completedStepIds: [],
      pendingStepIds: [],
      frontierStepIds: [],
    },
    ...overrides,
  });
}

function boundary(
  completed: readonly string[],
  frontier: readonly string[] = [],
): AgentPlanRun["pauseBoundary"] {
  return {
    pausedAt: "2026-01-01T00:00:00Z",
    completedStepIds: completed,
    pendingStepIds: [],
    frontierStepIds: frontier,
  };
}

function codeOf(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error: unknown) {
    return error instanceof AgentError ? error.code : "other";
  }
  return undefined;
}

describe("planWritingWorkspaces", () => {
  it("reserves the directories of writing agents, scripts and remote work", () => {
    const writer = stepSnapshot({
      step: planStep({ id: "writer" }),
      template: {
        markdown: "",
        parameters: [],
        directoryParameter: null,
        run: { access: "yolo", shell: true, web: true, timeoutMinutes: 0 },
      },
    });
    const reader = stepSnapshot({ step: planStep({ id: "reader" }) });
    const api = stepSnapshot({
      step: planStep({ id: "api" }),
      provider: "anthropic",
    });
    const script = {
      step: planScript(),
      workspace: workspace("script"),
      inputs: {},
      taskIds: [],
      interpreter: {
        id: "profile",
        name: "Shell",
        path: "/bin/sh",
      },
    };
    const model = remote("m", {
      kind: "model",
      route: ROUTE,
      model: "m",
      prompt: "",
    });
    const readOnly = remote("r", {
      kind: "cli",
      route: ROUTE,
      model: "m",
      reasoningEffort: null,
      prompt: "",
      access: "read_only",
    });
    const writing = remote("w", {
      kind: "cli",
      route: ROUTE,
      model: "m",
      reasoningEffort: null,
      prompt: "",
      access: "yolo",
    });
    const keys = planWritingWorkspaces(
      snapshot(plan([]), {
        steps: [writer, reader, api],
        scripts: [script],
        remoteSteps: [model, readOnly, writing],
      }),
    );
    expect(keys).toContain("local-directory:/workspaces/workspace");
    expect(keys).toContain("local-directory:/workspaces/script");
    expect(
      keys.filter((key) => key.startsWith("remote-workspace:")),
    ).toHaveLength(1);
  });

  it("returns nothing for an empty snapshot", () => {
    expect(planWritingWorkspaces(snapshot(plan([])))).toEqual([]);
  });
});

const recoveredBase = snapshot(plan([], { projectId: "p", workspaceId: "w" }));

describe("prepareRecoveredPlan", () => {
  it("refuses another project, workspace or execution target", () => {
    const other = [
      plan([], { projectId: "q", workspaceId: "w" }),
      plan([], { projectId: "p", workspaceId: "x" }),
      plan([], {
        projectId: "p",
        workspaceId: "w",
        executionTarget: REMOTE_TARGET,
      }),
    ];
    for (const proposed of other)
      expect(
        codeOf(() =>
          prepareRecoveredPlan(runOf(), recoveredBase, snapshot(proposed)),
        ),
      ).toBe("plan_context_changed");
  });

  it("adopts a proposal for an ended run without a pause boundary", () => {
    const proposed = snapshot(plan([], { projectId: "p", workspaceId: "w" }), {
      steps: [stepSnapshot({ step: planStep({ id: "newcomer" }) })],
    });
    const run = runOf({
      steps: [stepResult({ id: "newcomer", status: "succeeded" })],
    });
    expect(
      prepareRecoveredPlan(run, recoveredBase, proposed).steps,
    ).toHaveLength(1);
  });

  it("refuses to take over a skipped script that is enabled again", () => {
    const run = runOf({
      pauseBoundary: boundary(["s"]),
      steps: [stepResult({ id: "s", status: "succeeded", skipped: true })],
    });
    const enabled = snapshot(
      plan([planScript({ id: "s" })], { projectId: "p", workspaceId: "w" }),
    );
    expect(() => prepareRecoveredPlan(run, recoveredBase, enabled)).toThrow(
      AgentPlanSkippedStepError,
    );
  });
});

describe("prepareRecoveredPlan, part 2", () => {
  it("keeps the frozen contracts of completed nodes and prepares the rest", () => {
    const keep = stepSnapshot({
      step: planStep({ id: "done" }),
      name: "Frozen",
    });
    const fresh = stepSnapshot({ step: planStep({ id: "todo" }), name: "Old" });
    const scriptOld = { ...scriptOf("done-script"), inputs: { a: "old" } };
    const remoteOld = remote("done-remote", {
      kind: "model",
      route: ROUTE,
      model: "old",
      prompt: "",
    });
    const prior = snapshot(plan([], { projectId: "p", workspaceId: "w" }), {
      steps: [keep, fresh],
      scripts: [scriptOld],
      remoteSteps: [remoteOld],
    });
    const proposed = snapshot(plan([], { projectId: "p", workspaceId: "w" }), {
      steps: [
        { ...keep, name: "Changed" },
        { ...fresh, name: "New" },
        stepSnapshot({ step: planStep({ id: "added" }), name: "Added" }),
      ],
      scripts: [
        { ...scriptOld, inputs: { a: "new" } },
        { ...scriptOf("other-script"), inputs: {} },
        { ...scriptOf("done-script-gone"), inputs: {} },
      ],
      remoteSteps: [
        remote("done-remote", {
          kind: "model",
          route: ROUTE,
          model: "new",
          prompt: "",
        }),
        remote("later", {
          kind: "model",
          route: ROUTE,
          model: "new",
          prompt: "",
        }),
        remote("done-gone", {
          kind: "model",
          route: ROUTE,
          model: "new",
          prompt: "",
        }),
      ],
    });
    const run = runOf({
      pauseBoundary: boundary([
        "done",
        "done-script",
        "done-remote",
        "done-script-gone",
        "done-gone",
      ]),
      steps: [stepResult({ id: "running", status: "running" })],
    });
    const result = prepareRecoveredPlan(run, prior, proposed);
    expect(result.steps.map((step) => step.name)).toEqual([
      "Frozen",
      "New",
      "Added",
    ]);
    expect(result.scripts?.[0]?.inputs).toEqual({ a: "old" });
    expect(result.scripts?.[1]?.inputs).toEqual({});
    expect(result.scripts?.[2]?.step.id).toBe("done-script-gone");
    expect(result.remoteSteps?.[0]?.command.program).toMatchObject({
      model: "old",
    });
    expect(result.remoteSteps?.[1]?.command.program).toMatchObject({
      model: "new",
    });
    expect(result.remoteSteps?.[2]?.command.program).toMatchObject({
      model: "new",
    });
  });
});

function scriptOf(
  id: string,
): NonNullable<AgentPlanSnapshot["scripts"]>[number] {
  return {
    step: planScript({ id }),
    workspace: workspace(id),
    inputs: {},
    taskIds: [],
    interpreter: {
      id: "profile",
      name: "Shell",
      path: "/bin/sh",
    },
  };
}

const base = plan([], { projectId: "project", workspaceId: "workspace" });

describe("preparePlanContinuation boundary", () => {
  it("requires a paused run with a boundary that was not stopped", () => {
    const cases = [
      runOf({ status: "paused" }),
      paused({ stopRequested: true }),
      runOf({ pauseBoundary: boundary([]), status: "running" }),
    ];
    for (const run of cases)
      expect(
        codeOf(() =>
          preparePlanContinuation(run, snapshot(base), snapshot(base)),
        ),
      ).toBe("plan_run_unavailable");
  });

  it("refuses another project, workspace or target", () => {
    const changed = [
      { ...base, projectId: "other" },
      { ...base, workspaceId: "other" },
      { ...base, executionTarget: REMOTE_TARGET },
    ];
    for (const proposed of changed)
      expect(
        codeOf(() =>
          preparePlanContinuation(paused(), snapshot(base), snapshot(proposed)),
        ),
      ).toBe("plan_context_changed");
  });

  it("requires every frontier node to remain a flow node", () => {
    const withFrontier = paused({ pauseBoundary: boundary([], ["a"]) });
    const missing = plan([]);
    const notFlow = plan([
      { id: "a", type: "variable", name: "v", x: 0, y: 0 },
    ]);
    for (const proposed of [missing, notFlow])
      expect(
        codeOf(() =>
          preparePlanContinuation(
            withFrontier,
            snapshot(base),
            snapshot({ ...base, nodes: proposed.nodes }),
          ),
        ),
      ).toBe("plan_continuation_deleted");
  });

  it("keeps the type and the dependencies of completed nodes", () => {
    const edge = {
      from: "x",
      to: "a",
      fromPort: "flow-out",
      toPort: "flow-in",
    };
    const old = plan([planStep({ id: "a" })], {
      projectId: "project",
      workspaceId: "workspace",
      edges: [edge],
    });
    const run = paused({ pauseBoundary: boundary(["a", "group-summary"]) });
    const variants: readonly AgentPlan[] = [
      { ...old, nodes: [] },
      { ...old, nodes: [planScript({ id: "a" })] },
      { ...old, edges: [] },
    ];
    for (const proposed of variants)
      expect(
        codeOf(() =>
          preparePlanContinuation(run, snapshot(old), snapshot(proposed)),
        ),
      ).toBe("plan_completed_changed");
  });

  it("refuses a skipped script that is enabled again and accepts a disabled one", () => {
    const script = planScript({ id: "s" });
    const old = plan([script], {
      projectId: "project",
      workspaceId: "workspace",
    });
    const run = paused({
      pauseBoundary: boundary(["s", "plain", "agent"]),
      steps: [
        stepResult({ id: "s", status: "succeeded", skipped: true }),
        stepResult({ id: "plain", status: "succeeded" }),
        stepResult({ id: "agent", status: "succeeded", skipped: true }),
      ],
    });
    const withAgent = { ...old, nodes: [script, planStep({ id: "agent" })] };
    expect(() =>
      preparePlanContinuation(run, snapshot(withAgent), snapshot(withAgent)),
    ).toThrow(AgentPlanSkippedStepError);
    const disabled = {
      ...withAgent,
      nodes: [{ ...script, disabled: true }, planStep({ id: "agent" })],
    };
    expect(
      preparePlanContinuation(run, snapshot(disabled), snapshot(disabled)).run
        .status,
    ).toBe("running");
  });
});
