import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanService } from "./AgentPlanService";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

const h = vi.hoisted(() => {
  const fn = (): ReturnType<typeof vi.fn> => vi.fn();
  const args: Record<string, unknown[]> = {};
  return {
    args,
    teams: {
      scriptApproval: fn(),
      change: fn(),
      approveScripts: fn(),
      history: fn(),
      recordAdminAction: fn(),
      recordRunAction: fn(),
    },
    controls: { read: fn(), rejectionHistory: fn() },
    ended: { resume: fn() },
    starts: { play: fn(), owners: fn(), saveAndPlay: fn() },
    settings: { save: fn() },
    cloning: { clone: fn() },
    f: {
      requireManagementPlanAccess: fn(),
      requireManagementScriptExecution: fn(),
      resolvePlanWorkspace: fn(),
      releasePlanWorkspaceLocks: fn(),
      decideWorkspaceCleanup: fn(),
      cleanupOrphanedPlanTemporaryDirectories: fn(),
      reviseAgentPlan: fn(),
      planDependenciesForChannel: fn(),
      withRunCommand: fn(),
      authorizedPlanControl: fn(),
      readPlanControlRun: fn(),
      findPlanRun: fn(),
      readAuthorizedPlanRun: fn(),
      readPlanSources: fn(),
      readPlanContext: fn(),
      readPlanPage: fn(),
      isEndedResumable: fn(),
      recoverPlanStartup: fn(),
      validatePlanReferences: fn(),
      requireAgentAdministrator: fn(),
      planTaskBindings: fn(),
    },
  };
});

