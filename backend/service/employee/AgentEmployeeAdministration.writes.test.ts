import { beforeEach, expect, it, vi } from "vitest";

import { AdministrationError } from "@/backend/error/AdministrationError";
import { UsernameTakenError } from "@/backend/error/UserErrors";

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

const avatar = cast<never>({ data: "x" });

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

const inputBase = {
  displayName: "Pica",
  username: "pica",
  position: "Lead",
  avatarColor: null,
  roleId: "r1",
  departments: ["d1"],
  memory: "mem",
  dream: "dream",
  settings: { access: "read_only", disabledToolGroups: [] },
};
const input = cast<never>(inputBase);

/** An input with changed fields. */
function inputWith(change: Record<string, unknown>): never {
  return cast<never>({ ...inputBase, ...change });
}

/** An update whose input has changed fields. */
function updateWith(
  change: Record<string, unknown>,
  inputChange: Record<string, unknown>,
): never {
  return cast<never>({
    revision: 1,
    ...change,
    input: { ...inputBase, memory: null, dream: null, ...inputChange },
  });
}

it("creates an agent with everything it can have", async () => {
  const { service, f } = setup();

  const id = await service.create(
    "actor",
    inputWith({
      hasAdministratorRights: true,
      settings: { access: "full", disabledToolGroups: [] },
    }),
    avatar,
  );

  expect(id).toMatch(/^[0-9a-f-]{36}$/u);
  expect(f.insertAgent).toHaveBeenCalled();
  expect(f.saveMemory).toHaveBeenCalledWith(id, "mem");
  expect(f.saveDream).toHaveBeenCalledWith(id, "dream");
  expect(f.recordAdministratorChange).toHaveBeenCalled();
  expect(mocks.record).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ from: null, to: "full" }),
  );
  expect(f.initialize).toHaveBeenCalled();
  expect(f.upsertAvatar).toHaveBeenCalled();
  expect(f.invalidateUsers).toHaveBeenCalled();
});

it("creates a minimal agent", async () => {
  const { service, f } = setup();

  await service.create(
    "actor",
    inputWith({ departments: [], memory: "", dream: "" }),
    null,
  );

  expect(f.recordAdministratorChange).not.toHaveBeenCalled();
  expect(mocks.record).not.toHaveBeenCalled();
  expect(f.saveMemory).not.toHaveBeenCalled();
  expect(f.saveDream).not.toHaveBeenCalled();
  expect(f.upsertAvatar).not.toHaveBeenCalled();
  expect(mocks.requireDepartments).not.toHaveBeenCalled();
});

it("refuses to create what the person may not", async () => {
  const { service } = setup();

  policyFlag("has", false);
  await expect(service.create("actor", input, null)).rejects.toMatchObject({
    code: "forbidden",
  });
  policyFlag("has", true);
  policyFlag("canAssignRole", false);
  await expect(service.create("actor", input, null)).rejects.toMatchObject({
    code: "forbidden",
  });
  policyFlag("canAssignRole", true);
  policyFlag("canSetMemberships", false);
  await expect(service.create("actor", input, null)).rejects.toMatchObject({
    code: "forbidden",
  });
});

it("saves a changed panel and ends the sessions of a changed access", async () => {
  const { service, f } = setup();
  const change = updateWith(
    { isActive: false },
    {
      hasAdministratorRights: true,
      memory: "mem",
      settings: { access: "full", disabledToolGroups: ["x"] },
    },
  );

  await service.update("actor", "agent", change, avatar);

  expect(f.requireAllowed).not.toHaveBeenCalled();
  expect(f.recordAdministratorChange).toHaveBeenCalled();
  expect(mocks.record).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ from: "read_only", to: "full" }),
  );
  expect(f.edit).toHaveBeenCalledTimes(1);
  expect(f.upsertAvatar).toHaveBeenCalled();
  expect(mocks.requireIdle).toHaveBeenCalled();
  expect(f.setActive).toHaveBeenCalledWith("agent", false);
  expect(f.closeForAgent).toHaveBeenCalledWith("agent");
  expect(f.fitToLimits).toHaveBeenCalledWith("agent");
});

it("ends no session for an unchanged agent and keeps its activity", async () => {
  const { service, f } = setup();
  const change = updateWith({ isActive: true }, {});

  await service.update("actor", "agent", change, null);

  expect(f.requireAllowed).toHaveBeenCalled();
  expect(f.recordAdministratorChange).not.toHaveBeenCalled();
  expect(mocks.record).not.toHaveBeenCalled();
  expect(f.edit).not.toHaveBeenCalled();
  expect(f.setActive).not.toHaveBeenCalled();
  expect(f.closeForAgent).not.toHaveBeenCalled();
});

