import { describe, expect, it, vi } from "vitest";

import type { MockInstance } from "vitest";

import { LocalSessions } from "@/backend/agents/local/LocalSessions";
import { emptyAgentPlan } from "@/definition/AgentPlan";

import { reattachLocalStep } from "./AgentPlanLocalSessions";

import type { LocalSessionLaunch } from "@/backend/agents/local/LocalSessionContracts";
import type {
  AgentPlanSessionInput,
  PlanExecution,
  PlanSession,
  PlanSessionClosed,
  PlanSessionObserver,
  PlanSessionTurn,
} from "@/backend/agents/AgentPlanExecution";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type {
  AgentPlanSnapshot,
  AgentPlanStepSnapshot,
} from "./AgentPlanSnapshot";
import type { AgentPlanSessionGrants } from "./AgentPlanSessionAccess";
import type { NodeRun } from "./AgentPlanStepContext";

const OPTIONS = {
  access: "workspace_write",
  shell: true,
  web: false,
  timeoutMinutes: 10,
} as const;

const YOLO = { ...OPTIONS, access: "yolo" } as const;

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

function nodeFor(
  results: readonly AgentPlanStepResult[],
  step = stepSnapshot("step"),
): NodeRun {
  return {
    run: runWith(results),
    snapshot: snapshotFor([step]),
    step,
    control: { signal: new AbortController().signal, save: async () => {} },
    record: null,
    hasStarted: false,
    retry: null,
    retryResumeSessionId: null,
    retryAttemptNumber: 1,
    retryGroup: null,
    loop: null,
    sessionGroup: undefined,
    event: null,
    eventMode: null,
    receivesEvents: false,
    reportsPassed: false,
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
  readonly has: MockInstance<LocalSessions["has"]>;
  readonly sharedInput: MockInstance<LocalSessions["sharedInput"]>;
  readonly reattach: MockInstance<LocalSessions["reattach"]>;
}

function localFixture(has = true): LocalFixture {
  const value: unknown = Object.create(LocalSessions.prototype);
  if (!(value instanceof LocalSessions)) throw new Error("no local sessions");
  return {
    local: value,
    has: vi.spyOn(value, "has").mockReturnValue(has),
    sharedInput: vi.spyOn(value, "sharedInput").mockResolvedValue(launchOf()),
    reattach: vi.spyOn(value, "reattach"),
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

function executionWith(open: PlanExecution["open"]): PlanExecution {
  return { run: async () => "", open };
}

type ReattachDependencies = Parameters<typeof reattachLocalStep>[1];
type Finish = ReattachDependencies["finish"];

interface DependenciesFixture {
  readonly finish: MockInstance<Finish>;
  readonly dependencies: ReattachDependencies;
}

function reattachDependencies(
  local: LocalSessions | undefined,
): DependenciesFixture {
  const finish = vi.fn<Finish>(async () => ({}));
  return {
    finish,
    dependencies: {
      execution: executionWith(vi.fn()),
      access: { grant: vi.fn(async () => null), revoke: vi.fn(async () => 0) },
      local,
      observer: () => observer,
      finish,
    },
  };
}

describe("reattachLocalStep", () => {
  const running = (
    session: AgentPlanSessionRecord | null,
  ): AgentPlanStepResult => resultOf("step", "running", session);

  it.each([
    { name: "no previous result", results: [] },
    {
      name: "a previous result that does not run",
      results: [resultOf("step", "failed", sessionRecord())],
    },
    {
      name: "a running result without a session",
      results: [running(null)],
    },
  ])("does not reattach $name", ({ results }) => {
    const { local } = localFixture();
    const { dependencies } = reattachDependencies(local);
    expect(reattachLocalStep(nodeFor(results), dependencies)).toBeNull();
  });

  it("does not reattach without local sessions", () => {
    const { dependencies } = reattachDependencies(undefined);
    expect(
      reattachLocalStep(nodeFor([running(sessionRecord())]), dependencies),
    ).toBeNull();
  });

  it("does not reattach an owner that is not proven", () => {
    const { local } = localFixture(false);
    const { dependencies } = reattachDependencies(local);
    expect(
      reattachLocalStep(nodeFor([running(sessionRecord())]), dependencies),
    ).toBeNull();
  });

  it("finishes the attempt through the reattached session", async () => {
    const fixture = localFixture();
    fixture.reattach.mockResolvedValue(legacySession());
    const { dependencies, finish } = reattachDependencies(fixture.local);
    const record = sessionRecord({ runner: "claude_code" });
    const node = nodeFor([running(record)]);
    await reattachLocalStep(node, dependencies);
    expect(node.record).toBe(record);
    expect(node.hasStarted).toBe(true);
    expect(fixture.sharedInput).toHaveBeenCalledWith("instance", "attempt");
    expect(finish).toHaveBeenCalledWith(node, expect.anything(), {
      contract: record.contract,
      reach: "read",
      instruction: "instruction",
    });
  });

  it("uses the provider of the node for an API record and tracks an unstarted attempt", async () => {
    const fixture = localFixture();
    fixture.reattach.mockResolvedValue(legacySession());
    const { dependencies, finish } = reattachDependencies(fixture.local);
    const node = nodeFor([
      running(sessionRecord({ runner: "api", startedAt: null })),
    ]);
    await reattachLocalStep(node, dependencies);
    expect(node.hasStarted).toBe(false);
    expect(finish).toHaveBeenCalledWith(
      node,
      expect.anything(),
      expect.objectContaining({ reach: "read" }),
    );
  });

  it.each([
    { name: "a record without a contract", overrides: { contract: null } },
    {
      name: "a record without run options",
      overrides: { requested: { ...sessionRecord().requested, options: null } },
    },
  ])("refuses $name", async ({ overrides }) => {
    const { local } = localFixture();
    const { dependencies } = reattachDependencies(local);
    await expect(
      reattachLocalStep(
        nodeFor([running(sessionRecord(overrides))]),
        dependencies,
      ),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
  });
});

const connection: AgentConnectionRecord = {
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
};

function sessionInput(
  overrides: Partial<AgentPlanSessionInput> = {},
): AgentPlanSessionInput {
  return {
    agent: { connection, model: "model", reasoningEffort: null },
    userId: "owner",
    prompt: "next",
    directory: "/work",
    options: OPTIONS,
    instanceId: "instance",
    resourceContext: { runId: "run", stepId: "step" },
    ...overrides,
  };
}

interface DrainOptions {
  readonly legacy?: Partial<PlanSession>;
  readonly record?: Partial<AgentPlanSessionRecord>;
  readonly hasTodoCompletion?: boolean;
}

function bareInput(directory: string): AgentPlanSessionInput {
  const { agent, userId, prompt, options, instanceId } = sessionInput();
  return { agent, userId, prompt, options, instanceId, directory };
}

interface DrainFixture {
  readonly session: PlanSession;
  readonly upgraded: PlanSession;
  readonly open: MockInstance<PlanExecution["open"]>;
  readonly grant: MockInstance<AgentPlanSessionGrants["grant"]>;
  readonly node: NodeRun;
}

async function drainFixture(options: DrainOptions = {}): Promise<DrainFixture> {
  const fixture = localFixture();
  const legacy = legacySession(options.legacy);
  fixture.reattach.mockResolvedValue(legacy);
  const upgraded = legacySession({
    isDurable: true,
    isDetached: true,
    detach: vi.fn(),
    setPaused: vi.fn(async () => {}),
    next: vi.fn(async () => turnOf({ output: "again" })),
    close: async () => closedOf(false),
  });
  const open = vi.fn(async () => upgraded);
  const grant = vi.fn(async () => null);
  const { dependencies, finish } = reattachDependencies(fixture.local);
  const base = stepSnapshot("step");
  const step: AgentPlanStepSnapshot = options.hasTodoCompletion
    ? { ...base, step: { ...base.step, completion: "todos" } }
    : base;
  const node = nodeFor(
    [resultOf("step", "running", sessionRecord(options.record))],
    step,
  );
  await reattachLocalStep(node, {
    ...dependencies,
    execution: executionWith(open),
    access: { grant, revoke: async () => 0 },
  });
  const session = finish.mock.calls[0]?.[1];
  if (!session) throw new Error("the attempt was not finished");
  return { session, upgraded, open, grant, node };
}

describe("the session of a reattached step", () => {
  it("reports the state of the legacy session before an upgrade", async () => {
    const detach = vi.fn();
    const setPaused = vi.fn(async () => {});
    const { session } = await drainFixture({
      legacy: { isDetached: true, detach, setPaused },
    });
    expect(session.isDurable).toBe(false);
    expect(session.isDetached).toBe(true);
    session.detach?.();
    await session.setPaused?.(true);
    expect(detach).toHaveBeenCalledTimes(1);
    expect(setPaused).toHaveBeenCalledWith(true);
  });

  it("tolerates a legacy session without detach and pause", async () => {
    const { session } = await drainFixture();
    expect(session.isDetached).toBe(false);
    session.detach?.();
    await session.setPaused?.(false);
    expect((await session.close()).isConfirmed).toBe(true);
  });

  it("opens a native session on the first turn and continues it afterwards", async () => {
    const { session, open, grant, upgraded } = await drainFixture({
      record: {
        requested: { ...sessionRecord().requested, options: YOLO },
        contract: {
          todos: [],
          criteria: [],
          tickets: [{ id: "t", key: "K-1" }],
        },
      },
      hasTodoCompletion: true,
    });
    const signal = new AbortController().signal;
    const input = sessionInput({
      resourceContext: {
        runId: "run",
        stepId: "step",
        sessionScopeId: "scope",
      },
    });
    expect(await session.next?.(input, signal, observer)).toBe(
      await upgraded.turn,
    );
    expect(grant).toHaveBeenCalledWith(
      expect.objectContaining({
        stepId: "scope",
        instanceId: "instance",
        tickets: [{ id: "t", key: "K-1" }],
        reach: "full",
        canSetStatus: true,
      }),
    );
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ resumeSessionId: "native", mcp: null }),
      signal,
      observer,
    );
    expect(session.isDurable).toBe(true);
    expect(session.isDetached).toBe(true);
    session.detach?.();
    await session.setPaused?.(true);
    expect(upgraded.detach).toHaveBeenCalledTimes(1);
    expect(upgraded.setPaused).toHaveBeenCalledWith(true);
    expect((await session.close()).isConfirmed).toBe(false);
    await session.next?.(input, signal, observer);
    expect(upgraded.next).toHaveBeenCalledWith(input, signal, observer);
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe("the session of a reattached step without a contract", () => {
  it("names the step when the input has no session scope", async () => {
    const { session, grant, node } = await drainFixture();
    node.record = sessionRecord({ contract: null });
    await session.next?.(
      sessionInput(),
      new AbortController().signal,
      observer,
    );
    expect(grant).toHaveBeenCalledWith(
      expect.objectContaining({
        stepId: "step",
        tickets: [],
        canSetStatus: false,
      }),
    );
  });

  it("refuses a further turn when the upgraded session cannot continue", async () => {
    const { session, upgraded } = await drainFixture();
    const signal = new AbortController().signal;
    await session.next?.(sessionInput(), signal, observer);
    Object.assign(upgraded, { next: undefined });
    await expect(
      session.next?.(sessionInput(), signal, observer),
    ).rejects.toMatchObject({ code: "plan_session_unavailable" });
  });

  it.each([
    {
      name: "an unconfirmed closeout",
      legacy: { close: async () => closedOf(false) },
    },
    {
      name: "a turn without a native session",
      legacy: { turn: Promise.resolve(turnOf({ sessionId: null })) },
    },
  ])("refuses to upgrade after $name", async ({ legacy }) => {
    const { session } = await drainFixture({ legacy });
    await expect(
      session.next?.(sessionInput(), new AbortController().signal, observer),
    ).rejects.toMatchObject({ code: "plan_session_unavailable" });
  });

  it("refuses to upgrade a record without run options", async () => {
    const { session, node } = await drainFixture();
    node.record = null;
    await expect(
      session.next?.(sessionInput(), new AbortController().signal, observer),
    ).rejects.toMatchObject({ code: "plan_session_unavailable" });
  });

  it.each([
    { name: "without a resource context", input: bareInput("/work") },
    { name: "without a directory", input: sessionInput({ directory: "" }) },
  ])("refuses to upgrade a turn $name", async ({ input }) => {
    const { session } = await drainFixture();
    await expect(
      session.next?.(input, new AbortController().signal, observer),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
  });
});
