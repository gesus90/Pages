import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import {
  setCodexRunPaused,
  suspendedCodexRun,
  usesImmediateCodexPause,
} from "./AgentPlanImmediatePause";
import {
  planWritingWorkspaces,
  preparePlanContinuation,
} from "./AgentPlanContinuation";
import { planPauseGate } from "./AgentPlanPauseGate";
import { controlPlanProcesses } from "./AgentPlanProcessControl";
import { AgentPlanRunCommands } from "./AgentPlanRunCommands";
import { readySteps } from "./AgentPlanRunState";
import { setScriptRunPaused } from "./AgentPlanScriptPause";
import { stopPlanRun } from "./AgentPlanStop";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/agents/AgentPlanRunInput", () => ({
  readPlanRun: (run: unknown) => run,
}));
vi.mock("@/definition/AgentPlanGraph", () => ({
  isPlanFlowNode: (node: { flow?: boolean }) => node.flow === true,
}));
vi.mock("./AgentPlanImmediatePause", () => ({
  usesImmediateCodexPause: vi.fn(),
  setCodexRunPaused: vi.fn(),
  suspendedCodexRun: vi.fn(),
}));
vi.mock("./AgentPlanRunState", () => ({ readySteps: vi.fn() }));
vi.mock("./AgentPlanStop", () => ({ stopPlanRun: vi.fn() }));
vi.mock("./AgentPlanPauseGate", () => ({ planPauseGate: vi.fn() }));
vi.mock("./AgentPlanScriptPause", () => ({ setScriptRunPaused: vi.fn() }));
vi.mock("./AgentPlanProcessControl", () => ({ controlPlanProcesses: vi.fn() }));
vi.mock("./AgentPlanContinuation", () => ({
  preparePlanContinuation: vi.fn(),
  planWritingWorkspaces: vi.fn(),
}));

const gate = { pause: vi.fn(), resume: vi.fn() };

function activeOf(
  view: Record<string, unknown> = {},
  overrides: Record<string, unknown> = {},
): Record<string, never> {
  return stubOf({
    view: {
      id: "run-1",
      userId: "u",
      planId: "p",
      planRevision: 1,
      status: "running",
      steps: [],
      ...view,
    },
    snapshot: { plan: { nodes: [], revision: 1 }, steps: [] },
    controllers: new Map(),
    ...overrides,
  });
}

interface Fixture {
  readonly commands: AgentPlanRunCommands;
  readonly active: Map<string, Record<string, never>>;
  readonly runs: Record<string, ReturnType<typeof vi.fn>>;
  readonly pump: ReturnType<typeof vi.fn>;
  readonly dependencies: Record<string, unknown>;
}

function fixtureOf(overrides: Record<string, unknown> = {}): Fixture {
  const active = new Map<string, Record<string, never>>();
  const runs = { update: vi.fn(), find: vi.fn() };
  const pump = vi.fn().mockResolvedValue(undefined);
  const dependencies = {
    runs,
    active,
    pump,
    writes: { run: (work: () => Promise<unknown>) => work() },
    isClosing: () => false,
    steps: {},
    ...overrides,
  };
  return {
    commands: new AgentPlanRunCommands(dependencies as never),
    active,
    runs,
    pump,
    dependencies,
  };
}

const resources = (): Record<string, ReturnType<typeof vi.fn>> => ({
  pauseRun: vi.fn(),
  resumeRun: vi.fn(),
  controlRun: vi.fn(),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(planPauseGate).mockReturnValue(gate as never);
  vi.mocked(usesImmediateCodexPause).mockReturnValue(false);
  vi.mocked(readySteps).mockReturnValue([]);
});

