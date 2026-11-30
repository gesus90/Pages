import { describe, expect, it, vi } from "vitest";

import type { MockInstance } from "vitest";

import { LocalSessions } from "@/backend/agents/local/LocalSessions";
import { emptyAgentPlan } from "@/definition/AgentPlan";

import { restoreLocalStepSessions } from "./AgentPlanLocalSessions";
import { JOURNAL_ONLY } from "./AgentPlanGroupInstructions";
import { AgentPlanGroupSessions } from "./AgentPlanGroupSessions";

import type { LocalSessionLaunch } from "@/backend/agents/local/LocalSessionContracts";
import type {
  AgentPlanSessionInput,
  PlanSession,
  PlanSessionClosed,
  PlanSessionObserver,
  PlanSessionTurn,
} from "@/backend/agents/AgentPlanExecution";
import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type {
  AgentPlanSnapshot,
  AgentPlanStepSnapshot,
} from "./AgentPlanSnapshot";
import type { NodeRun } from "./AgentPlanStepContext";

const OPTIONS = {
  access: "workspace_write",
  shell: true,
  web: false,
  timeoutMinutes: 10,
} as const;

const workspace = {
  id: "workspace",
  path: "/work",
  directoryIdentity: "identity",
  revision: 1,
  projectId: "project",
  github: null,
};

function stepSnapshot(id: string, groupId?: string): AgentPlanStepSnapshot {
  return {
    step: {
      id,
      type: "agent",
      x: 0,
      y: 0,
      agentId: "agent",
      personalAgentId: null,
      instruction: "",
      bindings: {},
    },
    ...(groupId ? { groupId } : {}),
    name: id,
    revision: 1,
    template: { markdown: "", parameters: [], directoryParameter: null },
    provider: "codex_cli",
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

function snapshotFor(
  steps: readonly AgentPlanStepSnapshot[],
): AgentPlanSnapshot {
  return {
    plan: {
      ...emptyAgentPlan(),
      id: "plan",
      ownerId: "owner",
      projectId: "project",
      revision: 1,
    },
    steps,
  };
}

function sessionRecord(
  overrides: Partial<AgentPlanSessionRecord> = {},
): AgentPlanSessionRecord {
  return {
    runner: "codex_cli",
    mode: "one_shot",
    instanceId: "instance",
    attemptId: "attempt",
    sessionId: "native",
    processId: null,
    startedAt: "2026-01-01T00:00:00.000Z",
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
      options: OPTIONS,
      unattended: "none",
      mcp: false,
      directory: "/work",
    },
    effective: null,
    definition: null,
    contract: { todos: [], criteria: [], tickets: [] },
    acceptance: null,
    events: [],
    ...overrides,
  };
}

function resultOf(
  id: string,
  status: AgentPlanStepResult["status"],
  session: AgentPlanSessionRecord | null,
): AgentPlanStepResult {
  return {
    id,
    name: id,
    status,
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
    session,
  };
}

function runWith(steps: readonly AgentPlanStepResult[]): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    planName: "Plan",
    planRevision: 1,
    userId: "owner",
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "running",
    stopRequested: false,
    steps,
  };
}

function turnOf(overrides: Partial<PlanSessionTurn> = {}): PlanSessionTurn {
  return {
    output: "done",
    sessionId: "native",
    failure: null,
    errorCode: null,
    endedAt: "2026-01-01T00:00:01.000Z",
    permissionDenials: 0,
    effective: {},
    events: [],
    ...overrides,
  };
}

function closedOf(isConfirmed: boolean): PlanSessionClosed {
  return {
    exit: null,
    endedAt: "2026-01-01T00:00:02.000Z",
    leftovers: 0,
    isConfirmed,
  };
}

function launchOf(
  overrides: Partial<LocalSessionLaunch> = {},
): LocalSessionLaunch {
  return {
    runId: "run",
    stepId: "step",
    sessionScopeId: "scope",
    attemptId: "attempt",
    turnId: "turn",
    isInstruction: false,
    instanceId: "instance",
    userId: "owner",
    prompt: "prompt",
    instruction: "instruction",
    resumeSessionId: null,
    timeoutMinutes: 10,
    mcp: null,
    ...overrides,
  };
}

interface LocalFixture {
  readonly local: LocalSessions;
  readonly sharedInput: MockInstance<LocalSessions["sharedInput"]>;
  readonly reattach: MockInstance<LocalSessions["reattach"]>;
  readonly milestones: MockInstance<LocalSessions["milestones"]>;
}