vi.mock("@/backend/database/ReadScope", () => ({
  withReadScope: (work: () => Promise<unknown>) => work(),
}));
vi.mock("../management/ManagementPlanAccess", () => ({
  requireManagementPlanAccess: h.f.requireManagementPlanAccess,
  requireManagementScriptExecution: h.f.requireManagementScriptExecution,
}));
vi.mock("./AgentPlanWorkspaceResolution", () => ({
  resolvePlanWorkspace: h.f.resolvePlanWorkspace,
}));
vi.mock("./AgentPlanLockRelease", () => ({
  releasePlanWorkspaceLocks: h.f.releasePlanWorkspaceLocks,
}));
vi.mock("./AgentWorkspaceCleanupDecision", () => ({
  decideWorkspaceCleanup: h.f.decideWorkspaceCleanup,
}));
vi.mock("./AgentPlanTemporaryCleanup", () => ({
  cleanupOrphanedPlanTemporaryDirectories:
    h.f.cleanupOrphanedPlanTemporaryDirectories,
}));
vi.mock("./AgentPlanRevision", () => ({
  reviseAgentPlan: h.f.reviseAgentPlan,
}));
vi.mock("./AgentPlanSettings", () => ({
  AgentPlanSettings: class {
    public save = h.settings.save;
    public constructor(...args: unknown[]) {
      h.args.settings = args;
    }
  },
}));
vi.mock("./AgentPlanChannel", () => ({
  planDependenciesForChannel: h.f.planDependenciesForChannel,
}));
vi.mock("./runs/RunCommandView", () => ({
  withRunCommand: h.f.withRunCommand,
}));
vi.mock("./AgentPlanControlAccess", () => ({
  authorizedPlanControl: (...args: unknown[]) => {
    const read = args[3];
    return typeof read === "function" ? Promise.resolve(read()) : undefined;
  },
  readPlanControlRun: h.f.readPlanControlRun,
}));
vi.mock("./AgentPlanRunReader", () => ({
  findPlanRun: h.f.findPlanRun,
  readAuthorizedPlanRun: h.f.readAuthorizedPlanRun,
}));
vi.mock("./AgentPlanSources", () => ({ readPlanSources: h.f.readPlanSources }));
vi.mock("./AgentPlanPage", () => ({
  readPlanContext: h.f.readPlanContext,
  readPlanPage: h.f.readPlanPage,
}));
vi.mock("./AgentPlanControlService", () => ({
  AgentPlanControlService: class {
    public read = h.controls.read;
    public rejectionHistory = h.controls.rejectionHistory;
  },
}));
vi.mock("./AgentPlanControl", () => ({
  isEndedResumable: h.f.isEndedResumable,
}));
vi.mock("./AgentPlanEndedRuns", () => ({
  AgentPlanEndedRuns: class {
    public resume = h.ended.resume;
    public constructor(...args: unknown[]) {
      h.args.ended = args;
    }
  },
}));
vi.mock("./recovery/AgentPlanStartupRecovery", () => ({
  recoverPlanStartup: h.f.recoverPlanStartup,
}));
vi.mock("./AgentPlanStartActions", () => ({
  AgentPlanStartActions: class {
    public play = h.starts.play;
    public owners = h.starts.owners;
    public saveAndPlay = h.starts.saveAndPlay;
    public constructor(...args: unknown[]) {
      h.args.starts = args;
    }
  },
}));
vi.mock("./AgentPlanReferences", () => ({
  validatePlanReferences: h.f.validatePlanReferences,
}));
vi.mock("./AgentServiceAccess", () => ({
  requireAgentAdministrator: h.f.requireAgentAdministrator,
}));
vi.mock("./AgentPlanScripts", () => ({
  AgentPlanScripts: class {
    public readonly isDefault = true;
  },
}));
vi.mock("./AgentPlanConfigurationPins", () => ({
  AgentPlanConfigurationPins: class {
    public pin = (...args: unknown[]): Promise<unknown> =>
      Promise.resolve(args[1]);
  },
}));
vi.mock("./AgentPlanCloning", () => ({
  AgentPlanCloning: class {
    public clone = h.cloning.clone;
  },
}));
vi.mock("./AgentPlanTaskBindings", () => ({
  planTaskBindings: h.f.planTaskBindings,
}));
vi.mock("./diagnosis/AgentPlanTeamReads", () => ({
  AgentPlanTeamReads: class {
    protected readonly dependencies: unknown;
    public constructor(dependencies: unknown) {
      this.dependencies = dependencies;
    }
  },
}));
vi.mock("./AgentPlanTeamService", () => ({
  AgentPlanTeamService: class {
    public scriptApproval = h.teams.scriptApproval;
    public change = h.teams.change;
    public approveScripts = h.teams.approveScripts;
    public history = h.teams.history;
    public recordAdminAction = h.teams.recordAdminAction;
    public recordRunAction = h.teams.recordRunAction;
  },
}));

function plan(overrides: object = {}): Record<string, unknown> {
  return {
    id: "plan",
    ownerId: "owner",
    projectId: "project",
    revision: 4,
    canEdit: true,
    rights: { canRun: true, isAdministrator: false, canReadAllRuns: false },
    ...overrides,
  };
}

function run(overrides: object = {}): Record<string, unknown> {
  return {
    id: "run",
    planId: "plan",
    userId: "user",
    status: "paused",
    ...overrides,
  };
}

type Mock = ReturnType<typeof vi.fn>;

interface Setup {
  readonly service: AgentPlanService;
  readonly dependencies: {
    readonly access: Record<string, Mock>;
    readonly engine: Record<string, Mock>;
    readonly runs: Record<string, Mock>;
    readonly archive: Record<string, Mock>;
    readonly profiles: Record<string, Mock>;
    readonly remoteTargets: Record<string, Mock>;
    readonly plans: Record<string, Mock>;
    readonly tasks: Record<string, Mock>;
  };
}

