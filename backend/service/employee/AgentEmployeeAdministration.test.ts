import { beforeEach, expect, it, vi } from "vitest";

import { AgentEmployeeAdministration } from "./AgentEmployeeAdministration";

const mocks = vi.hoisted(() => {
  const names = [
    "hasGlobalAccess",
    "canEnter",
    "canSee",
    "has",
    "canAssignRole",
    "isHumanAdministratorInAdminMode",
    "canChange",
    "isAdministrator",
    "isManagement",
    "canSetMemberships",
  ] as const;
  const policy = Object.fromEntries(names.map((name) => [name, vi.fn()]));
  return {
    names,
    policy,
    channels: [] as string[],
    list: vi.fn(),
    detail: vi.fn(),
    update: vi.fn(),
    requireChange: vi.fn(),
    record: vi.fn(),
    actor: vi.fn(),
    requireUpdate: vi.fn(),
    requireManagementTarget: vi.fn(),
    requireManagementRole: vi.fn(),
    requireIdle: vi.fn(),
    requireDepartments: vi.fn(),
    requireRole: vi.fn(),
    requireAgentAccount: vi.fn(),
    activeAccount: vi.fn(),
  };
});

vi.mock("@/backend/auth/McpActorContext", () => ({
  accountForChannel: (account: unknown) => account,
}));
vi.mock("@/backend/auth/UserPolicyService", () => ({
  UserPolicyService: class {
    public constructor(channel: string) {
      mocks.channels.push(channel);
      for (const name of mocks.names)
        Object.defineProperty(this, name, { value: mocks.policy[name] });
    }
  },
}));
vi.mock("../management/ManagementPolicy", () => ({
  requireManagementTarget: mocks.requireManagementTarget,
  requireManagementRole: mocks.requireManagementRole,
}));
vi.mock("../AdministrationAccess", () => ({
  activeAccount: mocks.activeAccount,
}));
vi.mock("./AgentAccessLevelChanges", () => ({
  AgentAccessLevelChanges: class {
    public update = mocks.update;
    public requireChange = mocks.requireChange;
    public record = mocks.record;
  },
}));
vi.mock("./AgentEmployeeDirectory", () => ({
  AgentEmployeeDirectory: class {
    public list = mocks.list;
    public detail = mocks.detail;
  },
}));
vi.mock("./AgentEmployeeInput", () => ({
  employeeChange: (input: unknown) => ({ changeOf: input }),
}));
vi.mock("./AgentEmployeeRules", () => ({
  requireAgentAccount: mocks.requireAgentAccount,
  requireDepartments: mocks.requireDepartments,
  requireIdle: mocks.requireIdle,
  requireRole: mocks.requireRole,
}));
vi.mock("./AgentEmployeeSaveAccess", () => ({
  AgentEmployeeSaveAccess: class {
    public actor = mocks.actor;
    public requireUpdate = mocks.requireUpdate;
  },
}));

const actorAccount = { userId: "actor", isActive: true };
const target = { userId: "agent", isActive: true, departments: [] };

function cast<Result>(value: unknown): Result {
  return value as Result;
}

function fakes(): Record<string, ReturnType<typeof vi.fn>> {
  const names = [
    "snapshot",
    "saveAccount",
    "insertAgent",
    "updateAgent",
    "create",
    "saveMemory",
    "saveDream",
    "touch",
    "find",
    "employeeUpdate",
    "remove",
    "deleteAvatar",
    "upsertAvatar",
    "updateAvatarReference",
    "setActive",
    "usages",
    "isRunning",
    "findUser",
    "transaction",
    "models",
    "requireAllowed",
    "details",
    "initialize",
    "fitToLimits",
    "restore",
    "reset",
    "edit",
    "activityList",
    "recordAdministratorChange",
    "isIsolationAvailable",
    "isNativeHostAvailable",
    "environment",
    "closeForAgent",
    "invalidateWorkItems",
    "invalidateUsers",
    "invalidateProjectMembership",
  ];
  return Object.fromEntries(
    names.map((name) => [name, vi.fn(() => Promise.resolve())]),
  );
}

type Fakes = ReturnType<typeof fakes>;

