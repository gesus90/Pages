import { beforeEach, expect, it, vi } from "vitest";

import { PasswordHasher } from "@/backend/auth/PasswordHasher";
import { ADMINISTRATION_ROLE_ID, CAPABILITY } from "@/definition/Authorization";

import { McpUserCatalogService } from "./McpUserCatalogService";
import { McpUserSession } from "./McpUserSession";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type {
  AccountAccess,
  Capability,
  UserRole,
} from "@/definition/Authorization";
import type { UserGroup } from "@/definition/UserGroup";
import type { McpUserCommand, McpUserMutation } from "./McpUserCommand";
import type {
  McpRoleAssignRequest,
  McpRoleUpdateRequest,
} from "./McpUserRequest";

const world = vi.hoisted(() => ({
  accounts: [] as AccountAccess[],
  roles: [] as UserRole[],
  departments: [] as { id: string; name: string }[],
  groups: [] as UserGroup[],
  users: [] as { id: string; username: string }[],
  emails: new Map<string, string>(),
}));

vi.mock("@/backend/database/repositories/AuthorizationRepository", () => ({
  AuthorizationRepository: class {
    public snapshot = async (): Promise<unknown> => ({
      accounts: world.accounts,
      roles: world.roles,
      departments: world.departments,
    });
    public groups = (): unknown => ({ findAll: async () => world.groups });
    public users = (): unknown => ({
      findById: async (id: string) =>
        world.users.find((user) => user.id === id) ?? null,
      findAll: async () => world.users,
      findEmailsByUserIds: async () => world.emails,
    });
  },
}));

const transaction: DatabaseTransaction = {
  execute: async () => undefined,
  query: async () => [],
};
const hasher = new PasswordHasher();

function role(
  id: string,
  permissions: readonly Capability[],
  rank = 1,
): UserRole {
  return { id, name: id, rank, departmentBound: false, permissions };
}

function account(
  userId: string,
  overrides: Partial<AccountAccess> = {},
): AccountAccess {
  return {
    userId,
    role: null,
    isAdmin: false,
    mode: "role",
    firstName: userId,
    lastName: "Test",
    isActive: true,
    departments: [],
    managedDepartments: [],
    allDepartments: false,
    allProjects: false,
    hasHadDepartment: false,
    ...overrides,
  };
}

const lead = role("lead", Object.values(CAPABILITY), 5);
const reader = role("reader", [], 1);
const writer = role("writer", [CAPABILITY.WRITE], 2);
const management = role(ADMINISTRATION_ROLE_ID, [], 9);

function open(actorId: string): Promise<McpUserSession> {
  return McpUserSession.open(transaction, actorId, hasher);
}

beforeEach(() => {
  world.roles = [lead, reader, writer, management];
  world.departments = [
    { id: "d1", name: "One" },
    { id: "d2", name: "Two" },
    { id: "d3", name: "Three" },
  ];
  world.accounts = [
    account("admin", { isAdmin: true, mode: "role" }),
    account("lead", {
      role: lead,
      departments: ["d1"],
      managedDepartments: ["d1"],
    }),
    account("boss", { role: management }),
    account("reader", { role: reader, departments: ["d2"] }),
    account("writer", { role: writer, departments: ["d1"] }),
    account("free", { role: reader }),
    account("multi", { departments: ["d1", "d3"] }),
  ];
  world.groups = [
    { id: "g-open", name: "Open", memberIds: ["writer"] },
    { id: "g-hidden", name: "Hidden", memberIds: ["reader"] },
    { id: "g-empty", name: "Empty", memberIds: [] },
  ];
  world.users = world.accounts.map(({ userId }) => ({
    id: userId,
    username: `${userId}-name`,
  }));
  world.emails = new Map([["writer", "w@example.test"]]);
});

const spare = role("spare", [], 1);

function patch(userId: string, overrides: Partial<AccountAccess>): void {
  world.accounts = world.accounts.map((candidate) =>
    candidate.userId === userId ? { ...candidate, ...overrides } : candidate,
  );
}

const service = new McpUserCatalogService();

