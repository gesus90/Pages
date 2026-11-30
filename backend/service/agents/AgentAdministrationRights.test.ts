import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireAgentConfirmation } from "./AgentConfirmation";
import {
  assignAdminRole,
  setAdminRolePermissions,
  setAdminScope,
} from "./AgentAdministrationRights";

import type { AgentAdministrationContext } from "./AgentAdministrationContext";

vi.mock("./AgentConfirmation", () => ({ requireAgentConfirmation: vi.fn() }));

const confirm = vi.mocked(requireAgentConfirmation);

const reader = { id: "reader", permissions: ["write"] };
const editor = { id: "editor", permissions: ["write", "milestones"] };

function account(
  userId: string,
  role: typeof reader | null,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    userId,
    role,
    departments: [],
    managedDepartments: ["m1"],
    allDepartments: true,
    allProjects: true,
    ...extra,
  };
}

const accounts = [
  account("u1", reader, { departments: ["d1"] }),
  account("u2", editor, { departments: ["d1"] }),
  account("u3", null),
];

const saveRole = vi.fn();
const assignRole = vi.fn();
const setScope = vi.fn();

const context = {
  database: "db",
  actor: { id: "admin" },
  snapshot: {
    roles: [reader, editor],
    departments: [{ id: "d1" }],
    accounts,
  },
  repository: {
    groups: () => ({
      findAll: async () => [{ id: "g1", memberIds: ["u1", "u3"] }],
    }),
  },
  administration: { saveRole, assignRole, setScope },
} as unknown as AgentAdministrationContext;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("setAdminRolePermissions", () => {
  const base = {
    roleId: "editor",
    permissions: ["write", "milestones"],
    expectedPermissions: ["write", "milestones"],
  };

  it("does nothing for the same permissions", async () => {
    expect(await setAdminRolePermissions(context, base)).toEqual({
      id: "editor",
      targetType: "role",
      changed: false,
      affectedUserIds: ["u2"],
    });
    expect(saveRole).not.toHaveBeenCalled();
  });

  it("saves added permissions without confirmation", async () => {
    await setAdminRolePermissions(context, {
      ...base,
      roleId: "reader",
      permissions: ["write", "milestones"],
      expectedPermissions: ["write"],
    });
    expect(saveRole).toHaveBeenCalledWith("admin", {
      ...reader,
      permissions: ["milestones", "write"],
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("confirms removed permissions and checks the state and role", async () => {
    await setAdminRolePermissions(context, {
      ...base,
      permissions: ["write"],
      confirmation: "yes",
    });
    expect(confirm).toHaveBeenCalledWith("db", "admin", "yes");
    await expect(
      setAdminRolePermissions(context, { ...base, expectedPermissions: [] }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      setAdminRolePermissions(context, { ...base, roleId: "none" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("assignAdminRole", () => {
  it("assigns a role to one person", async () => {
    const result = await assignAdminRole(context, {
      targetType: "person",
      targetId: "u3",
      roleId: "editor",
      expectedAssignments: [{ userId: "u3", roleId: null }],
    });
    expect(result).toEqual({
      id: "u3",
      targetType: "person",
      changed: true,
      affectedUserIds: ["u3"],
    });
    expect(assignRole).toHaveBeenCalledWith("admin", "u3", "editor");
  });

  it("skips members that already hold the role", async () => {
    const result = await assignAdminRole(context, {
      targetType: "person",
      targetId: "u2",
      roleId: "editor",
      expectedAssignments: [{ userId: "u2", roleId: "editor" }],
    });
    expect(result.changed).toBe(false);
    expect(assignRole).not.toHaveBeenCalled();
  });

  it("assigns to a department and confirms lost permissions", async () => {
    const result = await assignAdminRole(context, {
      targetType: "department",
      targetId: "d1",
      roleId: "reader",
      expectedAssignments: [
        { userId: "u1", roleId: "reader" },
        { userId: "u2", roleId: "editor" },
      ],
      confirmation: "yes",
    });
    expect(result.affectedUserIds).toEqual(["u2"]);
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("assigns to a group", async () => {
    const result = await assignAdminRole(context, {
      targetType: "group",
      targetId: "g1",
      roleId: "editor",
      expectedAssignments: [
        { userId: "u1", roleId: "reader" },
        { userId: "u3", roleId: null },
      ],
    });
    expect(result.targetType).toBe("group");
    expect(result.affectedUserIds).toEqual(["u1", "u3"]);
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("assignAdminRole failures", () => {
  it("rejects unknown targets, roles and stale assignments", async () => {
    const base = {
      targetType: "person",
      targetId: "u3",
      roleId: "editor",
      expectedAssignments: [{ userId: "u3", roleId: null }],
    };
    await expect(
      assignAdminRole(context, { ...base, targetType: "role" }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(
      assignAdminRole(context, {
        ...base,
        targetType: "department",
        targetId: "x",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      assignAdminRole(context, { ...base, targetType: "group", targetId: "x" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      assignAdminRole(context, { ...base, roleId: "none" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      assignAdminRole(context, { ...base, expectedAssignments: [] }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refuses more than one hundred targets", async () => {
    const many = Array.from({ length: 101 }, (_, index) =>
      account(`m${index}`, null, { departments: ["big"] }),
    );
    const large = {
      ...context,
      snapshot: {
        roles: [reader],
        departments: [{ id: "big" }],
        accounts: many,
      },
    } as unknown as AgentAdministrationContext;
    await expect(
      assignAdminRole(large, {
        targetType: "department",
        targetId: "big",
        roleId: "reader",
        expectedAssignments: [],
      }),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });
});

describe("setAdminScope", () => {
  const current = {
    managedDepartments: ["m1"],
    allDepartments: true,
    allProjects: true,
  };
  const base = { userId: "u1", scope: current, expectedScope: current };

  it("does nothing for the same scope", async () => {
    expect((await setAdminScope(context, base)).changed).toBe(false);
    expect(setScope).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("applies a wider scope without confirmation", async () => {
    const widened = { ...current, managedDepartments: ["m1", "m2"] };
    const result = await setAdminScope(context, { ...base, scope: widened });
    expect(result).toMatchObject({ changed: true, affectedUserIds: ["u1"] });
    expect(setScope).toHaveBeenCalledWith("admin", "u1", widened);
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([
    { allProjects: false },
    { allDepartments: false },
    { managedDepartments: [] as string[] },
  ])("confirms the reduction %j", async (reduction) => {
    await setAdminScope(context, {
      ...base,
      scope: { ...current, ...reduction },
      confirmation: "yes",
    });
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("rejects a stale scope", async () => {
    await expect(
      setAdminScope(context, {
        ...base,
        expectedScope: { ...current, allProjects: false },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