/** The store, repository and authorization the administration writes through. */
function buildAuthorization(f: Fakes): unknown {
  const store = {
    identities: () => ({
      insertAgent: f.insertAgent,
      updateAgent: f.updateAgent,
    }),
    employees: () => ({
      create: f.create,
      saveMemory: f.saveMemory,
      saveDream: f.saveDream,
      touch: f.touch,
      find: f.find,
      update: f.employeeUpdate,
    }),
    removals: () => ({
      remove: f.remove,
      usages: f.usages,
      isRunning: f.isRunning,
    }),
  };
  const repository = {
    snapshot: f.snapshot,
    saveAccount: f.saveAccount,
    employees: () => store,
    users: () => ({
      deleteAvatar: f.deleteAvatar,
      upsertAvatar: f.upsertAvatar,
      updateAvatarReference: f.updateAvatarReference,
      setActive: f.setActive,
    }),
  };
  return {
    snapshot: f.snapshot,
    employees: () => store,
    users: () => ({ findById: f.findUser }),
    transaction: (work: (value: typeof repository) => Promise<void>) =>
      work(repository),
  };
}

function seedFakes(f: Fakes): void {
  f.snapshot?.mockResolvedValue({
    accounts: [actorAccount, target],
    roles: [{ id: "r1" }, { id: "r2" }],
    departments: [{ id: "d1" }],
  });
  f.touch?.mockResolvedValue(true);
  f.find?.mockResolvedValue({ revision: 3 });
  f.employeeUpdate?.mockResolvedValue(true);
  f.findUser?.mockResolvedValue({ displayName: "Pica" });
  f.models?.mockResolvedValue(["model"]);
  f.details?.mockResolvedValue("details");
  f.activityList?.mockResolvedValue(["entry"]);
  f.usages?.mockResolvedValue(["usage"]);
  f.isRunning?.mockResolvedValue(false);
  f.isIsolationAvailable?.mockResolvedValue(true);
  f.isNativeHostAvailable?.mockResolvedValue(true);
  f.environment?.mockResolvedValue({ mcpServers: ["e"] });
}

function setup(
  options: {
    readonly hasEnvironment?: boolean;
    readonly hasSessions?: boolean;
  } = {},
): {
  readonly service: AgentEmployeeAdministration;
  readonly f: Fakes;
} {
  const f = fakes();
  seedFakes(f);
  const environment = {
    isIsolationAvailable: f.isIsolationAvailable,
    isNativeHostAvailable: f.isNativeHostAvailable,
    environment: f.environment,
  };
  const dependencies = cast<
    ConstructorParameters<typeof AgentEmployeeAdministration>[0]
  >({
    authorization: buildAuthorization(f),
    models: { models: f.models, requireAllowed: f.requireAllowed },
    memory: {
      details: f.details,
      initialize: f.initialize,
      fitToLimits: f.fitToLimits,
      restore: f.restore,
      reset: f.reset,
      edit: f.edit,
    },
    activity: {
      list: f.activityList,
      recordAdministratorChange: f.recordAdministratorChange,
    },
    cache: {
      invalidateWorkItems: f.invalidateWorkItems,
      invalidateUsers: f.invalidateUsers,
      invalidateProjectMembership: f.invalidateProjectMembership,
    },
    accessEnvironment:
      options.hasEnvironment === false ? undefined : environment,
    sessions:
      options.hasSessions === false
        ? undefined
        : { closeForAgent: f.closeForAgent },
  });
  return { service: new AgentEmployeeAdministration(dependencies), f };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.channels.length = 0;
  for (const name of mocks.names) mocks.policy[name]?.mockReturnValue(true);
  mocks.activeAccount.mockReturnValue(actorAccount);
  mocks.requireAgentAccount.mockReturnValue(target);
  mocks.requireRole.mockReturnValue({ id: "r1" });
  mocks.actor.mockReturnValue(actorAccount);
  mocks.detail.mockResolvedValue({ id: "agent", provider: "openrouter" });
  mocks.list.mockResolvedValue([{ id: "agent" }]);
  mocks.requireUpdate.mockResolvedValue({
    actor: actorAccount,
    target,
    role: { id: "r1" },
    previous: {
      hasAdministratorRights: false,
      access: "read_only",
      disabledToolGroups: [],
    },
  });
});

function policyFlag(name: (typeof mocks.names)[number], value: boolean): void {
  mocks.policy[name]?.mockReturnValue(value);
}

it("builds a copy for another channel", () => {
  const { service } = setup();

  expect(service.forChannel("mcp")).toBeInstanceOf(AgentEmployeeAdministration);
  expect(mocks.channels.at(-1)).toBe("mcp");
  expect(mocks.channels[0]).toBe("ui");
});

it("changes the access level through the audit transaction", async () => {
  const { service } = setup();
  mocks.update.mockResolvedValue(true);

  const repository = cast<never>({ employees: () => "store" });
  expect(
    await service.updateAccessLevel(
      repository,
      cast<never>(actorAccount),
      cast<never>({}),
    ),
  ).toBe(true);
});

