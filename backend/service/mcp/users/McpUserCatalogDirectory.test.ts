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
import type { McpGroupUpdateRequest } from "./McpUserRequest";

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

const service = new McpUserCatalogService();

async function run(
  command: McpUserCommand,
  session: McpUserSession,
): Promise<McpUserMutation> {
  command.operation.guard(session);
  return command.apply(session);
}

it("creates, renames and deletes departments", async () => {
  const session = await open("lead");
  const saveDepartment = vi
    .spyOn(session.administration, "saveDepartment")
    .mockResolvedValue(undefined);
  const deleteDepartment = vi
    .spyOn(session.administration, "deleteDepartment")
    .mockResolvedValue(undefined);
  const created = await run(
    service.createDepartment({ operationId: "op", name: "New" }),
    session,
  );
  expect(created.result).toMatchObject({ targetType: "department" });
  const renamed = await run(
    service.updateDepartment("d1", {
      operationId: "op",
      name: " Uno ",
      expected: { name: "One" },
    }),
    session,
  );
  expect(renamed.result.changed).toBe(true);
  expect(saveDepartment).toHaveBeenLastCalledWith("lead", {
    id: "d1",
    name: " Uno ",
  });
  saveDepartment.mockClear();
  const same = await run(
    service.updateDepartment("d1", {
      operationId: "op",
      name: "One ",
      expected: { name: "One" },
    }),
    session,
  );
  expect(same.result.changed).toBe(false);
  expect(saveDepartment).not.toHaveBeenCalled();
  const deleted = await run(
    service.deleteDepartment("d1", {
      operationId: "op",
      expected: { name: "One", memberIds: ["writer", "multi", "lead"] },
    }),
    session,
  );
  expect(deleted.result).toMatchObject({
    changed: true,
    affectedUserIds: ["lead", "multi", "writer"],
  });
  expect(deleteDepartment).toHaveBeenCalledWith("lead", "d1");
});

it("refuses department changes that are stale or out of range", async () => {
  const session = await open("lead");
  await expect(
    run(
      service.updateDepartment("d1", {
        operationId: "op",
        name: "X",
        expected: { name: "Old" },
      }),
      session,
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(
    run(
      service.updateDepartment("d3", {
        operationId: "op",
        name: "X",
        expected: { name: "Three" },
      }),
      session,
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    run(
      service.deleteDepartment("d3", {
        operationId: "op",
        expected: { name: "Three", memberIds: [] },
      }),
      session,
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    run(
      service.deleteDepartment("d1", {
        operationId: "op",
        expected: { name: "One", memberIds: [] },
      }),
      session,
    ),
  ).rejects.toMatchObject({ code: "conflict" });
});

it("creates a group with members", async () => {
  const session = await open("lead");
  const saveGroup = vi
    .spyOn(session.groups, "saveGroup")
    .mockResolvedValue(undefined);
  await expect(
    run(
      service.createGroup({ operationId: "op", name: "G", memberIds: [] }),
      session,
    ),
  ).rejects.toMatchObject({ code: "last_membership" });
  const result = await run(
    service.createGroup({
      operationId: "op",
      name: "G",
      memberIds: ["writer", "free"],
    }),
    session,
  );
  expect(result.result).toMatchObject({
    targetType: "group",
    affectedUserIds: ["free", "writer"],
  });
  expect(saveGroup).toHaveBeenCalledWith(
    "lead",
    expect.objectContaining({ memberIds: ["free", "writer"] }),
  );
});

function groupUpdate(
  overrides: Partial<McpGroupUpdateRequest> = {},
): McpGroupUpdateRequest {
  return {
    operationId: "op",
    expected: { name: "Open", memberIds: ["writer"] },
    ...overrides,
  };
}

it("renames a group and replaces its members", async () => {
  const session = await open("lead");
  const saveGroup = vi
    .spyOn(session.groups, "saveGroup")
    .mockResolvedValue(undefined);
  const renamed = await run(
    service.updateGroup("g-open", groupUpdate({ name: " Closed " })),
    session,
  );
  expect(renamed.result).toMatchObject({
    changed: true,
    affectedUserIds: ["writer"],
  });
  expect(saveGroup).toHaveBeenCalledWith("lead", {
    id: "g-open",
    name: "Closed",
    memberIds: ["writer"],
  });
  saveGroup.mockClear();
  const same = await run(service.updateGroup("g-open", groupUpdate()), session);
  expect(same.result.changed).toBe(false);
  const grown = await run(
    service.updateGroup(
      "g-open",
      groupUpdate({ memberIds: ["writer", "free"] }),
    ),
    session,
  );
  expect(grown.result.changed).toBe(true);
  await expect(
    run(
      service.updateGroup("g-open", groupUpdate({ memberIds: ["free"] })),
      session,
    ),
  ).rejects.toMatchObject({ code: "confirmation_required" });
  const swapped = await run(
    service.updateGroup(
      "g-open",
      groupUpdate({ memberIds: ["free"], confirmation: "DELETE" }),
    ),
    session,
  );
  expect(swapped.result.affectedUserIds).toEqual(["free", "writer"]);
});

it("refuses group changes that are empty, stale or out of range", async () => {
  world.groups = [
    ...world.groups,
    { id: "g-mix", name: "Mix", memberIds: ["writer", "reader"] },
  ];
  const session = await open("lead");
  await expect(
    run(service.updateGroup("g-open", groupUpdate({ memberIds: [] })), session),
  ).rejects.toMatchObject({ code: "last_membership" });
  await expect(
    run(
      service.updateGroup(
        "g-open",
        groupUpdate({ expected: { name: "Old", memberIds: ["writer"] } }),
      ),
      session,
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(
    run(
      service.updateGroup(
        "g-mix",
        groupUpdate({ expected: { name: "Mix", memberIds: ["writer"] } }),
      ),
      session,
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
});

it("deletes a group", async () => {
  world.groups = [
    ...world.groups,
    { id: "g-mix", name: "Mix", memberIds: ["writer", "reader"] },
  ];
  const session = await open("lead");
  const deleteGroup = vi
    .spyOn(session.groups, "deleteGroup")
    .mockResolvedValue(undefined);
  const result = await run(
    service.deleteGroup("g-open", {
      operationId: "op",
      expected: { name: "Open", memberIds: ["writer"] },
    }),
    session,
  );
  expect(result.result).toMatchObject({
    targetType: "group",
    affectedUserIds: ["writer"],
  });
  expect(deleteGroup).toHaveBeenCalledWith("lead", "g-open");
  await expect(
    run(
      service.deleteGroup("g-open", {
        operationId: "op",
        expected: { name: "Open", memberIds: [] },
      }),
      session,
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(
    run(
      service.deleteGroup("g-mix", {
        operationId: "op",
        expected: { name: "Mix", memberIds: ["writer"] },
      }),
      session,
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
});