it("covers the remaining update variants", async () => {
  const { service, f } = setup({ hasSessions: false });
  const toolGroups = {
    hasAdministratorRights: false,
    settings: { access: "read_only", disabledToolGroups: ["x"] },
  };

  await service.update("actor", "agent", updateWith({}, toolGroups), null);
  await service.update(
    "actor",
    "agent",
    updateWith({ isActive: true }, {}),
    null,
  );
  const { service: reactivating } = setup();
  mocks.requireUpdate.mockResolvedValueOnce({
    actor: actorAccount,
    target: { ...target, isActive: false },
    role: { id: "r1" },
    previous: {
      hasAdministratorRights: false,
      access: "read_only",
      disabledToolGroups: [],
    },
  });
  await reactivating.update(
    "actor",
    "agent",
    updateWith({ isActive: true }, {}),
    null,
  );

  expect(f.recordAdministratorChange).not.toHaveBeenCalled();
  expect(f.fitToLimits).toHaveBeenCalledTimes(2);
  expect(mocks.requireIdle).not.toHaveBeenCalled();
});

it("refuses to save over a newer revision", async () => {
  const { service, f } = setup();
  f.employeeUpdate?.mockResolvedValue(false);

  await expect(
    service.update("actor", "agent", updateWith({}, { settings: {} }), null),
  ).rejects.toMatchObject({ code: "conflict" });
});

it("activates and deactivates an agent", async () => {
  const { service, f } = setup();

  await service.setActive("actor", "agent", { isActive: true, revision: 1 });
  expect(mocks.requireIdle).not.toHaveBeenCalled();
  await service.setActive("actor", "agent", { isActive: false, revision: 1 });

  expect(mocks.requireIdle).toHaveBeenCalledTimes(1);
  expect(f.setActive).toHaveBeenCalledTimes(2);
  expect(f.invalidateWorkItems).toHaveBeenCalledTimes(2);

  f.touch?.mockResolvedValue(false);
  await expect(
    service.setActive("actor", "agent", { isActive: true, revision: 1 }),
  ).rejects.toMatchObject({ code: "conflict" });
});

it("replaces and removes the image of an agent", async () => {
  const { service, f } = setup();

  await service.setAvatar("actor", "agent", avatar);
  await service.removeAvatar("actor", "agent");

  expect(f.upsertAvatar).toHaveBeenCalledTimes(1);
  expect(f.updateAvatarReference).toHaveBeenCalledWith(
    "agent",
    expect.objectContaining({ avatarType: "image" }),
  );
  expect(f.deleteAvatar).toHaveBeenCalledWith("agent");
});

it("reads the scope of a removal", async () => {
  const { service } = setup();

  expect(await service.removalScope("actor", "agent")).toEqual({
    agent: { id: "agent", provider: "openrouter" },
    usages: ["usage"],
    isRunning: false,
  });

  policyFlag("canChange", false);
  await expect(service.removalScope("actor", "agent")).rejects.toMatchObject({
    code: "forbidden",
  });
});

it("removes an idle agent with the right revision", async () => {
  const { service, f } = setup();

  await service.remove("actor", "agent", 3);

  expect(f.remove).toHaveBeenCalledWith("agent");
  expect(f.invalidateWorkItems).toHaveBeenCalled();
});

it("refuses a removal by management, of a missing agent and of a stale one", async () => {
  const { service, f } = setup();

  policyFlag("isAdministrator", false);
  await expect(service.remove("actor", "agent", 3)).rejects.toMatchObject({
    code: "forbidden",
  });
  policyFlag("isManagement", false);
  await service.remove("actor", "agent", 3);
  policyFlag("isAdministrator", true);
  await expect(service.remove("actor", "agent", 2)).rejects.toMatchObject({
    code: "conflict",
  });
  f.find?.mockResolvedValue(undefined);
  await expect(service.remove("actor", "agent", 3)).rejects.toMatchObject({
    code: "notFound",
  });
});

it("restores and empties the memory of an agent", async () => {
  const { service, f } = setup();

  await service.restoreMemory("actor", "agent", {
    id: "v",
    expectedRevision: null,
  });
  await service.resetMemory("actor", "agent", cast<never>("memory"));

  expect(f.restore).toHaveBeenCalledWith(
    "agent",
    { id: "v", expectedRevision: null },
    "actor",
  );
  expect(f.reset).toHaveBeenCalledWith("agent", "memory", "actor");

  policyFlag("canChange", false);
  await expect(
    service.restoreMemory("actor", "agent", { id: "v", expectedRevision: 1 }),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    service.resetMemory("actor", "agent", cast<never>("dream")),
  ).rejects.toMatchObject({ code: "forbidden" });
});

it("translates the refusals of a write", async () => {
  const { service, f } = setup();

  f.deleteAvatar?.mockRejectedValueOnce(new UsernameTakenError("x"));
  await expect(service.removeAvatar("actor", "agent")).rejects.toMatchObject({
    code: "usernameTaken",
  });
  f.deleteAvatar?.mockRejectedValueOnce(new AdministrationError("notFound"));
  await expect(service.removeAvatar("actor", "agent")).rejects.toMatchObject({
    code: "notFound",
  });
  f.deleteAvatar?.mockRejectedValueOnce(
    new AdministrationError("lastMembership"),
  );
  await expect(service.removeAvatar("actor", "agent")).rejects.toMatchObject({
    code: "forbidden",
  });
  f.deleteAvatar?.mockRejectedValueOnce(new Error("boom"));
  await expect(service.removeAvatar("actor", "agent")).rejects.toThrow("boom");
});