async function run(
  command: McpUserCommand,
  session: McpUserSession,
): Promise<McpUserMutation> {
  command.operation.guard(session);
  return command.apply(session);
}

function assignment(
  overrides: Partial<McpRoleAssignRequest> = {},
): McpRoleAssignRequest {
  return {
    operationId: "op",
    targetType: "person",
    targetId: "writer",
    expectedAssignments: [{ userId: "writer", roleId: "writer" }],
    ...overrides,
  };
}

it("assigns a role and asks before it removes permissions", async () => {
  const session = await open("lead");
  const assignRole = vi
    .spyOn(session.administration, "assignRole")
    .mockResolvedValue(undefined);
  await expect(
    run(service.assignRole("reader", assignment()), session),
  ).rejects.toMatchObject({
    confirmation: {
      effects: ["role_replaced", "permissions_removed"],
      affectedUserIds: ["writer"],
    },
  });
  const result = await run(
    service.assignRole("reader", assignment({ confirmation: "DELETE" })),
    session,
  );
  expect(result.result).toEqual({
    id: "writer",
    targetType: "person",
    changed: true,
    affectedUserIds: ["writer"],
  });
  expect(assignRole).toHaveBeenCalledWith("lead", "writer", "reader");
});

it("assigns without a confirmation where nothing is removed or nothing changes", async () => {
  world.roles = [...world.roles, spare];
  const session = await open("lead");
  const assignRole = vi
    .spyOn(session.administration, "assignRole")
    .mockResolvedValue(undefined);
  const added = await run(
    service.assignRole(
      "writer",
      assignment({
        targetId: "free",
        expectedAssignments: [{ userId: "free", roleId: "reader" }],
      }),
    ),
    session,
  );
  expect(added.result.changed).toBe(true);
  const adminSession = await open("admin");
  vi.spyOn(adminSession.administration, "assignRole").mockResolvedValue(
    undefined,
  );
  const none = await run(
    service.assignRole(
      "spare",
      assignment({
        targetId: "multi",
        expectedAssignments: [{ userId: "multi", roleId: null }],
      }),
    ),
    adminSession,
  );
  expect(none.result.changed).toBe(true);
  assignRole.mockClear();
  const same = await run(service.assignRole("writer", assignment()), session);
  expect(same.result).toMatchObject({ changed: false, affectedUserIds: [] });
  expect(assignRole).not.toHaveBeenCalled();
});

