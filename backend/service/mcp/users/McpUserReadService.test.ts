import { beforeEach, expect, it, vi } from "vitest";

import { PasswordHasher } from "@/backend/auth/PasswordHasher";
import { ADMINISTRATION_ROLE_ID, CAPABILITY } from "@/definition/Authorization";

import { McpUserError } from "./McpUserError";
import { McpUserReadService } from "./McpUserReadService";
import { McpUserSession } from "./McpUserSession";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AdministrationActivity } from "@/definition/AgentAdministration";
import type {
  AccountAccess,
  AdministrationPageData,
  Capability,
  ManagedUser,
  UserRole,
} from "@/definition/Authorization";
import type { User } from "@/definition/User";
import type { ManagedGroup, UserGroup } from "@/definition/UserGroup";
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

const activityRows = vi.hoisted(() => ({
  rows: [] as AdministrationActivity[],
}));

vi.mock(
  "@/backend/database/repositories/AdministrationActivityRepository",
  () => ({
    AdministrationActivityRepository: class {
      public findAll = async (): Promise<unknown> => activityRows.rows;
    },
  }),
);

const service = new McpUserReadService();

function managed(
  session: McpUserSession,
  userId: string,
  isActive = true,
): ManagedUser {
  const target = session.visibleAccount(userId);
  return {
    id: userId,
    username: `${userId}-name`,
    displayName: `Name ${userId}`,
    role: "employee",
    isActive,
    mustChangePassword: false,
    canManage: true,
    email: userId === "writer" ? "w@example.test" : null,
    account: target,
    canEditProfile: true,
    canManageAccess: true,
    canManageMemberships: true,
    canManageScope: false,
  };
}

async function openWithUsers(actorId: string): Promise<McpUserSession> {
  const session = await open(actorId);
  const rows = world.accounts
    .filter((candidate) => session.canSee(candidate))
    .map((candidate) =>
      managed(session, candidate.userId, candidate.userId !== "multi"),
    );
  vi.spyOn(session.administration, "listUsers").mockResolvedValue(rows);
  return session;
}

function request(
  overrides: Partial<McpUserListRequest> = {},
): McpUserListRequest {
  return { limit: 50, ...overrides };
}

it("reads the options the actor may use", async () => {
  const session = await open("lead");
  const group: ManagedGroup = {
    id: "g-open",
    name: "Open",
    memberCount: 1,
    memberIds: ["writer"],
    leaderIds: [],
    canEdit: true,
    canReadAgents: false,
  };
  const pageData: AdministrationPageData = {
    users: [],
    assignableRoles: [writer],
    departments: [{ id: "d1", name: "One" }],
    actor: session.actor,
    canCreate: true,
    canManageRoles: true,
    canManageDepartments: false,
    editableRoleIds: ["writer"],
    manageableDepartmentIds: ["d1"],
    adoptableDepartmentIds: ["d1"],
    groups: {
      canManage: true,
      canSetLeaders: false,
      groups: [group, { ...group, id: "g-2", name: "Two", canEdit: false }],
    },
  };
  vi.spyOn(session.administration, "pageData").mockResolvedValue(pageData);
  const options = await service.options(session);
  expect(options).toMatchObject({
    assignableRoles: [{ id: "writer", name: "writer", rank: 2 }],
    editableRoleIds: ["writer"],
    departments: [{ id: "d1", name: "One" }],
    groups: [
      { id: "g-open", name: "Open" },
      { id: "g-2", name: "Two" },
    ],
    editableGroupIds: ["g-open"],
    actions: {
      canCreateUsers: true,
      canCreateAdministrators: false,
      canManageGroups: true,
      canListPrivateWikiPages: false,
    },
    confirmationWords: ["LÖSCHEN", "DELETE"],
  });
  await expect(service.options(await open("reader"))).rejects.toBeInstanceOf(
    McpUserError,
  );
});