describe("stop and interrupt", () => {
  it("stops through the stop routine", async () => {
    const { commands, dependencies } = fixtureOf();
    await commands.stop("run-1", "journal" as never);
    expect(stopPlanRun).toHaveBeenCalledWith("run-1", dependencies, "journal");
  });

  it("ignores an unknown run when interrupting", async () => {
    const { commands, pump } = fixtureOf();
    await commands.interrupt("none");
    expect(pump).toHaveBeenCalled();
  });

  it("marks an active run as stopping and aborts its executions", async () => {
    const { commands, active, runs } = fixtureOf();
    const abort = vi.fn();
    const run = activeOf(
      { isWaitingForWorkspace: true },
      { controllers: new Map([["a", { abort }]]) },
    );
    active.set("run-1", run);
    await commands.interrupt("run-1");
    expect(run.view).toMatchObject({ status: "stopping" });
    expect(runs.update).toHaveBeenCalled();
    expect(abort).toHaveBeenCalled();
  });

  it("only aborts an ended run and logs a failed pump", async () => {
    const { commands, active, runs, pump } = fixtureOf();
    const abort = vi.fn();
    active.set(
      "run-1",
      activeOf(
        { status: "succeeded" },
        { controllers: new Map([["a", { abort }]]) },
      ),
    );
    const error = new Error("pump");
    pump.mockRejectedValue(error);
    await commands.interrupt("run-1");
    expect(runs.update).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(logCaughtError).toHaveBeenCalledWith(
        "AgentPlanRunCommands",
        error,
      ),
    );
  });
});

describe("pause", () => {
  it("refuses unknown and stopping runs", async () => {
    const { commands, active } = fixtureOf();
    await expect(commands.pause("none")).rejects.toThrow();
    active.set("run-1", activeOf({ stopRequested: true }));
    await expect(commands.pause("run-1")).rejects.toThrow();
  });

  it("keeps an already paused run, journaling when asked", async () => {
    const { commands, active, runs } = fixtureOf();
    active.set("run-1", activeOf({ status: "paused" }));
    await commands.pause("run-1");
    expect(runs.update).not.toHaveBeenCalled();
    await commands.pause("run-1", "journal" as never);
    expect(runs.update).toHaveBeenCalledWith(
      expect.anything(),
      undefined,
      undefined,
      "journal",
    );
  });

  it("treats a pausing run as paused unless the pause is immediate", async () => {
    const { commands, active, runs } = fixtureOf();
    active.set("run-1", activeOf({ status: "pausing" }));
    await commands.pause("run-1");
    expect(runs.update).not.toHaveBeenCalled();
    vi.mocked(usesImmediateCodexPause).mockReturnValue(true);
    vi.mocked(suspendedCodexRun).mockReturnValue(stubOf({ status: "paused" }));
    await commands.pause("run-1");
    expect(runs.update).toHaveBeenCalled();
  });

  it("refuses runs in other states", async () => {
    const { commands, active } = fixtureOf();
    active.set("run-1", activeOf({ status: "succeeded" }));
    await expect(commands.pause("run-1")).rejects.toThrow();
  });
});