function setup(overrides: object = {}): Setup {
  const dependencies = {
    access: {
      require: vi.fn(async () => plan()),
      list: vi.fn(async () => [plan()]),
      summaries: vi.fn(async () => ["summary"]),
      team: vi.fn(async () => "team"),
      directory: vi.fn(async () => "directory"),
    },
    accessChanges: {},
    planAudit: {},
    scriptApprovals: {},
    starters: {},
    resumeAdvisor: {},
    engine: {
      stop: vi.fn(async () => {}),
      pause: vi.fn(async () => {}),
      resume: vi.fn(async () => {}),
      stopProject: vi.fn(async () => true),
      shutdown: vi.fn(async () => {}),
    },
    runs: {
      find: vi.fn(async () => "found"),
      acknowledge: vi.fn(async () => "acknowledged"),
      stepAgent: vi.fn(async () => "agent"),
      entries: vi.fn(async () => ["entry"]),
    },
    sleep: vi.fn(),
    archive: {
      sentPrompt: vi.fn(async () => "PROMPT"),
      removeRecordFiles: vi.fn(async () => {}),
    },
    profiles: {
      catalog: vi.fn(async () => ["agent-choice"]),
      userAgentIds: vi.fn(async () => new Set(["hidden-agent"])),
    },
    workspaces: {
      choices: vi.fn(async () => [
        { id: "ws", projectId: "project", kind: "local" },
      ]),
    },
    workspaceCatalog: undefined as unknown,
    remoteTargets: { validate: vi.fn(async () => {}) },
    plans: {
      save: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
      keepOneShot: vi.fn(async () => true),
      list: vi.fn(async () => []),
    },
    preparation: { prepare: vi.fn(async () => "snapshot") },
    tasks: { list: vi.fn(async () => []) },
    ...overrides,
  };
  return {
    dependencies,
    service: new AgentPlanService(double(dependencies)),
  };
}

beforeEach(() => {
  h.f.reviseAgentPlan.mockResolvedValue({ id: "revised" });
  h.f.readAuthorizedPlanRun.mockResolvedValue(run());
  h.f.findPlanRun.mockResolvedValue(run());
  h.f.withRunCommand.mockImplementation((...args: unknown[]) => ({
    ...Object(args[1]),
    command: true,
  }));
  h.controls.read.mockResolvedValue({ issue: null, status: "paused" });
  h.f.readPlanControlRun.mockResolvedValue({ run: run({ status: "stopped" }) });
  h.f.isEndedResumable.mockReturnValue(false);
  h.f.resolvePlanWorkspace.mockResolvedValue({ projectId: "project" });
  h.starts.play.mockResolvedValue(run());
  h.starts.saveAndPlay.mockResolvedValue(run());
  h.teams.scriptApproval.mockResolvedValue("approved");
});

describe("plain reads", () => {
  it("forwards access reads", async () => {
    const { service } = setup();
    expect(await service.team("u", null)).toBe("team");
    expect(await service.visible("u")).toHaveLength(1);
    expect(await service.summaries("u")).toEqual(["summary"]);
    expect(await service.view("u", "plan")).toMatchObject({ id: "plan" });
    expect(await service.detailedView("u", "plan")).toMatchObject({
      scriptApproval: "approved",
    });
    expect(await service.directory("u")).toBe("directory");
  });

  it("forwards team commands", async () => {
    const { service } = setup();
    h.teams.change.mockResolvedValue(2);
    h.teams.approveScripts.mockResolvedValue(["a"]);
    h.teams.history.mockResolvedValue(["h"]);
    expect(await service.changeAccess("u", "p", double({}))).toBe(2);
    expect(await service.approveScripts("u", "p", 1)).toEqual(["a"]);
    expect(await service.history("u", "p")).toEqual(["h"]);
  });
});

