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
      recordAdminAction: fn(),
      recordRunAction: fn(),
    },
    controls: { read: fn() },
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
      readPlanControlRun: fn(),
      findPlanRun: fn(),
      readAuthorizedPlanRun: fn(),
      readPlanSources: fn(),
      readPlanContext: fn(),
      readPlanPage: fn(),
      isEndedResumable: fn(),
      recoverPlanStartup: fn(),
      validatePlanReferences: fn(),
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
  },
}));
vi.mock("./AgentPlanControl", () => ({
  isEndedResumable: h.f.isEndedResumable,
}));
vi.mock("./AgentPlanEndedRuns", () => ({
  AgentPlanEndedRuns: class {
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
  requireAgentAdministrator: vi.fn(),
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
  planTaskBindings: vi.fn(),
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
  readonly dependencies: Record<
    | "access"
    | "engine"
    | "runs"
    | "archive"
    | "profiles"
    | "remoteTargets"
    | "plans"
    | "tasks",
    Record<string, Mock>
  >;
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

describe("construction and channels", () => {
  it("wires the ended-run callbacks", async () => {
    const { dependencies } = setup();
    const [wiring] = h.args.ended as [
      {
        findRun: (id: string) => unknown;
        readRun: (user: string, id: string) => unknown;
        acknowledge: (value: unknown, journal: unknown) => unknown;
        control: (user: string, id: string) => unknown;
      },
    ];
    expect(await wiring.findRun("r")).toBe("found");
    expect(dependencies.runs.find).toHaveBeenCalledWith("r");
    expect(await wiring.readRun("u", "r")).toEqual(run());
    expect(await wiring.acknowledge("run", "journal")).toBe("acknowledged");
    expect(await wiring.control("u", "p")).toEqual({
      issue: null,
      status: "paused",
    });
  });

  it("revises for the start actions", async () => {
    setup();
    const [wiring] = h.args.starts as [
      { revise: (user: string, id: string, input: unknown) => unknown },
    ];
    expect(await wiring.revise("u", "id", {})).toEqual({ id: "revised" });
  });

  it("creates a plan service for another channel", () => {
    const { service } = setup();
    h.f.planDependenciesForChannel.mockReturnValue(setup().dependencies);
    expect(service.forChannel("mcp")).toBeInstanceOf(AgentPlanService);
  });
});

describe("recovery and locks", () => {
  it("recovers interrupted runs and cleans temporary directories", async () => {
    const { service, dependencies } = setup();
    await service.recoverInterruptedRuns();
    expect(h.f.recoverPlanStartup).toHaveBeenCalledWith(
      dependencies,
      new Set(),
    );
    const finder = h.f.cleanupOrphanedPlanTemporaryDirectories.mock
      .calls[0][0] as (id: string) => unknown;
    expect(await finder("r")).toBe("found");
    await service.recoverInterruptedRuns(new Set(["x"]));
    expect(h.f.recoverPlanStartup).toHaveBeenLastCalledWith(
      dependencies,
      new Set(["x"]),
    );
  });

  it("releases workspace locks", async () => {
    const { service, dependencies } = setup();
    await service.releaseWorkspaceLocks("u", "r");
    expect(h.f.releasePlanWorkspaceLocks).toHaveBeenCalledWith(
      dependencies,
      "u",
      "r",
      {},
    );
    await service.releaseWorkspaceLocks("u", "r", { planId: "p" });
  });

  it("decides a workspace cleanup", async () => {
    const { service, dependencies } = setup();
    await service.decideWorkspaceCleanup("u", double({ a: 1 }));
    expect(h.f.decideWorkspaceCleanup).toHaveBeenCalledWith(dependencies, "u", {
      a: 1,
    });
  });
});

describe("prompt", () => {
  it("returns the sent prompt", async () => {
    const { service, dependencies } = setup();
    expect(await service.prompt("u", "r", "s")).toBe("PROMPT");
    // Repeated reads keep the continuation of the archive read counted above the refusals.
    expect(await service.prompt("u", "r", "s")).toBe("PROMPT");
    expect(await service.prompt("u", "r", "s")).toBe("PROMPT");
    expect(dependencies.archive.sentPrompt).toHaveBeenCalledWith("u", {
      planRunId: "r",
      stepId: "s",
      agentId: "agent",
    });
  });

  it("is denied without an agent for the node", async () => {
    const { dependencies } = setup();
    dependencies.runs.stepAgent.mockResolvedValue(null);
    await expect(denied(dependencies)).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });

  it("is denied without an archive", async () => {
    const { dependencies } = setup();
    await expect(
      denied({ ...dependencies, archive: undefined }),
    ).rejects.toMatchObject({ code: "plan_access_denied" });
  });

  it("is denied without a stored prompt", async () => {
    const { dependencies } = setup();
    dependencies.archive.sentPrompt.mockResolvedValue(null);
    await expect(denied(dependencies)).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });
});

function denied(dependencies: object): Promise<string> {
  return new AgentPlanService(double(dependencies)).prompt("u", "r", "s");
}

describe("page, context and sources", () => {
  it("reads the page and the context", async () => {
    const { service, dependencies } = setup();
    h.f.readPlanPage.mockResolvedValue("page");
    h.f.readPlanContext.mockResolvedValue("context");
    expect(await service.page("u", double({}))).toBe("page");
    expect(await service.context("u", double({}))).toBe("context");
    expect(h.f.readPlanPage).toHaveBeenCalledWith(
      {
        service,
        runs: dependencies.runs,
        remoteTargets: dependencies.remoteTargets,
      },
      "u",
      {},
    );
  });

  it("reads sources of a known workspace", async () => {
    const { service } = setup();
    h.f.readPlanSources.mockResolvedValue("sources");
    expect(await service.sources("u", "ws")).toBe("sources");
    await expect(service.sources("u", "zz")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });

  it("lists agents and workspaces", async () => {
    const { service, dependencies } = setup();
    expect(await service.agents("u", "ws")).toEqual(["agent-choice"]);
    expect(dependencies.profiles.catalog).toHaveBeenCalledWith("u", "project");
    const choices = { choices: vi.fn(async () => ["catalog"]) };
    const withCatalog = setup({ workspaceCatalog: choices });
    expect(await withCatalog.service.workspaces("u")).toEqual(["catalog"]);
    expect(await service.workspaces("u")).toHaveLength(1);
  });
});

describe("checkNodes", () => {
  it("validates nodes of a local workspace", async () => {
    const { service, dependencies } = setup();
    await service.checkNodes("u", "ws", []);
    const pinned = h.f.validatePlanReferences.mock.calls[0][2] as {
      executionTarget?: unknown;
      projectId: string;
    };
    expect(pinned.projectId).toBe("project");
    expect(pinned.executionTarget).toBeUndefined();
    expect(dependencies.remoteTargets.validate).toHaveBeenCalled();
  });

  it("targets a remote workspace and tolerates missing remote targets", async () => {
    const remote = setup({
      workspaces: {
        choices: vi.fn(async () => [
          { id: "ws", projectId: "project", kind: "remote" },
        ]),
      },
      remoteTargets: undefined,
    });
    await remote.service.checkNodes("u", "ws", []);
    const pinned = h.f.validatePlanReferences.mock.calls[0][2] as {
      executionTarget: unknown;
    };
    expect(pinned.executionTarget).toEqual({
      kind: "remote",
      workspaceId: "ws",
    });
  });
});

describe("save", () => {
  it("creates a plan without administrator record", async () => {
    const { service, dependencies } = setup();
    expect(await service.save("u", null, {})).toBe("revised");
    expect(dependencies.plans.save).toHaveBeenCalledWith(
      { id: "revised" },
      true,
      undefined,
      "u",
    );
    expect(h.teams.recordAdminAction).not.toHaveBeenCalled();
  });

  it("updates a plan, wraps the journal and records the action", async () => {
    const { service, dependencies } = setup();
    const journal = vi.fn(async () => {});
    await service.save("u", "plan", {}, journal);
    const [, , wrapped] = dependencies.plans.save.mock.calls[0] as unknown as [
      unknown,
      unknown,
      (transaction: unknown) => Promise<void>,
    ];
    await wrapped("transaction");
    expect(journal).toHaveBeenCalledWith("transaction", "revised");
    expect(h.teams.recordAdminAction).toHaveBeenCalledWith(
      "u",
      expect.objectContaining({ id: "plan" }),
      "admin_saved",
    );
  });

  it("resolves the workspace of a revision through the dependencies", async () => {
    const { service, dependencies } = setup();
    await service.save("u", null, {});
    const [, options] = h.f.reviseAgentPlan.mock.calls[0] as [
      unknown,
      { resolveWorkspace: (user: string, value: object) => unknown },
    ];
    expect(await options.resolveWorkspace("u", { id: "x" })).toEqual({
      projectId: "project",
    });
    expect(h.f.resolvePlanWorkspace).toHaveBeenCalledWith(dependencies, "u", {
      id: "x",
    });
  });

  it("saves settings through the settings service", async () => {
    const { service } = setup();
    h.settings.save.mockResolvedValue(7);
    expect(await service.saveSettings("u", "p", double({}))).toBe(7);
    const [{ revise }] = h.args.settings as [
      { revise: (user: string, id: string, input: unknown) => unknown },
    ];
    expect(await revise("u", "p", {})).toEqual({ id: "revised" });
  });
});

describe("clone, remove, keep", () => {
  it("clones a readable plan", async () => {
    const { service } = setup();
    h.cloning.clone.mockResolvedValue("clone");
    expect(await service.clone("u", "plan", double({}))).toBe("clone");
    expect(h.f.requireManagementPlanAccess).toHaveBeenCalledWith(
      false,
      plan(),
      null,
    );
    const { dependencies, service: all } = setup();
    dependencies.access.require.mockResolvedValue(
      plan({ rights: { canReadAllRuns: true } }),
    );
    await all.clone("u", "plan", double({}));
    expect(h.f.requireManagementPlanAccess).toHaveBeenLastCalledWith(
      true,
      expect.anything(),
      null,
    );
  });

  it("lets owners and administrators remove a plan", async () => {
    const { service, dependencies } = setup();
    await service.remove("owner", "plan");
    expect(dependencies.plans.remove).toHaveBeenCalledWith(
      "plan",
      "owner",
      undefined,
    );
    dependencies.access.require.mockResolvedValue(
      plan({ rights: { isAdministrator: true } }),
    );
    await service.remove("admin", "plan");
    expect(dependencies.plans.remove).toHaveBeenLastCalledWith(
      "plan",
      null,
      undefined,
    );
    expect(h.teams.recordAdminAction).toHaveBeenLastCalledWith(
      "admin",
      expect.anything(),
      "admin_deleted",
    );
  });

  it("refuses removal by others", async () => {
    const { service } = setup();
    await expect(service.remove("other", "plan")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });

  it("keeps a one-time plan for editors only", async () => {
    const { service, dependencies } = setup();
    expect(await service.keep("u", "plan", { revision: 1 })).toBe(true);
    expect(dependencies.plans.keepOneShot).toHaveBeenCalledWith("plan", {
      revision: 1,
      editorId: "u",
    });
    dependencies.access.require.mockResolvedValue(plan({ canEdit: false }));
    await expect(
      service.keep("u", "plan", { revision: 1 }),
    ).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });
});

describe("starting", () => {
  it("plays and records the start", async () => {
    const { service } = setup();
    expect(await service.play("u", "plan", 1)).toEqual(run());
    expect(h.teams.recordRunAction).toHaveBeenCalledWith(
      "u",
      run(),
      "admin_started",
    );
    expect(h.f.requireManagementScriptExecution).toHaveBeenCalledWith(
      false,
      expect.anything(),
    );
    await service.playReplacing("u", "plan");
    const withRights = setup();
    withRights.dependencies.access.require.mockResolvedValue(
      plan({ rights: { canReadAllRuns: true } }),
    );
    await withRights.service.play("u", "plan");
    expect(h.f.requireManagementScriptExecution).toHaveBeenLastCalledWith(
      true,
      expect.anything(),
    );
  });

  it("lists start owners and saves and plays", async () => {
    const { service, dependencies } = setup();
    h.starts.owners.mockResolvedValue(["owner"]);
    expect(await service.startOwners("u", "plan")).toEqual(["owner"]);
    expect(await service.saveAndPlay("u", "plan", { x: 1 })).toEqual(run());
    dependencies.access.require.mockResolvedValue(
      plan({ rights: { canReadAllRuns: true } }),
    );
    await service.saveAndPlay("u", "plan", {});
    expect(h.f.requireManagementScriptExecution).toHaveBeenLastCalledWith(
      true,
      {},
    );
  });
});
