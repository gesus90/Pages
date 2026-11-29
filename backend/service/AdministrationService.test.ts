import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  account,
  administrator,
  errorCode,
  fixture,
  MANAGEMENT_ROLE,
  MANAGER_ROLE,
  MEMBER_ROLE,
  rejection,
  USER_MANAGER_ROLE,
} from "./AdministrationTestFixture";
import { ADMINISTRATION_ROLE_ID, CAPABILITY } from "@/definition/Authorization";

import type { UserRole } from "@/definition/Authorization";

const mocks = vi.hoisted(() => ({
  groupPageData: vi.fn(),
}));

vi.mock("./GroupAdministrationService", () => ({
  GroupAdministrationService: class {
    public pageData = mocks.groupPageData;
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("context", () => {
  it("returns the active account and rejects unknown or inactive ones", async () => {
    const { service } = fixture([
      administrator(),
      account("gone", { isActive: false }),
    ]);

    expect((await service.getContext("admin")).userId).toBe("admin");
    expect(errorCode(await rejection(service.getContext("none")))).toBe(
      "notFound",
    );
    expect(errorCode(await rejection(service.getContext("gone")))).toBe(
      "forbidden",
    );
  });

  it("fingerprints the account and builds navigation hints", async () => {
    const { service } = fixture([administrator(), account("plain")]);

    const version = await service.version("admin");
    const navigation = await service.navigation("admin");

    expect(version).toMatch(/^[0-9a-f]{64}$/);
    expect(navigation.version).toBe(version);
    expect(navigation.canViewUsers).toBe(true);
    expect((await service.navigation("plain")).canViewUsers).toBe(false);
    expect(await service.canEnter("admin")).toBe(true);
    expect(await service.canEnter("plain")).toBe(false);
  });
});

describe("directory", () => {
  it("shows an administrator everything", async () => {
    const { service } = fixture([administrator(), account("plain")]);

    const directory = await service.directory("admin");

    expect(directory.accounts).toHaveLength(2);
    expect(directory.roles).toHaveLength(4);
    expect(directory.departments).toHaveLength(3);
  });

  it("limits a department scoped user manager", async () => {
    const actor = account("actor", {
      role: USER_MANAGER_ROLE,
      departments: ["d1"],
    });
    const { service } = fixture([
      actor,
      account("shared", { departments: ["d1", "d3"] }),
      account("foreign", { departments: ["d2"] }),
    ]);

    const directory = await service.directory("actor");

    expect(directory.accounts.map((entry) => entry.userId)).toEqual([
      "actor",
      "shared",
    ]);
    expect(directory.departments.map((entry) => entry.id)).toEqual([
      "d1",
      "d3",
    ]);
  });

  it("shows a department manager the departments in their range", async () => {
    const actor = account("actor", {
      role: MANAGER_ROLE,
      managedDepartments: ["d2"],
    });
    const { service } = fixture([actor]);

    const directory = await service.directory("actor");

    expect(directory.departments.map((entry) => entry.id)).toEqual(["d2"]);
  });

  it("shows management all departments but only assignable roles", async () => {
    const { service } = fixture([account("boss", { role: MANAGEMENT_ROLE })]);

    const directory = await service.directory("boss");

    expect(directory.departments).toHaveLength(3);
    expect(directory.roles.map((role) => role.id)).not.toContain(
      ADMINISTRATION_ROLE_ID,
    );
  });

  it("refuses an account without management capabilities", async () => {
    const { service } = fixture([account("plain")]);

    expect(errorCode(await rejection(service.directory("plain")))).toBe(
      "forbidden",
    );
  });
});

describe("listUsers", () => {
  it("computes the hints for an administrator", async () => {
    const { service } = fixture([
      administrator(),
      account("plain", { departments: ["d1"] }),
    ]);

    const users = await service.listUsers("admin");
    const self = users.find((user) => user.id === "admin");
    const plain = users.find((user) => user.id === "plain");

    expect(self?.email).toBe("admin@example.com");
    expect(plain?.email).toBeNull();
    expect(plain).toMatchObject({
      canEditProfile: true,
      canManageAccess: true,
      canManageMemberships: true,
      canManageScope: true,
      canResetPassword: true,
      canAssignRole: true,
      canManage: true,
    });
  });

  it("hides invisible users and blocks management from the administration role and passwords", async () => {
    const { service } = fixture([
      account("boss", { role: MANAGEMENT_ROLE }),
      account("peer", { role: MANAGEMENT_ROLE }),
      account("admin", { isAdmin: true, role: null }),
    ]);

    const users = await service.listUsers("boss");
    const peer = users.find((user) => user.id === "peer");

    expect(peer).toMatchObject({
      canResetPassword: false,
      canAssignRole: false,
      canManageScope: false,
    });
  });

  it("allows a role manager to assign roles to departmentless users only", async () => {
    const actor = account("actor", {
      role: MANAGER_ROLE,
      managedDepartments: ["d1"],
      departments: ["d1"],
    });
    const { service } = fixture([
      actor,
      account("free", { role: MEMBER_ROLE }),
      account("bound", { departments: ["d2"] }),
    ]);

    const users = await service.listUsers("actor");
    const free = users.find((user) => user.id === "free");

    expect(free?.canManageMemberships).toBe(true);
    expect(users.find((user) => user.id === "bound")).toBeUndefined();
  });

  it("lets a role manager without department rights manage memberships of departmentless users only", async () => {
    const rolesOnly: UserRole = {
      ...MANAGER_ROLE,
      id: "role-roles-only",
      permissions: [CAPABILITY.MANAGE_ROLES],
    };
    const { service } = fixture([
      account("actor", { role: rolesOnly, departments: ["d1"] }),
      account("free"),
      account("bound", { departments: ["d1"] }),
    ]);

    const users = await service.listUsers("actor");

    expect(users.find((user) => user.id === "free")?.canManageMemberships).toBe(
      true,
    );
    expect(
      users.find((user) => user.id === "bound")?.canManageMemberships,
    ).toBe(false);
  });

  it("flags a user without any right as unmanageable", async () => {
    const actor = account("actor", {
      role: USER_MANAGER_ROLE,
      departments: ["d1"],
    });
    const { service } = fixture([
      actor,
      account("higher", {
        role: { ...MANAGER_ROLE, rank: 9 },
        departments: ["d1"],
      }),
    ]);

    const users = await service.listUsers("actor");

    expect(users.find((user) => user.id === "higher")?.canManage).toBe(false);
  });

  it("refuses an account that cannot enter", async () => {
    const { service } = fixture([account("plain")]);

    expect(errorCode(await rejection(service.listUsers("plain")))).toBe(
      "forbidden",
    );
  });
});

describe("pageData", () => {
  beforeEach(() => {
    mocks.groupPageData.mockResolvedValue({
      canManage: false,
      canSetLeaders: false,
      groups: [],
    });
  });

  it("gives an administrator every department", async () => {
    const { service } = fixture([administrator(), account("plain")]);

    const page = await service.pageData("admin");

    expect(page.manageableDepartmentIds).toEqual(["d1", "d2", "d3"]);
    expect(page.adoptableDepartmentIds).toEqual(["d1", "d2", "d3"]);
    expect(page.canCreate).toBe(true);
    expect(page.canManageRoles).toBe(true);
    expect(page.canManageDepartments).toBe(true);
    expect(page.users).toHaveLength(2);
    expect(page.groups.groups).toEqual([]);
    expect(page.editableRoleIds).toEqual([
      "role-member",
      "role-manager",
      "role-user-manager",
    ]);
  });

  it("gives management every department but no role editing", async () => {
    const { service } = fixture([account("boss", { role: MANAGEMENT_ROLE })]);

    const page = await service.pageData("boss");

    expect(page.manageableDepartmentIds).toEqual(["d1", "d2", "d3"]);
    expect(page.adoptableDepartmentIds).toEqual(["d1", "d2", "d3"]);
    expect(page.editableRoleIds).toEqual([]);
  });

  it("limits a department manager to the managed departments", async () => {
    const { service } = fixture([
      account("actor", {
        role: { ...MANAGER_ROLE, id: "role-lead", rank: 8 },
        managedDepartments: ["d2"],
      }),
    ]);

    const page = await service.pageData("actor");

    expect(page.manageableDepartmentIds).toEqual(["d2"]);
    expect(page.adoptableDepartmentIds).toEqual(["d2"]);
    expect(page.editableRoleIds).toContain("role-member");
  });

  it("limits a user manager to their own departments", async () => {
    const { service } = fixture([
      account("actor", { role: USER_MANAGER_ROLE, departments: ["d3"] }),
    ]);

    const page = await service.pageData("actor");

    expect(page.manageableDepartmentIds).toEqual([]);
    expect(page.adoptableDepartmentIds).toEqual(["d3"]);
    expect(page.canCreate).toBe(true);
    expect(page.canManageRoles).toBe(false);
    expect(page.canManageDepartments).toBe(false);
  });
});
