import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { emptyAgentPlan } from "@/definition/AgentPlan";

import {
  setCodexRunPaused,
  suspendedCodexRun,
  usesImmediateCodexPause,
  waitForCodexResume,
} from "./AgentPlanImmediatePause";
import { isScriptRunPaused, setScriptRunPaused } from "./AgentPlanScriptPause";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanExecutionTarget } from "@/definition/AgentPlanExecution";
import type { ActivePlanRun } from "./AgentPlanRunState";
import type {
  AgentPlanSnapshot,
  AgentPlanStepSnapshot,
} from "./AgentPlanSnapshot";

const workspace = {
  id: "workspace",
  path: "/tmp/workspace",
  directoryIdentity: "identity",
  revision: 1,
  projectId: "project",
  github: null,
};

function stepSnapshot(
  provider: AgentPlanStepSnapshot["provider"],
  remoteTarget?: AgentPlanStepSnapshot["remoteTarget"],
): AgentPlanStepSnapshot {
  return {
    step: {
      id: "step",
      type: "agent",
      x: 0,
      y: 0,
      agentId: "agent",
      personalAgentId: null,
      instruction: "",
      bindings: {},
    },
    ...(remoteTarget ? { remoteTarget } : {}),
    name: "Step",
    revision: 1,
    template: {
      markdown: "",
      parameters: [],
      directoryParameter: null,
    },
    provider,
    model: "model",
    reasoningEffort: null,
    prepared: {
      parameters: {
        markdown: "",
        directory: null,
        values: {},
        wikiVersions: {},
        tickets: {},
        assetInputs: [],
      },
      workspace,
      directory: null,
      references: [],
      wiki: {},
    },
    taskIds: [],
    taskVersions: {},
  };
}

function snapshotFixture(
  steps: readonly AgentPlanStepSnapshot[],
  executionTarget?: AgentPlanExecutionTarget,
): AgentPlanSnapshot {
  return {
    plan: {
      ...emptyAgentPlan(),
      id: "plan",
      ownerId: "owner",
      projectId: "project",
      revision: 1,
      ...(executionTarget ? { executionTarget } : {}),
    },
    steps,
  };
}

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

function runFixture(
  status: AgentPlanRun["status"],
  steps: AgentPlanRun["steps"] = [],
): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    planName: "Plan",
    planRevision: 1,
    userId: "owner",
    startedAt: "2026-01-01T00:00:00.000Z",
    status,
    stopRequested: false,
    steps,
  };
}

function activeFixture(view: AgentPlanRun): ActivePlanRun {
  return {
    groupCloseout: "open",
    hasPersistenceFailure: false,
    view,
    snapshot: snapshotFixture([]),
    dispatched: new Set(),
    controllers: new Map(),
    executions: new Set(),
  };
}

describe("usesImmediateCodexPause", () => {
  it("accepts every runner protocol version 1 snapshot", () => {
    expect(
      usesImmediateCodexPause({
        ...snapshotFixture([stepSnapshot("claude_code")]),
        runnerProtocolVersion: 1,
      }),
    ).toBe(true);
  });

  it("accepts a local plan made only of local Codex steps", () => {
    expect(
      usesImmediateCodexPause(snapshotFixture([stepSnapshot("codex_cli")])),
    ).toBe(true);
  });

  it("refuses a plan without steps", () => {
    expect(usesImmediateCodexPause(snapshotFixture([]))).toBe(false);
  });

  it("refuses a step of another provider", () => {
    expect(
      usesImmediateCodexPause(snapshotFixture([stepSnapshot("claude_code")])),
    ).toBe(false);
  });

  it("refuses a step with a remote target", () => {
    const remote = {
      kind: "remote",
      connectionId: "connection",
      connectionRevision: 1,
      connectionName: "Connection",
      workspaceId: "workspace",
      workspaceRevision: 1,
      workspaceName: "Workspace",
      path: "/work",
    } as const;
    expect(
      usesImmediateCodexPause(
        snapshotFixture([stepSnapshot("codex_cli", remote)]),
      ),
    ).toBe(false);
  });

  it("refuses a plan that executes on a remote target", () => {
    expect(
      usesImmediateCodexPause(
        snapshotFixture([stepSnapshot("codex_cli")], {
          kind: "remote",
          workspaceId: "workspace",
        }),
      ),
    ).toBe(false);
  });

  it("accepts a plan with an explicit local target and no remote steps", () => {
    expect(
      usesImmediateCodexPause({
        ...snapshotFixture([stepSnapshot("codex_cli")], { kind: "local" }),
        remoteSteps: [],
      }),
    ).toBe(true);
  });
});

describe("setCodexRunPaused", () => {
  afterEach(async () => {
    await setScriptRunPaused("run", false);
  });

  it("pauses the local sessions and the scripts of the run", async () => {
    const setRunPaused = vi.fn(async () => {});
    await setCodexRunPaused(
      activeFixture(runFixture("pausing")),
      { setRunPaused },
      true,
    );
    expect(setRunPaused).toHaveBeenCalledWith("run", true);
    expect(isScriptRunPaused("run")).toBe(true);
  });

  it("works without local sessions", async () => {
    await setCodexRunPaused(
      activeFixture(runFixture("pausing")),
      undefined,
      true,
    );
    expect(isScriptRunPaused("run")).toBe(true);
    await setCodexRunPaused(
      activeFixture(runFixture("running")),
      undefined,
      false,
    );
    expect(isScriptRunPaused("run")).toBe(false);
  });
});

describe("suspendedCodexRun", () => {
  it("records the live frontier of the run", () => {
    const active = activeFixture(
      runFixture("pausing", [
        result("done", "succeeded"),
        result("live", "running"),
        result("held", "paused"),
        result("queued", "waiting"),
        result("later", "skipped"),
      ]),
    );
    const suspended = suspendedCodexRun(active);
    expect(suspended.status).toBe("paused");
    expect(suspended.pauseBoundary).toMatchObject({
      completedStepIds: ["done"],
      pendingStepIds: ["live", "held", "queued"],
      frontierStepIds: ["live", "held", "queued"],
    });
    expect(active.view.status).toBe("pausing");
  });
});

describe("waitForCodexResume", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns at once when the run is not paused", async () => {
    await waitForCodexResume(
      () => runFixture("running"),
      new AbortController().signal,
    );
  });

  it("returns at once when the signal is aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await waitForCodexResume(() => runFixture("paused"), controller.signal);
  });

  it("polls until the run resumes", async () => {
    let status: AgentPlanRun["status"] = "paused";
    const read = vi.fn(() => runFixture(status));
    const waiting = waitForCodexResume(read, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(60);
    status = "running";
    await vi.advanceTimersByTimeAsync(30);
    await waiting;
    expect(read.mock.calls.length).toBeGreaterThan(2);
  });

  it("stops waiting when the signal aborts during a slice", async () => {
    const controller = new AbortController();
    const waiting = waitForCodexResume(
      () => runFixture("pausing"),
      controller.signal,
    );
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    await waiting;
  });
});