it("lists accounts with the active filter and search text", async () => {
  const session = await openWithUsers("lead");
  const all = await service.users(session, request());
  expect(all.users.map((user) => user.id)).toEqual([
    "admin",
    "boss",
    "free",
    "lead",
    "multi",
    "writer",
  ]);
  expect(all.total).toBe(6);
  const active = await service.users(session, {
    ...request(),
    isActive: "true",
  });
  expect(active.users.map((user) => user.id)).toEqual([
    "admin",
    "boss",
    "free",
    "lead",
    "writer",
  ]);
  const inactive = await service.users(session, {
    ...request(),
    isActive: "false",
  });
  expect(inactive.users.map((user) => user.id)).toEqual(["multi"]);
  const found = await service.users(session, {
    ...request({ text: "W@EXAMPLE" }),
  });
  expect(found.users.map((user) => user.id)).toEqual(["writer"]);
});

it("reads one account or answers not found", async () => {
  const session = await openWithUsers("lead");
  expect((await service.user(session, "writer")).user.id).toBe("writer");
  await expect(service.user(session, "reader")).rejects.toMatchObject({
    code: "not_found",
  });
});

it("lists and reads roles, departments and groups", async () => {
  const session = await open("lead");
  expect(service.roles(session, request()).roles.map((r) => r.id)).toEqual([
    "reader",
    "writer",
  ]);
  expect(service.roles(session, request({ text: "WRI" })).total).toBe(1);
  expect(service.role(session, "writer").role.id).toBe("writer");
  expect(
    service.departments(session, request()).departments.map((d) => d.id),
  ).toEqual(["d1", "d3"]);
  expect(service.departments(session, request({ text: "one" })).total).toBe(1);
  expect(service.department(session, "d1").department.name).toBe("One");
  expect(
    (await service.groups(session, request())).groups.map((g) => g.id),
  ).toEqual(["g-empty", "g-open"]);
  expect((await service.groups(session, request({ text: "ope" }))).total).toBe(
    1,
  );
  expect((await service.group(session, "g-open")).group.name).toBe("Open");
});

it("reads the administration history for administrators only", async () => {
  activityRows.rows = [
    {
      id: "z",
      actorId: "admin",
      operation: "admin.users.create",
      source: "mcp",
      targetType: "person",
      targetId: "p1",
      changes: JSON.stringify({ affectedUserIds: ["p1"] }),
      createdAt: "2026-01-02T00:00:00.000Z",
    },
    {
      id: "a",
      actorId: "admin",
      operation: "admin.roles.create",
      source: "ui",
      targetType: "role",
      targetId: "r1",
      changes: "{}",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  const session = await open("admin");
  const page = await service.activity(session, request());
  expect(page.activity.map((entry) => entry.id)).toEqual(["z", "a"]);
  expect(
    (await service.activity(session, request({ text: "ROLES" }))).total,
  ).toBe(1);
  await expect(
    service.activity(await open("lead"), request()),
  ).rejects.toBeInstanceOf(Error);
});

it("lists private wiki pages as placeholders for the wiki administrator", async () => {
  world.accounts.push(account("uiadmin", { isAdmin: true, mode: "admin" }));
  const session = await open("uiadmin");
  const listPlaceholders = vi.fn(async () => [
    { id: "p1", ownerId: "writer", ownerName: "Writer" },
    { id: "p0", ownerId: "writer", ownerName: "Writer" },
  ]);
  const actor: User = {
    id: "uiadmin",
    username: "uiadmin",
    displayName: "UI Admin",
    role: "admin",
    isActive: true,
    mustChangePassword: false,
  };
  const page = await service.privateWikiPages(
    session,
    { actor, wiki: { listPlaceholders } },
    "writer",
    request(),
  );
  expect(listPlaceholders).toHaveBeenCalledWith(actor, "writer");
  expect(page).toEqual({
    pages: [
      { id: "p1", ownerId: "writer", allowedActions: { canDelete: true } },
      { id: "p0", ownerId: "writer", allowedActions: { canDelete: true } },
    ],
    total: 2,
    nextCursor: null,
  });
  await expect(
    service.privateWikiPages(
      await open("lead"),
      { actor, wiki: { listPlaceholders } },
      "writer",
      request(),
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    service.privateWikiPages(
      session,
      { actor, wiki: { listPlaceholders } },
      "nobody",
      request(),
    ),
  ).rejects.toMatchObject({ code: "not_found" });
});
