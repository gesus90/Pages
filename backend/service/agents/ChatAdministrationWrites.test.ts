import { beforeEach, describe, expect, it, vi } from "vitest";

import { applyChatAdministration } from "./ChatAdministrationWrites";

import type { AgentAdministrationContext } from "./AgentAdministrationContext";

const requireAgentConfirmation = vi.hoisted(() => vi.fn());
vi.mock("./AgentConfirmation", () => ({ requireAgentConfirmation }));

const ROLE = {
  id: "r1",
  name: "Editor",
  rank: 1,
  departmentBound: false,
  permissions: ["manage_users", "write"],
};
const SORTED_ROLE = { ...ROLE, permissions: ["manage_users", "write"] };

interface Mocks {
  readonly context: AgentAdministrationContext;
  readonly administration: Record<string, ReturnType<typeof vi.fn>>;
  readonly groups: Record<string, ReturnType<typeof vi.fn>>;
  readonly updateAccessLevel: ReturnType<typeof vi.fn>;
  readonly findById: ReturnType<typeof vi.fn>;
  readonly findAllUsers: ReturnType<typeof vi.fn>;
}

function fixture(
  overrides: { employees?: boolean; channel?: string } = {},
): Mocks {
  const administration = {
    createUser: vi.fn(async () => ({ temporaryPassword: "pw" })),
    resetPassword: vi.fn(async () => ({ temporaryPassword: "pw2" })),
    setAdministrator: vi.fn(async () => {}),
    setActive: vi.fn(async () => {}),
    saveDepartment: vi.fn(async () => {}),
    deleteDepartment: vi.fn(async () => {}),
    saveRole: vi.fn(async () => {}),
    deleteRole: vi.fn(async () => {}),
  };
  const groups = {
    saveGroup: vi.fn(async () => {}),
    deleteGroup: vi.fn(async () => {}),
  };
  const updateAccessLevel = vi.fn(async () => true);
  const findById = vi.fn(async () => ({ username: "bob" }));
  const findAllUsers = vi.fn(async () => [{ id: "new", username: "alice" }]);
  const context = {
    channel: overrides.channel ?? "chat",
    database: {},
    actor: { id: "admin" },
    administration,
    groups,
    employees:
      overrides.employees === false ? undefined : () => ({ updateAccessLevel }),
    repository: {
      users: () => ({ findById, findAll: findAllUsers }),
      groups: () => ({
        findAll: async () => [
          { id: "g1", name: "Team", memberIds: ["u2", "u1"] },
        ],
      }),
    },
    snapshot: {
      accounts: [
        {
          userId: "admin",
          isAdmin: true,
          isActive: true,
          departments: ["d1"],
          role: { id: "r1" },
        },
        {
          userId: "u1",
          isAdmin: false,
          isActive: true,
          departments: ["d1"],
          role: null,
        },
      ],
      departments: [{ id: "d1", name: "Dev" }],
      roles: [ROLE],
    },
  } as unknown as AgentAdministrationContext;
  return {
    context,
    administration,
    groups,
    updateAccessLevel,
    findById,
    findAllUsers,
  };
}

const user = {
  confirmation: "DELETE",
  username: "alice",
  firstName: "A",
  lastName: "B",
  email: null,
  roleId: null,
  isAdmin: false,
  departmentIds: ["d2", "d1"],
};

beforeEach(() => {
  requireAgentConfirmation.mockReset();
  requireAgentConfirmation.mockResolvedValue(undefined);
});