it("requires a global administrator", async () => {
  const { service } = setup();
  await service.requireAdministrator("actor");

  policyFlag("hasGlobalAccess", false);
  await expect(service.requireAdministrator("actor")).rejects.toMatchObject({
    code: "forbidden",
  });
  await expect(service.requireAdministrator("ghost")).rejects.toMatchObject({
    code: "forbidden",
  });
});

it("lists the full panels of the visible agents", async () => {
  const { service } = setup();
  mocks.list.mockImplementation(
    (...[, isVisible]: [unknown, (account: unknown) => boolean]) => {
      expect(isVisible(target)).toBe(true);
      return Promise.resolve([{ id: "agent" }]);
    },
  );

  expect(await service.employees("actor")).toEqual([
    { id: "agent", provider: "openrouter" },
  ]);

  policyFlag("canEnter", false);
  await expect(service.employees("actor")).rejects.toMatchObject({
    code: "forbidden",
  });
});

it("offers the roles the person may assign", async () => {
  const { service } = setup();
  mocks.policy.canAssignRole?.mockImplementation(
    (...[, role]: [unknown, { id: string }]) => role.id === "r2",
  );

  expect(await service.choices("actor")).toEqual({
    roles: [{ id: "r2" }],
    departments: [{ id: "d1" }],
  });

  policyFlag("has", false);
  await expect(service.choices("actor")).rejects.toMatchObject({
    code: "forbidden",
  });
});

it("builds the agents tab", async () => {
  const { service } = setup();
  mocks.list.mockImplementation(
    (...[, isVisible]: [unknown, (account: unknown) => boolean]) => {
      isVisible(target);
      return Promise.resolve([]);
    },
  );

  expect(await service.page("actor")).toEqual({
    agents: [],
    models: ["model"],
    canCreate: true,
    canAssignAdministratorRights: true,
  });

  policyFlag("has", false);
  expect(await service.page("actor")).toMatchObject({
    models: [],
    canCreate: false,
  });

  policyFlag("canEnter", false);
  await expect(service.page("actor")).rejects.toMatchObject({
    code: "forbidden",
  });
});

it("reads the panel of one agent with the environment of its provider", async () => {
  const { service, f } = setup();
  policyFlag("isManagement", false);

  const detail = await service.detail("actor", "agent");

  expect(detail).toMatchObject({
    memoryDetails: "details",
    activity: ["entry"],
    canEdit: true,
    canChangeAccess: true,
    canAssignYolo: true,
    accessEnvironment: { mcpServers: ["e"] },
  });
  expect(f.environment).toHaveBeenCalledWith("openrouter");
});

it("reads the environment of an agent with an unknown provider", async () => {
  const { service, f } = setup();
  mocks.detail.mockResolvedValue({ id: "agent", provider: "nowhere" });

  await service.detail("actor", "agent");

  expect(f.environment).toHaveBeenCalledWith(null);
});

it("shows management only whether isolation and the native host exist", async () => {
  const { service } = setup();
  policyFlag("isAdministrator", false);

  const detail = await service.detail("actor", "agent");

  expect(detail.accessEnvironment).toEqual({
    isIsolationAvailable: true,
    isNativeHostAvailable: true,
    mcpServers: [],
  });
});

it("shows no environment on a host without an access environment", async () => {
  const { service } = setup({ hasEnvironment: false });
  const management = setup({ hasEnvironment: false });
  policyFlag("isAdministrator", false);

  expect(
    (await management.service.detail("actor", "agent")).accessEnvironment,
  ).toEqual({
    isIsolationAvailable: false,
    isNativeHostAvailable: false,
    mcpServers: [],
  });
  policyFlag("isManagement", false);
  expect((await service.detail("actor", "agent")).accessEnvironment).toEqual({
    isIsolationAvailable: false,
    isNativeHostAvailable: false,
    mcpServers: [],
  });
});

it("hides an agent the person may not see", async () => {
  const { service } = setup();
  policyFlag("canSee", false);

  await expect(service.detail("actor", "agent")).rejects.toMatchObject({
    code: "notFound",
  });
  await expect(service.voiceSampleName("actor", "agent")).rejects.toMatchObject(
    {
      code: "notFound",
    },
  );
});

it("gives the name for the voice sample", async () => {
  const { service, f } = setup();

  expect(await service.voiceSampleName("actor", "agent")).toBe("Pica");

  f.findUser?.mockResolvedValue(undefined);
  await expect(service.voiceSampleName("actor", "agent")).rejects.toMatchObject(
    {
      code: "notFound",
    },
  );
  policyFlag("canChange", false);
  await expect(service.voiceSampleName("actor", "agent")).rejects.toMatchObject(
    {
      code: "forbidden",
    },
  );
});