describe("pause with services", () => {
  it("pauses a script run with all optional services", async () => {
    const res = resources();
    const runnerExecution = { setRunPaused: vi.fn() };
    const remoteExecution = { pause: vi.fn() };
    const { commands, active, runs, pump } = fixtureOf({
      resources: res,
      runnerExecution,
      remoteExecution,
    });
    const run = activeOf({
      steps: [
        { id: "a", status: "succeeded" },
        { id: "b", status: "waiting" },
        { id: "c", status: "running" },
      ],
      isWaitingForWorkspace: true,
    });
    (run.snapshot as { plan: { nodes: object[] } }).plan.nodes = [
      { id: "c", flow: true },
      { id: "other", flow: false },
    ];
    (run as Record<string, unknown>).branching = {
      pending: [{ targetId: "t" }],
    };
    vi.mocked(readySteps).mockReturnValue(stubOf([{ id: "r" }]));
    active.set("run-1", run);
    await commands.pause("run-1", "journal" as never);
    expect(gate.pause).toHaveBeenCalled();
    expect(res.pauseRun).toHaveBeenCalledWith("run-1");
    expect(setScriptRunPaused).toHaveBeenCalledWith("run-1", true);
    expect(controlPlanProcesses).toHaveBeenCalledWith(
      expect.anything(),
      "pause",
    );
    expect(run.view).toMatchObject({ status: "paused" });
    const proposed = runs.update.mock.calls[0]?.[0] as {
      status: string;
      pauseBoundary: object;
      steps: { status: string }[];
    };
    expect(proposed.status).toBe("pausing");
    expect(proposed.pauseBoundary).toMatchObject({
      completedStepIds: ["a"],
      pendingStepIds: ["b", "c"],
      frontierStepIds: ["c", "r", "t"],
    });
    expect(proposed.steps[1].status).toBe("paused");
    expect(pump).toHaveBeenCalled();
  });

  it("suspends an immediate Codex run", async () => {
    vi.mocked(usesImmediateCodexPause).mockReturnValue(true);
    vi.mocked(suspendedCodexRun).mockReturnValue(
      stubOf({ status: "suspended" }),
    );
    const { commands, active } = fixtureOf({ localSessions: {} });
    const run = activeOf();
    active.set("run-1", run);
    await commands.pause("run-1");
    expect(setCodexRunPaused).toHaveBeenCalledWith(run, {}, true);
    expect(run.view).toEqual({ status: "suspended" });
  });

  it("rolls the pause back when a control fails", async () => {
    const res = resources();
    const { commands, active, runs } = fixtureOf({ resources: res });
    const run = activeOf();
    const previous = run.view;
    active.set("run-1", run);
    const error = new Error("control");
    vi.mocked(controlPlanProcesses).mockRejectedValueOnce(error);
    await expect(commands.pause("run-1")).rejects.toBe(error);
    expect(run.view).toBe(previous);
    expect(runs.update).toHaveBeenLastCalledWith(previous);
    expect(gate.resume).toHaveBeenCalled();
    expect(res.resumeRun).toHaveBeenCalled();
  });

  it("keeps the paused state when the rollback fails too", async () => {
    vi.mocked(usesImmediateCodexPause).mockReturnValue(true);
    const { commands, active, runs } = fixtureOf({ localSessions: {} });
    const run = activeOf({ status: "pausing" });
    active.set("run-1", run);
    const error = new Error("pause");
    vi.mocked(setCodexRunPaused).mockRejectedValue(error);
    await expect(commands.pause("run-1")).rejects.toBe(error);
    expect(gate.resume).not.toHaveBeenCalled();
    expect(runs.update).toHaveBeenCalledTimes(1);
  });
});

function pausedFixture(
  extra: Record<string, unknown> = {},
  view: Record<string, unknown> = {},
): Fixture & { run: Record<string, never> } {
  const fixture = fixtureOf(extra);
  const run = activeOf({ status: "paused", ...view });
  fixture.active.set("run-1", run);
  fixture.runs.find?.mockResolvedValue({ ...(run.view as object) });
  return { ...fixture, run };
}

describe("resume", () => {
  it("refuses runs that cannot resume", async () => {
    const closing = fixtureOf({ isClosing: () => true });
    closing.active.set("run-1", activeOf({ status: "paused" }));
    await expect(closing.commands.resume("run-1")).rejects.toThrow();
    const { commands, active } = fixtureOf();
    await expect(commands.resume("none")).rejects.toThrow();
    active.set("run-1", activeOf({ status: "paused", stopRequested: true }));
    await expect(commands.resume("run-1")).rejects.toThrow();
    active.set(
      "run-1",
      activeOf({ status: "paused" }, { hasPersistenceFailure: true }),
    );
    await expect(commands.resume("run-1")).rejects.toThrow();
    active.set("run-1", activeOf({ status: "running" }));
    await expect(commands.resume("run-1")).rejects.toThrow();
  });

  it("refuses when the stored run is gone, running or stopping", async () => {
    const { commands, runs } = pausedFixture();
    runs.find?.mockResolvedValue(null);
    await expect(commands.resume("run-1")).rejects.toThrow();
    runs.find?.mockResolvedValue({ status: "running" });
    await expect(commands.resume("run-1")).rejects.toThrow();
    runs.find?.mockResolvedValue({ status: "paused", stopRequested: true });
    await expect(commands.resume("run-1")).rejects.toThrow();
  });

  it.each([
    ["id", { id: "other" }],
    ["user", { userId: "x" }],
    ["plan", { planId: "x" }],
    ["revision", { planRevision: 9 }],
    ["continuation", { continuation: { version: 2 } }],
    ["boundary", { pauseBoundary: { pausedAt: "x" } }],
    ["length", { steps: [{ id: "a" }] }],
  ])("refuses a stored run whose %s changed", async (...[, change]) => {
    const { commands, runs, run } = pausedFixture();
    runs.find?.mockResolvedValue({ ...(run.view as object), ...change });
    await expect(commands.resume("run-1")).rejects.toThrow();
  });
});