describe("run entries", () => {
  it("reads own or all runs by right", async () => {
    const { service, dependencies } = setup();
    await service.runEntries("u", "plan", "newest");
    expect(dependencies.runs.entries).toHaveBeenLastCalledWith(
      "u",
      "plan",
      "newest",
    );
    dependencies.access.require.mockResolvedValue(
      plan({ rights: { canReadAllRuns: true } }),
    );
    await service.runEntries("u", "plan", "oldest");
    expect(dependencies.runs.entries).toHaveBeenLastCalledWith(
      null,
      "plan",
      "oldest",
    );
    dependencies.access.require.mockResolvedValue(plan({ rights: undefined }));
    await service.runEntries("u", "plan", "oldest");
    expect(dependencies.runs.entries).toHaveBeenLastCalledWith(
      "u",
      "plan",
      "oldest",
    );
  });

  it("builds an overview of visible plans only", async () => {
    const { service, dependencies } = setup();
    dependencies.access.list.mockResolvedValue([
      plan({ id: "a", rights: { canReadAllRuns: true } }),
      plan({ id: "b", rights: undefined }),
    ]);
    const overview = await service.runOverview("u", ["a", "b", "hidden"]);
    expect([...overview.keys()]).toEqual(["a", "b"]);
    expect(dependencies.runs.entries).toHaveBeenNthCalledWith(
      1,
      null,
      "a",
      "newest",
    );
    expect(dependencies.runs.entries).toHaveBeenNthCalledWith(
      2,
      "u",
      "b",
      "newest",
    );
  });
});

