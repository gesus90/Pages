import { beforeEach, expect, it, vi } from "vitest";

import { PasswordHasher } from "@/backend/auth/PasswordHasher";
import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { ADMINISTRATION_ROLE_ID, CAPABILITY } from "@/definition/Authorization";

import {
  matchesMcpUserText,
  mcpRoleFields,
  pageMcpUserList,
  projectMcpActivity,
  projectMcpDepartment,
  projectMcpGroup,
  projectMcpRole,
  projectMcpUser,
} from "./McpUserProjection";
import { McpUserSession } from "./McpUserSession";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AdministrationActivity } from "@/definition/AgentAdministration";
import type {
  AccountAccess,
  Capability,
  ManagedUser,
  UserRole,
} from "@/definition/Authorization";
import type { UserGroup } from "@/definition/UserGroup";
import type { McpUserListRequest } from "./McpUserRequest";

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

function managed(session: McpUserSession, userId: string): ManagedUser {
  const target = session.visibleAccount(userId);
  return {
    id: userId,
    username: `${userId}-name`,
    displayName: userId,
    role: "employee",
    isActive: target.isActive,
    mustChangePassword: false,
    canManage: true,
    email: null,
    account: target,
    canEditProfile: true,
    canManageAccess: false,
    canManageMemberships: true,
    canManageScope: false,
  };
}

function request(
  overrides: Partial<McpUserListRequest> = {},
): McpUserListRequest {
  return { limit: 50, ...overrides };
}

it("pages a list in identifier order and binds the cursor to the query", async () => {
  const session = await open("lead");
  const entries = [{ id: "b" }, { id: "a" }, { id: "c" }];
  const first = pageMcpUserList(entries, {
    session,
    list: "x",
    request: request({ limit: 2, text: "t" }),
    filters: true,
  });
  expect(first.entries).toEqual([{ id: "a" }, { id: "b" }]);
  expect(first.total).toBe(3);
  expect(first.nextCursor).not.toBeNull();
  const second = pageMcpUserList(entries, {
    session,
    list: "x",
    request: request({ limit: 2, text: "t", cursor: first.nextCursor ?? "" }),
    filters: true,
  });
  expect(second.entries).toEqual([{ id: "c" }]);
  expect(() =>
    pageMcpUserList(entries, {
      session,
      list: "y",
      request: request({ cursor: first.nextCursor ?? "" }),
    }),
  ).toThrow(AgentOperationError);
});

it("keeps the order of the source on request", async () => {
  const session = await open("lead");
  const page = pageMcpUserList([{ id: "b" }, { id: "a" }], {
    session,
    list: "x",
    request: request(),
    preserveOrder: true,
  });
  expect(page.entries.map((entry) => entry.id)).toEqual(["b", "a"]);
});

it("matches search text ignoring case and blanks", () => {
  expect(matchesMcpUserText(undefined, ["a"])).toBe(true);
  expect(matchesMcpUserText("  ", [])).toBe(true);
  expect(matchesMcpUserText(" AB ", [null, "xabx"])).toBe(true);
  expect(matchesMcpUserText("zz", [null, "xabx"])).toBe(false);
});

it("projects an account with the hints of the policy", async () => {
  const session = await open("lead");
  const user = projectMcpUser(session, managed(session, "writer"), [
    ...world.groups,
  ]);
  expect(user).toMatchObject({
    id: "writer",
    firstName: "writer",
    isAgent: false,
    roleId: "writer",
    departmentIds: ["d1"],
    groupIds: ["g-open"],
    scope: {
      managedDepartments: [],
      allDepartments: false,
      allProjects: false,
    },
    allowedActions: {
      canEditProfile: true,
      canManageAccess: false,
      canAssignRole: true,
      canSetAdministrator: false,
    },
  });
  const plain = projectMcpUser(session, managed(session, "multi"), []);
  expect(plain.roleId).toBeNull();
  expect(plain.groupIds).toEqual([]);
});

it("marks agent accounts", async () => {
  world.accounts = [
    ...world.accounts,
    account("bot", { isAgent: true, departments: ["d1"] }),
  ];
  const session = await open("lead");
  expect(projectMcpUser(session, managed(session, "bot"), []).isAgent).toBe(
    true,
  );
});

it("sorts the permissions of a role and projects its holders", async () => {
  const session = await open("lead");
  expect(
    mcpRoleFields(role("r", [CAPABILITY.WRITE, CAPABILITY.MILESTONES])),
  ).toEqual({
    name: "r",
    rank: 1,
    departmentBound: false,
    permissions: ["milestones", "write"],
  });
  expect(projectMcpRole(session, writer)).toMatchObject({
    id: "writer",
    holderIds: ["writer"],
    canEdit: true,
  });
});

it("projects departments and groups with their visible members", async () => {
  const session = await open("lead");
  expect(projectMcpDepartment(session, { id: "d1", name: "One" })).toEqual({
    id: "d1",
    name: "One",
    memberIds: ["lead", "multi", "writer"],
    canManage: true,
  });
  expect(projectMcpGroup(session, world.groups[0])).toEqual({
    id: "g-open",
    name: "Open",
    memberIds: ["writer"],
    canEdit: true,
  });
});

function activity(changes: string): AdministrationActivity {
  return {
    id: "a1",
    actorId: "lead",
    operation: "admin.users.update",
    source: "mcp",
    targetType: "person",
    targetId: "writer",
    changes,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

it("reads the affected people out of the stored result", () => {
  expect(
    projectMcpActivity(
      activity(JSON.stringify({ affectedUserIds: ["a", 1, "b"] })),
    ),
  ).toMatchObject({ id: "a1", affectedUserIds: ["a", "b"], source: "mcp" });
});

it.each([
  "not json",
  "null",
  "5",
  JSON.stringify({ other: 1 }),
  JSON.stringify({ affectedUserIds: "x" }),
])("shows no affected people for %s", (changes) => {
  expect(projectMcpActivity(activity(changes)).affectedUserIds).toEqual([]);
});