function localFixture(has = true): LocalFixture {
  const value: unknown = Object.create(LocalSessions.prototype);
  if (!(value instanceof LocalSessions)) throw new Error("no local sessions");
  vi.spyOn(value, "has").mockReturnValue(has);
  return {
    local: value,
    sharedInput: vi.spyOn(value, "sharedInput").mockResolvedValue(launchOf()),
    reattach: vi.spyOn(value, "reattach").mockResolvedValue(legacySession()),
    milestones: vi.spyOn(value, "milestones").mockResolvedValue([]),
  };
}

function legacySession(overrides: Partial<PlanSession> = {}): PlanSession {
  return {
    turn: Promise.resolve(turnOf()),
    close: async () => closedOf(true),
    ...overrides,
  };
}

const observer: PlanSessionObserver = {
  started: () => undefined,
  identified: () => undefined,
};

type RestoreDependencies = Parameters<typeof restoreLocalStepSessions>[2];

interface RestoreFixture {
  readonly dependencies: RestoreDependencies;
  readonly retained: Map<string, NodeRun[]>;
  readonly groupInputs: Map<string, Promise<AgentPlanSnapshot>>;
  readonly markLost: MockInstance<AgentPlanGroupSessions["markLost"]>;
  readonly restore: MockInstance<AgentPlanGroupSessions["restore"]>;
  readonly offer: MockInstance<RestoreDependencies["offer"]>;
  readonly prepare: MockInstance<RestoreDependencies["start"]["prepare"]>;
  readonly observed: NodeRun[];
}