describe("resume continuation", () => {
  it("resumes a stopped run with a continuation", async () => {
    const res = resources();
    const hold = vi.fn().mockResolvedValue(vi.fn());
    const revise = vi.fn();
    const remoteExecution = { resume: vi.fn() };
    const runnerExecution = { setRunPaused: vi.fn() };
    const { commands, run, runs, pump } = pausedFixture({
      resources: res,
      files: { hold },
      steps: { revise },
      remoteExecution,
      runnerExecution,
    });
    const previousRelease = vi.fn();
    (run as Record<string, unknown>).releaseDefinition = previousRelease;
    const next = {
      run: { id: "run-1", status: "running" },
      snapshot: { steps: [{ step: { agentId: "ag" } }] },
    };
    vi.mocked(preparePlanContinuation).mockReturnValue(next as never);
    vi.mocked(planWritingWorkspaces).mockReturnValue(stubOf(["w"]));
    await commands.resume("run-1", undefined, "journal" as never);
    expect(hold).toHaveBeenCalledWith(["ag"]);
    expect(runs.update).toHaveBeenCalledWith(
      next.run,
      undefined,
      expect.objectContaining({ workspaceIds: ["w"] }),
      "journal",
    );
    expect(revise).toHaveBeenCalledWith("run-1");
    expect(setScriptRunPaused).toHaveBeenCalledWith("run-1", false);
    expect(remoteExecution.resume).toHaveBeenCalled();
    expect(res.controlRun).toHaveBeenCalledWith("run-1", "resume");
    await (run.releaseDefinition as unknown as () => Promise<void>)();
    expect(previousRelease).toHaveBeenCalled();
    expect(pump).toHaveBeenCalled();
  });

  it("resumes an immediate Codex run and works without optional services", async () => {
    vi.mocked(usesImmediateCodexPause).mockReturnValue(true);
    const { commands, run } = pausedFixture({ localSessions: {} });
    vi.mocked(preparePlanContinuation).mockReturnValue(
      stubOf({
        run: { id: "run-1" },
        snapshot: { steps: [] },
      }),
    );
    await commands.resume("run-1", stubOf({ plan: {}, steps: [] }));
    expect(setCodexRunPaused).toHaveBeenCalledWith(run, {}, false);
    expect(setScriptRunPaused).not.toHaveBeenCalled();
    await (run.releaseDefinition as unknown as () => Promise<void>)();
  });

  it("releases the held files when adopting fails", async () => {
    const release = vi.fn();
    const { commands, runs } = pausedFixture({
      files: { hold: vi.fn().mockResolvedValue(release) },
    });
    vi.mocked(preparePlanContinuation).mockReturnValue(
      stubOf({
        run: { id: "run-1" },
        snapshot: { steps: [] },
      }),
    );
    const error = new Error("store");
    runs.update?.mockRejectedValue(error);
    await expect(commands.resume("run-1")).rejects.toBe(error);
    expect(release).toHaveBeenCalled();
    const bare = pausedFixture();
    vi.mocked(preparePlanContinuation).mockReturnValue(
      stubOf({
        run: { id: "run-1" },
        snapshot: { steps: [] },
      }),
    );
    bare.runs.update?.mockRejectedValue(error);
    await expect(bare.commands.resume("run-1")).rejects.toBe(error);
  });
});