it("assigns to the members of a department or group", async () => {
  patch("multi", { role: reader });
  world.groups = [
    ...world.groups,
    { id: "g-two", name: "Two", memberIds: ["writer", "free"] },
  ];
  const session = await open("lead");
  const assignRole = vi
    .spyOn(session.administration, "assignRole")
    .mockResolvedValue(undefined);
  const department = await run(
    service.assignRole(
      "writer",
      assignment({
        targetType: "department",
        targetId: "d3",
        expectedAssignments: [{ userId: "multi", roleId: "reader" }],
      }),
    ),
    session,
  );
  expect(department.result).toMatchObject({
    targetType: "department",
    affectedUserIds: ["multi"],
  });
  const group = await run(
    service.assignRole(
      "writer",
      assignment({
        targetType: "group",
        targetId: "g-two",
        expectedAssignments: [
          { userId: "writer", roleId: "writer" },
          { userId: "free", roleId: "reader" },
        ],
      }),
    ),
    session,
  );
  expect(group.result).toMatchObject({
    targetType: "group",
    affectedUserIds: ["free"],
  });
  expect(assignRole).toHaveBeenCalledWith("lead", "free", "writer");
  await expect(
    run(
      service.assignRole(
        "writer",
        assignment({ targetType: "group", targetId: "g-hidden" }),
      ),
      session,
    ),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("refuses an assignment that is too large, stale or not allowed", async () => {
  world.accounts = [
    ...world.accounts,
    ...Array.from({ length: 101 }, (_, index) =>
      account(`bulk-${index}`, { departments: ["d1"] }),
    ),
  ];
  const session = await open("lead");
  await expect(
    run(
      service.assignRole(
        "writer",
        assignment({ targetType: "department", targetId: "d1" }),
      ),
      session,
    ),
  ).rejects.toMatchObject({ code: "too_many_targets" });
  await expect(
    run(
      service.assignRole("writer", assignment({ expectedAssignments: [] })),
      session,
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(
    run(
      service.assignRole(
        "writer",
        assignment({
          targetId: "admin",
          expectedAssignments: [{ userId: "admin", roleId: null }],
        }),
      ),
      session,
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    run(service.assignRole("lead", assignment()), session),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("creates a role", async () => {
  const session = await open("lead");
  const saveRole = vi
    .spyOn(session.administration, "saveRole")
    .mockResolvedValue(undefined);
  const result = await run(
    service.createRole({
      operationId: "op",
      name: "New",
      rank: 1,
      departmentBound: true,
      permissions: [CAPABILITY.WRITE],
    }),
    session,
  );
  expect(result.result).toMatchObject({ targetType: "role", changed: true });
  expect(saveRole).toHaveBeenCalledWith(
    "lead",
    expect.objectContaining({ id: result.result.id, name: "New" }),
  );
});

function roleUpdate(
  overrides: Partial<McpRoleUpdateRequest> = {},
): McpRoleUpdateRequest {
  return {
    operationId: "op",
    expected: {
      name: "writer",
      rank: 2,
      departmentBound: false,
      permissions: ["write"],
    },
    ...overrides,
  };
}

it("changes a role for all holders and asks before it removes permissions", async () => {
  const session = await open("lead");
  const saveRole = vi
    .spyOn(session.administration, "saveRole")
    .mockResolvedValue(undefined);
  const renamed = await run(
    service.updateRole(
      "writer",
      roleUpdate({ name: "Author", rank: 3, departmentBound: true }),
    ),
    session,
  );
  expect(renamed.result).toMatchObject({
    changed: true,
    affectedUserIds: ["writer"],
  });
  expect(saveRole).toHaveBeenCalledWith("lead", {
    id: "writer",
    name: "Author",
    rank: 3,
    departmentBound: true,
    permissions: ["write"],
  });
  saveRole.mockClear();
  const same = await run(service.updateRole("writer", roleUpdate()), session);
  expect(same.result.changed).toBe(false);
  expect(saveRole).not.toHaveBeenCalled();
  await expect(
    run(service.updateRole("writer", roleUpdate({ permissions: [] })), session),
  ).rejects.toMatchObject({ code: "confirmation_required" });
  const reduced = await run(
    service.updateRole(
      "writer",
      roleUpdate({ permissions: [], confirmation: "DELETE" }),
    ),
    session,
  );
  expect(reduced.result.changed).toBe(true);
});

it("refuses a stale or forbidden role change", async () => {
  const session = await open("lead");
  await expect(
    run(
      service.updateRole(
        "writer",
        roleUpdate({
          expected: {
            name: "x",
            rank: 2,
            departmentBound: false,
            permissions: [],
          },
        }),
      ),
      session,
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(
    run(service.updateRole("reader", roleUpdate()), session),
  ).rejects.toMatchObject({ code: "forbidden" });
});

it("deletes an unused role only", async () => {
  world.roles = [...world.roles, spare];
  const session = await open("lead");
  const deleteRole = vi
    .spyOn(session.administration, "deleteRole")
    .mockResolvedValue(undefined);
  const expected = {
    name: "spare",
    rank: 1,
    departmentBound: false,
    permissions: [],
  };
  const result = await run(
    service.deleteRole("spare", { operationId: "op", expected }),
    session,
  );
  expect(result.result).toMatchObject({ id: "spare", changed: true });
  expect(deleteRole).toHaveBeenCalledWith("lead", "spare");
  await expect(
    run(
      service.deleteRole("writer", {
        operationId: "op",
        expected: {
          ...expected,
          name: "writer",
          rank: 2,
          permissions: ["write"],
        },
      }),
      session,
    ),
  ).rejects.toMatchObject({ code: "in_use" });
  await expect(
    run(
      service.deleteRole("spare", {
        operationId: "op",
        expected: { ...expected, name: "other" },
      }),
      session,
    ),
  ).rejects.toMatchObject({ code: "conflict" });
});