function restoreFixture(
  local: LocalSessions | undefined,
  directory = "/work",
): RestoreFixture {
  const groups = new AgentPlanGroupSessions({
    run: async () => "",
    open: async () => legacySession(),
  });
  const markLost = vi.spyOn(groups, "markLost").mockReturnValue(undefined);
  const restore = vi.spyOn(groups, "restore").mockReturnValue(undefined);
  const offer = vi.fn<RestoreDependencies["offer"]>();
  const prepare = vi.fn<RestoreDependencies["start"]["prepare"]>(async () => ({
    input: {
      agent: {
        connection: {
          isActive: true,
          id: "connection",
          name: "Connection",
          provider: "codex_cli",
          hasApiKey: false,
          testModel: null,
          reasoningEffort: null,
          cliLoggedInAt: null,
          cliAccountLabel: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        model: "model",
        reasoningEffort: null,
      },
      userId: "owner",
      prompt: "fresh prompt",
      directory,
    },
    definition: null,
    options: OPTIONS,
  }));
  const retained = new Map<string, NodeRun[]>();
  const groupInputs = new Map<string, Promise<AgentPlanSnapshot>>();
  const observed: NodeRun[] = [];
  return {
    dependencies: {
      execution: { run: async () => "", open: async () => legacySession() },
      access: { grant: async () => null, revoke: async () => 0 },
      local,
      groups,
      retained,
      groupInputs,
      save: async () => {},
      observer: (node) => {
        observed.push(node);
        return observer;
      },
      start: { prepare },
      offer,
    },
    retained,
    groupInputs,
    markLost,
    restore,
    offer,
    prepare,
    observed,
  };
}

const GROUP_KEY = "run/group";

function groupSteps(): AgentPlanStepSnapshot[] {
  return [stepSnapshot("first", "group"), stepSnapshot("second", "group")];
}

function groupResults(
  status: AgentPlanStepResult["status"],
  overrides: Partial<AgentPlanSessionRecord> = {},
): AgentPlanStepResult[] {
  return [
    resultOf("first", status, sessionRecord({ attemptId: "a1", ...overrides })),
    resultOf(
      "second",
      status,
      sessionRecord({ attemptId: "a2", ...overrides }),
    ),
  ];
}

describe("restoreLocalStepSessions without restorable owners", () => {
  async function restoreWith(
    results: readonly AgentPlanStepResult[],
    local: LocalSessions | undefined,
  ): Promise<RestoreFixture> {
    const fixture = restoreFixture(local);
    await restoreLocalStepSessions(
      runWith(results),
      snapshotFor(groupSteps()),
      fixture.dependencies,
    );
    return fixture;
  }

  it.each([
    { name: "no session", record: null },
    { name: "a runner job", record: sessionRecord({ runnerJob: runnerJob() }) },
    { name: "an unknown step", record: sessionRecord(), id: "unknown" },
    {
      name: "a confirmed closeout",
      record: sessionRecord({ closeout: "confirmed" }),
    },
  ])("restores nothing for $name", async ({ record, id }) => {
    const { local } = localFixture();
    const fixture = await restoreWith(
      [resultOf(id ?? "first", "succeeded", record)],
      local,
    );
    expect(fixture.retained.size).toBe(0);
    expect(fixture.offer).not.toHaveBeenCalled();
    expect(fixture.restore).not.toHaveBeenCalled();
  });

  it("restores nothing without local sessions", async () => {
    const fixture = await restoreWith(groupResults("succeeded"), undefined);
    expect(fixture.offer).not.toHaveBeenCalled();
  });

  it("restores nothing for an owner that is not proven", async () => {
    const { local } = localFixture(false);
    const fixture = await restoreWith(groupResults("succeeded"), local);
    expect(fixture.offer).not.toHaveBeenCalled();
  });

  it("marks the group lost when its owner cannot be restored", async () => {
    const { local } = localFixture(false);
    const group = {
      groupId: "group",
      adapter: "codex_cli",
      role: "created",
      creatorStepId: "first",
      turn: 1,
      acpSessionId: null,
      nativeSessionId: null,
    } as const;
    const fixture = await restoreWith(
      [resultOf("first", "succeeded", sessionRecord({ group }))],
      local,
    );
    expect(fixture.markLost).toHaveBeenCalledWith(GROUP_KEY);
  });
});

function runnerJob(): NonNullable<AgentPlanSessionRecord["runnerJob"]> {
  return { connectionId: "connection", jobId: "job", attemptId: "attempt" };
}

describe("restoreLocalStepSessions with proven owners", () => {
  async function restoreGroup(
    fixture: RestoreFixture,
    results: readonly AgentPlanStepResult[],
  ): Promise<void> {
    await restoreLocalStepSessions(
      runWith(results),
      snapshotFor(groupSteps()),
      fixture.dependencies,
    );
  }

  it("retains the finished members of a group and offers every member", async () => {
    const { local, sharedInput, reattach } = localFixture();
    const fixture = restoreFixture(local);
    await restoreGroup(fixture, groupResults("succeeded"));
    expect(
      fixture.retained.get(GROUP_KEY)?.map((node) => node.step.step.id),
    ).toEqual(["first", "second"]);
    expect(sharedInput).toHaveBeenCalledWith("instance");
    expect(reattach).toHaveBeenCalledTimes(1);
    expect(reattach.mock.calls[0]?.[3]).toEqual({ current: true });
    expect(fixture.restore).toHaveBeenCalledWith(
      GROUP_KEY,
      expect.objectContaining({ stepId: "second", started: null, mcp: null }),
    );
    expect(fixture.groupInputs.has(GROUP_KEY)).toBe(true);
    expect(fixture.offer).toHaveBeenCalledTimes(2);
  });

  it("restores the holder the launch names and the committed milestones", async () => {
    const { local, sharedInput, milestones } = localFixture();
    sharedInput.mockResolvedValue(
      launchOf({ attemptId: "a2", mcp: { url: "http://pages", tools: null } }),
    );
    milestones.mockResolvedValue([
      {
        kind: "started",
        details: {
          mode: "one_shot",
          processId: null,
          startedAt: "2026-01-01T00:00:00.000Z",
          arguments: [],
          unattended: "none",
        },
      },
      { kind: "position", turns: 3, attemptId: "a2", turnId: "turn" },
    ]);
    const fixture = restoreFixture(local);
    await restoreGroup(fixture, groupResults("running"));
    expect(fixture.retained.size).toBe(0);
    expect(fixture.restore).toHaveBeenCalledWith(
      GROUP_KEY,
      expect.objectContaining({
        stepId: "second",
        turns: 3,
        started: {
          mode: "one_shot",
          processId: null,
          startedAt: "2026-01-01T00:00:00.000Z",
          arguments: [],
          unattended: "none",
        },
        mcp: { url: "http://pages", tools: null, token: "" },
      }),
    );
  });

  it("falls back to the newest member when no attempt matches the launch", async () => {
    const { local, sharedInput } = localFixture();
    sharedInput.mockResolvedValue(launchOf({ attemptId: "unknown" }));
    const fixture = restoreFixture(local);
    await restoreGroup(fixture, groupResults("succeeded"));
    expect(fixture.restore).toHaveBeenCalledWith(
      GROUP_KEY,
      expect.objectContaining({ stepId: "second" }),
    );
  });

  it("restores a node outside a group without a holder", async () => {
    const { local, reattach } = localFixture();
    const fixture = restoreFixture(local);
    await restoreLocalStepSessions(
      runWith([resultOf("solo", "succeeded", sessionRecord())]),
      snapshotFor([stepSnapshot("solo")]),
      fixture.dependencies,
    );
    expect(reattach).not.toHaveBeenCalled();
    expect(fixture.offer).not.toHaveBeenCalled();
    expect(fixture.retained.size).toBe(0);
  });
});

describe("restoreLocalStepSessions with the turns of a restored holder", () => {
  async function restoreGroup(
    fixture: RestoreFixture,
    results: readonly AgentPlanStepResult[],
  ): Promise<void> {
    await restoreLocalStepSessions(
      runWith(results),
      snapshotFor(groupSteps()),
      fixture.dependencies,
    );
  }

  it("observes a regular turn with the observer of the node", async () => {
    const { local, reattach } = localFixture();
    const fixture = restoreFixture(local);
    await restoreGroup(fixture, groupResults("succeeded"));
    expect(reattach.mock.calls[0]?.[2]).toBe(observer);
    expect(fixture.observed.map((node) => node.step.step.id)).toEqual([
      "second",
    ]);
  });

  it("follows an instruction turn without observing the node", async () => {
    const { local, sharedInput, reattach } = localFixture();
    sharedInput.mockResolvedValue(
      launchOf({ attemptId: "a2", isInstruction: true }),
    );
    const fixture = restoreFixture(local);
    const trackInstruction = vi.fn();
    await restoreLocalStepSessions(
      runWith(groupResults("succeeded")),
      snapshotFor(groupSteps()),
      { ...fixture.dependencies, trackInstruction },
    );
    expect(reattach.mock.calls[0]?.[2]).toBe(JOURNAL_ONLY);
    expect(trackInstruction).toHaveBeenCalledWith(
      "instance",
      expect.anything(),
    );
  });

  it("restores an instruction turn that nobody tracks", async () => {
    const { local, sharedInput } = localFixture();
    sharedInput.mockResolvedValue(launchOf({ isInstruction: true }));
    const fixture = restoreFixture(local);
    await restoreGroup(fixture, groupResults("succeeded"));
    expect(fixture.restore).toHaveBeenCalledTimes(1);
  });
});

describe("the input offered for a restored group member", () => {
  async function offeredInput(
    overrides: Partial<AgentPlanSessionRecord>,
    directory = "/work",
  ): Promise<{
    input: () => Promise<AgentPlanSessionInput>;
    fixture: RestoreFixture;
  }> {
    const { local } = localFixture();
    const fixture = restoreFixture(local, directory);
    await restoreLocalStepSessions(
      runWith([resultOf("first", "running", sessionRecord(overrides))]),
      snapshotFor(groupSteps()),
      fixture.dependencies,
    );
    const input = fixture.offer.mock.calls[0]?.[2];
    if (!input) throw new Error("nothing was offered");
    return { input, fixture };
  }

  it("keeps the stored directory, options and prompt of the owner", async () => {
    const { input } = await offeredInput({});
    expect(await input()).toMatchObject({
      directory: "/work",
      options: OPTIONS,
      instanceId: "instance",
      mcp: null,
      prompt: "prompt",
      acceptanceInstruction: "instruction",
      recording: {
        key: {
          planId: "plan",
          runId: "run",
          stepId: "first",
          attemptId: "attempt",
        },
        userId: "owner",
        provider: "codex_cli",
        connectionId: "connection",
        requestedModel: "model",
        instanceId: "instance",
        groupId: "group",
        directory: "/work",
        agentId: "agent",
      },
      resourceContext: {
        planId: "plan",
        runId: "run",
        stepId: "first",
        sessionScopeId: "scope",
      },
    });
  });

  it("records no attempt for a record without an attempt", async () => {
    const { input } = await offeredInput({ attemptId: undefined });
    expect((await input()).recording).toBeUndefined();
  });

  it("refuses a directory that changed", async () => {
    const { input } = await offeredInput({}, "/elsewhere");
    await expect(input()).rejects.toMatchObject({
      code: "plan_context_changed",
    });
  });

  it.each([
    {
      name: "run options",
      requested: { ...sessionRecord().requested, options: null },
    },
    {
      name: "a directory",
      requested: { ...sessionRecord().requested, directory: null },
    },
  ])("refuses a record without $name", async ({ requested }) => {
    const { input } = await offeredInput({ requested });
    await expect(input()).rejects.toMatchObject({
      code: "plan_context_changed",
    });
  });
});