describe("resume paused work comparison", () => {
  const base = {
    id: "a",
    status: "paused",
    cancellation: undefined,
    remote: { jobId: "j", sessionId: "s", launchId: "l" },
    session: {
      instanceId: "i",
      attemptId: "a",
      sessionId: "s",
      processId: 1,
      namespace: "n",
    },
    script: { instanceId: "i", processId: 1, namespace: "n" },
  };

  async function resumeWith(
    previous: object,
    stored: object | undefined,
  ): Promise<void> {
    const { commands, runs } = pausedFixture({}, { steps: [previous] });
    runs.find?.mockResolvedValue({
      id: "run-1",
      userId: "u",
      planId: "p",
      planRevision: 1,
      status: "paused",
      steps: [stored],
    });
    vi.mocked(preparePlanContinuation).mockReturnValue(
      stubOf({
        run: { id: "run-1" },
        snapshot: { steps: [] },
      }),
    );
    await commands.resume("run-1");
  }

  it("accepts identical, remote and plain steps", async () => {
    await resumeWith(base, { ...base });
    await resumeWith(
      { id: "a", status: "paused" },
      { id: "a", status: "paused" },
    );
    const remote = {
      id: "a",
      status: "paused",
      execution: { target: { kind: "remote" } },
    };
    await resumeWith(remote, { ...remote, status: "running" });
  });

  it.each([
    ["missing", undefined],
    ["status", { ...base, status: "running" }],
    ["cancellation", { ...base, cancellation: "confirmed" }],
    ["id", { ...base, id: "b" }],
    ["remote", { ...base, remote: undefined }],
    ["session", { ...base, session: undefined }],
    ["script", { ...base, script: undefined }],
    ["execution", { ...base, execution: { target: { kind: "local" } } }],
  ])("refuses changed %s", async (name, stored) => {
    const previous =
      name === "execution"
        ? { ...base, execution: { target: { kind: "remote" } } }
        : base;
    await expect(resumeWith(previous, stored)).rejects.toThrow();
  });

  it("refuses a remote step with another id", async () => {
    const remote = { id: "a", execution: { target: { kind: "remote" } } };
    await expect(resumeWith(remote, { ...remote, id: "b" })).rejects.toThrow();
  });

  it("describes absent ownership consistently", async () => {
    await resumeWith(
      { id: "a", status: "paused", remote: null },
      { id: "a", status: "paused" },
    );
  });
});

describe("resume with live executions", () => {
  function suspended(
    extra: Record<string, unknown> = {},
  ): ReturnType<typeof pausedFixture> {
    const fixture = pausedFixture(extra, {
      steps: [
        { id: "a", status: "paused" },
        { id: "b", status: "succeeded" },
      ],
    });
    (fixture.run.controllers as Map<string, object>).set("c", {});
    return fixture;
  }

  it("refuses a changed plan revision", async () => {
    const { commands } = suspended();
    await expect(
      commands.resume("run-1", stubOf({ plan: { revision: 2 } })),
    ).rejects.toThrow();
  });

  it("continues the suspended work", async () => {
    const res = resources();
    const { commands, run, runs } = suspended({
      resources: res,
      runnerExecution: { setRunPaused: vi.fn() },
      remoteExecution: { resume: vi.fn() },
    });
    await commands.resume("run-1");
    expect(run.view).toMatchObject({ status: "running" });
    expect(
      (run.view as unknown as { steps: { status: string }[] }).steps.map(
        (step) => step.status,
      ),
    ).toEqual(["waiting", "succeeded"]);
    expect(runs.update).toHaveBeenCalled();
    expect(res.resumeRun).toHaveBeenCalled();
  });

  it("resumes an immediate Codex run", async () => {
    vi.mocked(usesImmediateCodexPause).mockReturnValue(true);
    const { commands, run } = suspended({ localSessions: {} });
    await commands.resume("run-1");
    expect(setCodexRunPaused).toHaveBeenCalledWith(run, {}, false);
  });

  it("restores the paused state when resuming fails", async () => {
    const { commands, run } = suspended();
    const error = new Error("resume");
    vi.mocked(controlPlanProcesses).mockRejectedValue(error);
    await expect(commands.resume("run-1")).rejects.toBe(error);
    expect(run.view).toMatchObject({ status: "paused" });
  });

  it("suspends an immediate Codex run again when resuming fails", async () => {
    vi.mocked(usesImmediateCodexPause).mockReturnValue(true);
    const { commands, run } = suspended({ localSessions: {} });
    const error = new Error("resume");
    vi.mocked(controlPlanProcesses).mockRejectedValue(error);
    await expect(commands.resume("run-1")).rejects.toBe(error);
    expect(setCodexRunPaused).toHaveBeenLastCalledWith(run, {}, true);
  });
});