describe("run control", () => {
  it("reads a run", async () => {
    const { service } = setup();
    expect(await service.run("u", "run")).toEqual(run());
  });

  it("controls the own run and an administrator's foreign run", async () => {
    const { service, dependencies } = setup();
    expect(await service.controlRun("user", "run")).toMatchObject({
      command: true,
    });
    dependencies.access.require.mockResolvedValue(
      plan({ rights: { canRun: true, isAdministrator: true } }),
    );
    expect(await service.controlRun("other", "run")).toMatchObject({
      command: true,
    });
  });

  it("refuses an unknown run, a foreign run and a plan without run right", async () => {
    const { service, dependencies } = setup();
    h.f.findPlanRun.mockResolvedValueOnce(undefined);
    await expect(service.controlRun("user", "run")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
    await expect(service.controlRun("other", "run")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
    dependencies.access.require.mockResolvedValue(
      plan({ rights: { canRun: false } }),
    );
    await expect(service.controlRun("user", "run")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });

  it("stops a run", async () => {
    const { service, dependencies } = setup();
    const journal = vi.fn();
    const result = await service.stop("user", "run", journal as never);
    expect(h.teams.recordRunAction).toHaveBeenCalledWith(
      "user",
      expect.anything(),
      "admin_run_controlled",
      { command: "stop" },
    );
    expect(dependencies.engine.stop).toHaveBeenCalledWith("run", journal);
    expect(result).toMatchObject({ status: "stopped" });
  });

  it("pauses a run", async () => {
    const { service, dependencies } = setup();
    expect(await service.pause("user", "run")).toEqual(run());
    expect(dependencies.engine.pause).toHaveBeenCalledWith("run", undefined);
    dependencies.access.require
      .mockResolvedValueOnce(plan())
      .mockResolvedValueOnce(plan({ rights: { canRun: false } }));
    await expect(service.pause("user", "run")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });
});

describe("resume", () => {
  function resumable(overrides: object): Setup {
    const context = setup();
    h.f.findPlanRun.mockResolvedValue(run(overrides));
    return context;
  }

  it("refuses a plan without run right", async () => {
    const { service, dependencies } = setup();
    dependencies.access.require
      .mockResolvedValueOnce(plan())
      .mockResolvedValueOnce(plan({ rights: { canRun: false } }));
    await expect(service.resume("user", "run")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });

  it("acknowledges a running run of the current revision", async () => {
    const { service } = resumable({
      status: "running",
      stopRequested: false,
      continuation: { planRevision: 4 },
    });
    expect(await service.resume("user", "run")).toBe("acknowledged");
    expect(h.teams.recordAdminAction).toHaveBeenCalledWith(
      "user",
      expect.anything(),
      "admin_run_controlled",
      { runId: "run", command: "resume" },
    );
  });

  it.each([
    [
      {
        status: "running",
        stopRequested: true,
        continuation: { planRevision: 4 },
      },
    ],
    [
      {
        status: "running",
        stopRequested: false,
        continuation: { planRevision: 1 },
      },
    ],
    [{ status: "running", stopRequested: false }],
  ])("does not acknowledge %j", async (overrides) => {
    const { service } = resumable(overrides);
    await expect(service.resume("user", "run")).rejects.toMatchObject({
      code: "plan_run_unavailable",
    });
  });

  it("resumes an ended run", async () => {
    const { service } = resumable({ status: "failed" });
    h.f.isEndedResumable.mockReturnValue(true);
    h.ended.resume.mockResolvedValue("ended");
    expect(await service.resume("user", "run")).toBe("ended");
  });

  it("refuses a run that is not paused", async () => {
    const { service } = resumable({ status: "paused", stopRequested: true });
    await expect(service.resume("user", "run")).rejects.toMatchObject({
      code: "plan_run_unavailable",
    });
    const { service: other } = resumable({ status: "succeeded" });
    await expect(other.resume("user", "run")).rejects.toMatchObject({
      code: "plan_run_unavailable",
    });
  });

  it("refuses a deleted continuation", async () => {
    const { service } = resumable({ status: "paused" });
    h.controls.read.mockResolvedValue({ issue: "plan_continuation_deleted" });
    await expect(service.resume("user", "run")).rejects.toMatchObject({
      code: "plan_continuation_deleted",
    });
  });

  it("resumes a paused run in the engine", async () => {
    const { service, dependencies } = resumable({ status: "paused" });
    const journal = vi.fn();
    expect(await service.resume("user", "run", 1, journal as never)).toEqual(
      run({ status: "paused" }),
    );
    expect(dependencies.engine.resume).toHaveBeenCalledWith(
      "run",
      "snapshot",
      journal,
    );
  });
});

describe("control reads", () => {
  it("reads the control and the rejection history", async () => {
    const { service } = setup();
    expect(await service.control("u", "plan")).toEqual({
      issue: null,
      status: "paused",
    });
    h.controls.rejectionHistory.mockResolvedValue("history");
    expect(await service.startRejections("u", "plan", null)).toBe("history");
  });
});

describe("taskAssignments", () => {
  it("collects visible task bindings", async () => {
    const { service, dependencies } = setup();
    dependencies.plans.list.mockResolvedValue([
      { id: "p1", name: "One", projectId: "a" },
      { id: "p2", name: "Two", projectId: "a" },
      { id: "p3", name: "Three", projectId: "b" },
    ]);
    h.f.planTaskBindings.mockImplementation((value: { id: string }) =>
      value.id === "p3"
        ? []
        : [
            { agentId: "agent", taskId: "t1" },
            { agentId: "hidden-agent", taskId: "t1" },
            { agentId: "agent", taskId: "missing" },
          ],
    );
    dependencies.tasks.list.mockResolvedValue([
      { id: "t1", key: "K-1", title: "Task" },
    ]);
    const result = await service.taskAssignments(double({ userId: "admin" }));
    expect(result).toEqual({
      agent: [
        {
          planId: "p1",
          planName: "One",
          taskId: "t1",
          key: "K-1",
          title: "Task",
        },
        {
          planId: "p2",
          planName: "Two",
          taskId: "t1",
          key: "K-1",
          title: "Task",
        },
      ],
    });
    expect(dependencies.tasks.list).toHaveBeenCalledTimes(1);
    expect(h.f.requireAgentAdministrator).toHaveBeenCalled();
  });
});

describe("project and lifecycle", () => {
  it("stops a project or reports running runs", async () => {
    const { service, dependencies } = setup();
    await service.stopProject("project");
    dependencies.engine.stopProject.mockResolvedValue(false);
    await expect(service.stopProject("project")).rejects.toThrow();
  });

  it("removes run record files when an archive exists", async () => {
    const { service, dependencies } = setup();
    await service.removeRunRecordFiles([]);
    expect(dependencies.archive.removeRecordFiles).toHaveBeenCalledWith([]);
    await new AgentPlanService(
      double({ ...dependencies, archive: undefined }),
    ).removeRunRecordFiles([]);
  });

  it("shuts the engine down", async () => {
    const { service, dependencies } = setup();
    await service.shutdown();
    expect(dependencies.engine.shutdown).toHaveBeenCalled();
  });
});