it("rejects a channel other than chat", async () => {
  const { context } = fixture({ channel: "mcp" });
  await expect(
    applyChatAdministration(context, "admin.groups.create", {}),
  ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

describe("applyChatAdministration: access level", () => {
  const parameters = {
    agentId: "u1",
    access: "yolo",
    expectedAccess: "read_only",
  };

  it("changes the level", async () => {
    const { context, updateAccessLevel } = fixture();
    await expect(
      applyChatAdministration(
        context,
        "admin.agents.setAccessLevel",
        parameters,
      ),
    ).resolves.toEqual({
      result: {
        id: "u1",
        targetType: "person",
        changed: true,
        affectedUserIds: ["u1"],
      },
    });
    expect(updateAccessLevel).toHaveBeenCalled();
  });

  it("reports no change", async () => {
    const { context, updateAccessLevel } = fixture();
    updateAccessLevel.mockResolvedValue(false);
    const { result } = await applyChatAdministration(
      context,
      "admin.agents.setAccessLevel",
      parameters,
    );
    expect(result.affectedUserIds).toEqual([]);
  });

  it.each([
    [{ employees: false }, parameters],
    [{}, { ...parameters, access: "workspace" }],
    [{}, { ...parameters, expectedAccess: "bogus" }],
  ])("rejects invalid input %#", async (options, input) => {
    const { context } = fixture(options);
    await expect(
      applyChatAdministration(context, "admin.agents.setAccessLevel", input),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });
});

describe("applyChatAdministration: create user", () => {
  it("creates the account with a one-time password", async () => {
    const { context, administration } = fixture();
    const mutation = await applyChatAdministration(
      context,
      "admin.users.create",
      user,
    );
    expect(mutation.temporaryPassword).toEqual({
      userId: "new",
      username: "alice",
      temporaryPassword: "pw",
    });
    expect(administration.createUser).toHaveBeenCalledWith(
      "admin",
      expect.objectContaining({
        roleId: null,
        departments: ["d1", "d2"],
      }),
    );
  });

  it("passes a role and an email", async () => {
    const { context, administration } = fixture();
    await applyChatAdministration(context, "admin.users.create", {
      ...user,
      roleId: "r1",
      email: "a@b.c",
    });
    expect(administration.createUser).toHaveBeenCalledWith(
      "admin",
      expect.objectContaining({ roleId: "r1", email: "a@b.c" }),
    );
  });

  it("rejects an invalid email", async () => {
    const { context } = fixture();
    await expect(
      applyChatAdministration(context, "admin.users.create", {
        ...user,
        email: 5,
      }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it("fails when the created account is missing", async () => {
    const { context, findAllUsers } = fixture();
    findAllUsers.mockResolvedValue([]);
    await expect(
      applyChatAdministration(context, "admin.users.create", user),
    ).rejects.toThrow("missing");
  });
});

describe("applyChatAdministration: reset password", () => {
  it("resets and returns the receipt", async () => {
    const { context } = fixture();
    const mutation = await applyChatAdministration(
      context,
      "admin.users.resetPassword",
      { userId: "u1", confirmation: "DELETE" },
    );
    expect(mutation.temporaryPassword).toEqual({
      userId: "u1",
      username: "bob",
      temporaryPassword: "pw2",
    });
  });

  it("rejects an unknown user", async () => {
    const { context, findById } = fixture();
    findById.mockResolvedValue(null);
    await expect(
      applyChatAdministration(context, "admin.users.resetPassword", {
        userId: "x",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("applyChatAdministration: administrator and active flags", () => {
  it("changes the administrator flag", async () => {
    const { context, administration } = fixture();
    const { result } = await applyChatAdministration(
      context,
      "admin.users.setAdministrator",
      { userId: "u1", isAdmin: true, expectedIsAdmin: false },
    );
    expect(result.changed).toBe(true);
    expect(administration.setAdministrator).toHaveBeenCalledWith(
      "admin",
      "u1",
      true,
    );
  });

  it("changes the active flag", async () => {
    const { context, administration } = fixture();
    await applyChatAdministration(context, "admin.users.setActive", {
      userId: "u1",
      isActive: false,
      expectedIsActive: true,
    });
    expect(administration.setActive).toHaveBeenCalledWith("admin", "u1", false);
  });

  it("skips an unchanged value", async () => {
    const { context, administration } = fixture();
    const { result } = await applyChatAdministration(
      context,
      "admin.users.setActive",
      { userId: "u1", isActive: true, expectedIsActive: true },
    );
    expect(result.changed).toBe(false);
    expect(result.affectedUserIds).toEqual([]);
    expect(administration.setActive).not.toHaveBeenCalled();
  });

  it("conflicts on a stale expectation", async () => {
    const { context } = fixture();
    await expect(
      applyChatAdministration(context, "admin.users.setAdministrator", {
        userId: "u1",
        isAdmin: true,
        expectedIsAdmin: true,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("applyChatAdministration: groups", () => {
  it("creates a group", async () => {
    const { context, groups } = fixture();
    const { result } = await applyChatAdministration(
      context,
      "admin.groups.create",
      { name: "G", memberIds: ["b", "a"] },
    );
    expect(result.affectedUserIds).toEqual(["a", "b"]);
    expect(groups.saveGroup).toHaveBeenCalled();
  });

  it("deletes a group and names its members", async () => {
    const { context, groups } = fixture();
    const { result } = await applyChatAdministration(
      context,
      "admin.groups.delete",
      {
        groupId: "g1",
        expectedName: "Team",
        expectedMemberIds: ["u1", "u2"],
      },
    );
    expect(result.affectedUserIds).toEqual(["u2", "u1"]);
    expect(groups.deleteGroup).toHaveBeenCalledWith("admin", "g1");
  });

  it("rejects an unknown group", async () => {
    const { context } = fixture();
    await expect(
      applyChatAdministration(context, "admin.groups.delete", {
        groupId: "x",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("applyChatAdministration: departments", () => {
  it("creates a department", async () => {
    const { context, administration } = fixture();
    const { result } = await applyChatAdministration(
      context,
      "admin.departments.create",
      { name: "Ops" },
    );
    expect(result.targetType).toBe("department");
    expect(administration.saveDepartment).toHaveBeenCalled();
  });

  it("deletes a department with its members", async () => {
    const { context, administration } = fixture();
    const { result } = await applyChatAdministration(
      context,
      "admin.departments.delete",
      {
        departmentId: "d1",
        expectedName: "Dev",
        expectedMemberIds: ["admin", "u1"],
      },
    );
    expect(result.affectedUserIds).toEqual(["admin", "u1"]);
    expect(administration.deleteDepartment).toHaveBeenCalledWith("admin", "d1");
  });

  it("rejects an unknown department", async () => {
    const { context } = fixture();
    await expect(
      applyChatAdministration(context, "admin.departments.delete", {
        departmentId: "x",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("applyChatAdministration: roles", () => {
  it("creates a new role without confirmation", async () => {
    const { context, administration } = fixture();
    const { result } = await applyChatAdministration(
      context,
      "admin.roles.save",
      { role: { ...ROLE, id: "new" }, expectedRole: null },
    );
    expect(result.changed).toBe(true);
    expect(result.affectedUserIds).toEqual([]);
    expect(administration.saveRole).toHaveBeenCalled();
    expect(requireAgentConfirmation).not.toHaveBeenCalled();
  });

  it("leaves an identical role unchanged", async () => {
    const { context, administration } = fixture();
    const { result } = await applyChatAdministration(
      context,
      "admin.roles.save",
      { role: SORTED_ROLE, expectedRole: SORTED_ROLE },
    );
    expect(result.changed).toBe(false);
    expect(result.affectedUserIds).toEqual(["admin"]);
    expect(administration.saveRole).not.toHaveBeenCalled();
  });

  it("asks for confirmation when a permission is removed", async () => {
    const { context } = fixture();
    await applyChatAdministration(context, "admin.roles.save", {
      role: { ...ROLE, permissions: ["write"] },
      expectedRole: SORTED_ROLE,
      confirmation: "DELETE",
    });
    expect(requireAgentConfirmation).toHaveBeenCalledTimes(1);
  });

  it("does not ask when permissions are only added", async () => {
    const { context } = fixture();
    await applyChatAdministration(context, "admin.roles.save", {
      role: {
        ...ROLE,
        permissions: ["manage_roles", "manage_users", "write"],
      },
      expectedRole: SORTED_ROLE,
    });
    expect(requireAgentConfirmation).not.toHaveBeenCalled();
  });

  it("deletes a role", async () => {
    const { context, administration } = fixture();
    const { result } = await applyChatAdministration(
      context,
      "admin.roles.delete",
      { roleId: "r1", expectedRole: SORTED_ROLE },
    );
    expect(result.changed).toBe(true);
    expect(administration.deleteRole).toHaveBeenCalledWith("admin", "r1");
  });

  it("rejects an unknown role", async () => {
    const { context } = fixture();
    await expect(
      applyChatAdministration(context, "admin.roles.delete", {
        roleId: "x",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
