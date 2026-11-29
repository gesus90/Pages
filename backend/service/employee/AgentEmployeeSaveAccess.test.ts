import { beforeEach, expect, it, vi } from "vitest";

import { AgentEmployeeSaveAccess } from "./AgentEmployeeSaveAccess";

import type { Mock } from "vitest";
import type { AgentEmployeeInput } from "./AgentEmployeeInput";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const mocks = vi.hoisted(() => ({
  accountForChannel: vi.fn(),
  activeAccount: vi.fn(),
  requireAdministration: vi.fn(),
  requireManagementTarget: vi.fn(),
  requireAgentAccount: vi.fn(),
  requireDepartments: vi.fn(),
  requireRole: vi.fn(),
  sameDepartments: vi.fn(),
}));

vi.mock("@/backend/auth/McpActorContext", () => ({
  accountForChannel: mocks.accountForChannel,
}));
vi.mock("../AdministrationAccess", () => ({
  activeAccount: mocks.activeAccount,
  requireAdministration: mocks.requireAdministration,
}));
vi.mock("../management/ManagementPolicy", () => ({
  requireManagementTarget: mocks.requireManagementTarget,
}));
vi.mock("./AgentEmployeeRules", () => ({
  requireAgentAccount: mocks.requireAgentAccount,
  requireDepartments: mocks.requireDepartments,
  requireRole: mocks.requireRole,
  sameDepartments: mocks.sameDepartments,
}));

const previous = {
  connectionId: "c1",
  model: "m1",
  reasoningEffort: null,
  access: "read_only",
  disabledToolGroups: [],
};

function inputOf(
  overrides: object = {},
  settings: object = {},
): AgentEmployeeInput {
  return stub<AgentEmployeeInput>({
    roleId: "r1",
    departments: ["d1"],
    hasAdministratorRights: undefined,
    settings: { ...previous, ...settings },
    ...overrides,
  });
}

interface Doubles {
  readonly access: AgentEmployeeSaveAccess;
  readonly policy: Record<string, Mock>;
  readonly levels: Record<string, Mock>;
  readonly models: Record<string, Mock>;
  readonly repository: unknown;
}

function setup(
  options: {
    isAdministrator?: boolean;
    targetRole?: string;
    found?: boolean;
  } = {},
): Doubles {
  const policy = {
    isHumanAdministratorInAdminMode: vi.fn(() => true),
    canChange: vi.fn(() => true),
    isAdministrator: vi.fn(() => options.isAdministrator ?? true),
    canAssignRole: vi.fn(() => true),
    canSetMemberships: vi.fn(() => true),
  };
  const levels = {
    requireChange: vi.fn(async () => undefined),
    requireToolGroupChange: vi.fn(),
  };
  const models = { requireAllowed: vi.fn(async () => undefined) };
  const repository = {
    snapshot: vi.fn(async () => "snapshot"),
    employees: () => ({
      employees: () => ({
        find: async () => (options.found === false ? null : previous),
      }),
    }),
  };
  mocks.requireAgentAccount.mockReturnValue({
    role: { id: options.targetRole ?? "r1" },
    departments: ["d1"],
  });
  const access = new AgentEmployeeSaveAccess(
    "web" as never,
    policy as never,
    levels as never,
    models as never,
  );
  return { access, policy, levels, models, repository };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.activeAccount.mockReturnValue("account");
  mocks.accountForChannel.mockReturnValue("actor");
  mocks.requireRole.mockReturnValue({ id: "r1" });
  mocks.sameDepartments.mockReturnValue(true);
});

it("adapts the account to the channel without a grant change", () => {
  const { access, policy } = setup();

  expect(access.actor("snapshot" as never, "u1", inputOf())).toBe("actor");
  expect(policy.isHumanAdministratorInAdminMode).not.toHaveBeenCalled();
  expect(mocks.accountForChannel).toHaveBeenCalledWith("account", "web");
});

it("checks the admin mode for a grant change", () => {
  const { access, policy } = setup();

  access.actor(
    "snapshot" as never,
    "u1",
    inputOf({ hasAdministratorRights: true }),
  );

  expect(policy.isHumanAdministratorInAdminMode).toHaveBeenCalledWith(
    "account",
  );
  expect(mocks.requireAdministration).toHaveBeenCalledWith(true);
});

it("authorizes an unchanged update", async () => {
  const { access, repository, levels, models } = setup();

  const result = await access.requireUpdate(
    repository as never,
    "u1",
    "a1",
    inputOf(),
  );

  expect(result).toMatchObject({ actor: "actor", previous });
  expect(mocks.requireManagementTarget).not.toHaveBeenCalled();
  expect(mocks.requireDepartments).not.toHaveBeenCalled();
  expect(models.requireAllowed).not.toHaveBeenCalled();
  expect(levels.requireChange).toHaveBeenCalledWith(
    "actor",
    "read_only",
    "read_only",
  );
  expect(levels.requireToolGroupChange).toHaveBeenCalledWith("actor", [], []);
});

it("checks management target, role and departments for changes", async () => {
  mocks.sameDepartments.mockReturnValue(false);
  const { access, repository, policy } = setup({
    isAdministrator: false,
    targetRole: "other",
  });

  await access.requireUpdate(repository as never, "u1", "a1", inputOf());

  expect(mocks.requireManagementTarget).toHaveBeenCalledWith(
    "actor",
    expect.anything(),
    "r1",
  );
  expect(policy.canAssignRole).toHaveBeenCalled();
  expect(mocks.requireDepartments).toHaveBeenCalledWith("snapshot", ["d1"]);
  expect(policy.canSetMemberships).toHaveBeenCalled();
});

it("treats an agent without a role as a role change", async () => {
  const { access, repository, policy } = setup();
  mocks.requireAgentAccount.mockReturnValue({ role: null, departments: [] });

  await access.requireUpdate(repository as never, "u1", "a1", inputOf());

  expect(policy.canAssignRole).toHaveBeenCalled();
});

it("refuses an agent that is gone", async () => {
  const { access, repository } = setup({ found: false });

  await expect(
    access.requireUpdate(repository as never, "u1", "a1", inputOf()),
  ).rejects.toMatchObject({ code: "notFound" });
});

it.each([
  { connectionId: "c2" },
  { model: "m2" },
  { reasoningEffort: "high" },
  { access: "yolo" },
])("checks the model when a grant change also sets %j", async (change) => {
  const { access, repository, models } = setup();

  await access.requireUpdate(
    repository as never,
    "u1",
    "a1",
    inputOf({ hasAdministratorRights: true }, change),
  );

  expect(models.requireAllowed).toHaveBeenCalledWith("u1", expect.anything());
});

it("skips the model check for a grant change without a new model", async () => {
  const { access, repository, models } = setup();

  await access.requireUpdate(
    repository as never,
    "u1",
    "a1",
    inputOf({ hasAdministratorRights: true }),
  );

  expect(models.requireAllowed).not.toHaveBeenCalled();
});
