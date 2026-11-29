import { beforeEach, expect, it, vi } from "vitest";

import { PasswordHasher } from "@/backend/auth/PasswordHasher";
import { ADMINISTRATION_ROLE_ID, CAPABILITY } from "@/definition/Authorization";

import { McpUserError } from "./McpUserError";
import { McpUserSession } from "./McpUserSession";
import {
  McpUserWriteService,
  withoutConfirmation,
} from "./McpUserWriteService";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type {
  AccountAccess,
  Capability,
  UserRole,
} from "@/definition/Authorization";
import type { UserGroup } from "@/definition/UserGroup";
import type { McpUserCommand, McpUserMutation } from "./McpUserCommand";
import type {
  McpUserActiveRequest,
  McpUserAdministratorRequest,
  McpUserDepartmentsRequest,
  McpUserScopeRequest,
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

function patch(userId: string, overrides: Partial<AccountAccess>): void {
  world.accounts = world.accounts.map((candidate) =>
    candidate.userId === userId ? { ...candidate, ...overrides } : candidate,
  );
}

const service = new McpUserWriteService();

async function run(
  command: McpUserCommand,
  session: McpUserSession,
): Promise<McpUserMutation> {
  command.operation.guard(session);
  return command.apply(session);
}

it("drops the confirmation from what identifies a request", () => {
  expect(withoutConfirmation({ a: 1, confirmation: "DELETE" })).toEqual({
    a: 1,
    confirmation: undefined,
  });
});

it("creates an account and answers its temporary password", async () => {
  const session = await open("lead");
  const createUser = vi
    .spyOn(session.administration, "createUser")
    .mockResolvedValue({ temporaryPassword: "tmp" });
  const command = service.create({
    operationId: "op",
    username: " writer-name ",
    firstName: "W",
    lastName: "R",
    email: null,
    roleId: null,
    isAdmin: false,
    departmentIds: ["d1"],
  });
  expect(await run(command, session)).toEqual({
    result: {
      id: "writer",
      targetType: "person",
      changed: true,
      affectedUserIds: ["writer"],
    },
    credential: {
      user: { id: "writer", username: "writer-name" },
      temporaryPassword: "tmp",
    },
  });
  expect(createUser).toHaveBeenCalledWith(
    "lead",
    expect.objectContaining({ username: "writer-name", departments: ["d1"] }),
  );
  expect(() => command.operation.guard(session)).not.toThrow();
});

it("fails when the created account cannot be found", async () => {
  const session = await open("lead");
  vi.spyOn(session.administration, "createUser").mockResolvedValue({
    temporaryPassword: "tmp",
  });
  world.users = [];
  await expect(
    run(
      service.create({
        operationId: "op",
        username: "ghost",
        firstName: "G",
        lastName: "H",
        email: null,
        roleId: null,
        isAdmin: false,
        departmentIds: [],
      }),
      session,
    ),
  ).rejects.toThrow("missing");
  await expect(
    run(
      service.create({
        operationId: "op",
        username: "x",
        firstName: "G",
        lastName: "H",
        email: null,
        roleId: null,
        isAdmin: false,
        departmentIds: [],
      }),
      await open("reader"),
    ),
  ).rejects.toBeInstanceOf(McpUserError);
});

it("changes the profile fields that differ", async () => {
  const session = await open("lead");
  const updateProfile = vi
    .spyOn(session.administration, "updateProfile")
    .mockResolvedValue(undefined);
  const result = await run(
    service.update("writer", {
      operationId: "op",
      username: "new-name",
      firstName: "Same",
      email: null,
      expected: {
        username: "writer-name",
        firstName: "writer",
        email: "w@example.test",
      },
    }),
    session,
  );
  expect(result.result).toMatchObject({ changed: true });
  expect(updateProfile).toHaveBeenCalledWith("lead", "writer", {
    username: "new-name",
    firstName: "Same",
    lastName: "Test",
    email: null,
  });
});

it("keeps omitted profile fields and an unchanged profile", async () => {
  const session = await open("lead");
  const updateProfile = vi
    .spyOn(session.administration, "updateProfile")
    .mockResolvedValue(undefined);
  const result = await run(
    service.update("writer", {
      operationId: "op",
      lastName: "Test",
      email: "w@example.test",
      expected: { lastName: "Test" },
    }),
    session,
  );
  expect(result.result).toMatchObject({ changed: false, affectedUserIds: [] });
  expect(updateProfile).not.toHaveBeenCalled();
});

it("treats a missing email as null and changes it", async () => {
  const session = await open("lead");
  const updateProfile = vi
    .spyOn(session.administration, "updateProfile")
    .mockResolvedValue(undefined);
  await run(
    service.update("free", {
      operationId: "op",
      lastName: "Other",
      expected: { lastName: "Test" },
    }),
    session,
  );
  expect(updateProfile).toHaveBeenCalledWith(
    "lead",
    "free",
    expect.objectContaining({ email: null, lastName: "Other" }),
  );
});

it("refuses a profile change on a stale, unknown or protected account", async () => {
  const session = await open("lead");
  const stale = service.update("writer", {
    operationId: "op",
    lastName: "X",
    expected: { lastName: "Old" },
  });
  await expect(run(stale, session)).rejects.toMatchObject({ code: "conflict" });
  const protectedTarget = service.update("admin", {
    operationId: "op",
    lastName: "X",
    expected: { lastName: "Test" },
  });
  await expect(run(protectedTarget, session)).rejects.toMatchObject({
    code: "forbidden",
  });
  world.users = [];
  await expect(
    run(
      service.update("writer", {
        operationId: "op",
        lastName: "X",
        expected: { lastName: "Test" },
      }),
      session,
    ),
  ).rejects.toMatchObject({ code: "not_found" });
});

function activeRequest(
  isActive: boolean,
  expected: boolean,
  confirmation?: string,
): McpUserActiveRequest {
  return {
    operationId: "op",
    isActive,
    expected: { isActive: expected },
    confirmation,
  };
}

it("deactivates an account only with a confirmation", async () => {
  const session = await open("lead");
  const setActive = vi
    .spyOn(session.administration, "setActive")
    .mockResolvedValue(undefined);
  await expect(
    run(service.setActive("writer", activeRequest(false, true)), session),
  ).rejects.toMatchObject({ code: "confirmation_required" });
  const result = await run(
    service.setActive("writer", activeRequest(false, true, "DELETE")),
    session,
  );
  expect(result.result.changed).toBe(true);
  expect(setActive).toHaveBeenCalledWith("lead", "writer", false);
});

it("activates and keeps accounts without a confirmation", async () => {
  patch("writer", { isActive: false });
  const session = await open("lead");
  const setActive = vi
    .spyOn(session.administration, "setActive")
    .mockResolvedValue(undefined);
  await run(service.setActive("writer", activeRequest(true, false)), session);
  expect(setActive).toHaveBeenCalledWith("lead", "writer", true);
  setActive.mockClear();
  const unchanged = await run(
    service.setActive("writer", activeRequest(false, false)),
    session,
  );
  expect(unchanged.result.changed).toBe(false);
  expect(setActive).not.toHaveBeenCalled();
  await expect(
    run(service.setActive("writer", activeRequest(true, true)), session),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(
    run(service.setActive("admin", activeRequest(true, true)), session),
  ).rejects.toMatchObject({ code: "forbidden" });
});

it("resets a password with a confirmation and answers the temporary one", async () => {
  const session = await open("lead");
  const resetPassword = vi
    .spyOn(session.administration, "resetPassword")
    .mockResolvedValue({ temporaryPassword: "tmp" });
  await expect(
    run(service.resetPassword("writer", { operationId: "op" }), session),
  ).rejects.toMatchObject({ code: "confirmation_required" });
  const result = await run(
    service.resetPassword("writer", {
      operationId: "op",
      confirmation: "LÖSCHEN",
    }),
    session,
  );
  expect(result.credential).toEqual({
    user: { id: "writer", username: "writer-name" },
    temporaryPassword: "tmp",
  });
  expect(resetPassword).toHaveBeenCalledWith("lead", "writer");
  await expect(
    run(
      service.resetPassword("admin", {
        operationId: "op",
        confirmation: "DELETE",
      }),
      session,
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
});

function departmentsRequest(
  departmentIds: string[],
  expected: string[],
  confirmation?: string,
): McpUserDepartmentsRequest {
  return {
    operationId: "op",
    departmentIds,
    expected: { departmentIds: expected },
    confirmation,
  };
}

it("replaces memberships and asks before removing one", async () => {
  const session = await open("lead");
  const setMemberships = vi
    .spyOn(session.administration, "setMemberships")
    .mockResolvedValue(undefined);
  await expect(
    run(
      service.setDepartments("writer", departmentsRequest([], ["d1"])),
      session,
    ),
  ).rejects.toMatchObject({ code: "confirmation_required" });
  const removed = await run(
    service.setDepartments("writer", departmentsRequest([], ["d1"], "DELETE")),
    session,
  );
  expect(removed.result.changed).toBe(true);
  expect(setMemberships).toHaveBeenCalledWith("lead", "writer", []);
  setMemberships.mockClear();
  const same = await run(
    service.setDepartments("writer", departmentsRequest(["d1"], ["d1"])),
    session,
  );
  expect(same.result.changed).toBe(false);
  expect(setMemberships).not.toHaveBeenCalled();
  const added = await run(
    service.setDepartments("free", departmentsRequest(["d1"], [])),
    session,
  );
  expect(added.result.changed).toBe(true);
});

it("refuses memberships that break the rules", async () => {
  patch("writer", { hasHadDepartment: true });
  const session = await open("lead");
  await expect(
    run(
      service.setDepartments("writer", departmentsRequest([], ["d1"])),
      session,
    ),
  ).rejects.toMatchObject({ code: "last_membership" });
  await expect(
    run(
      service.setDepartments(
        "writer",
        departmentsRequest(["d1", "d2"], ["d1"]),
      ),
      session,
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    run(
      service.setDepartments("writer", departmentsRequest(["d1"], ["d3"])),
      session,
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(() =>
    service
      .setDepartments("writer", departmentsRequest(["d1"], ["d1"]))
      .operation.guard(session),
  ).not.toThrow();
});

const noScope = {
  managedDepartments: [] as string[],
  allDepartments: false,
  allProjects: false,
};

function scopeRequest(
  scope: typeof noScope,
  expected: typeof noScope,
  confirmation?: string,
): McpUserScopeRequest {
  return {
    operationId: "op",
    scope,
    expected: { scope: expected },
    confirmation,
  };
}

it("sets the management scope and asks before reducing it", async () => {
  patch("writer", {
    managedDepartments: ["d2", "d1"],
    allDepartments: true,
    allProjects: true,
  });
  const session = await open("admin");
  const setScope = vi
    .spyOn(session.administration, "setScope")
    .mockResolvedValue(undefined);
  const current = {
    managedDepartments: ["d1", "d2"],
    allDepartments: true,
    allProjects: true,
  };
  const kept = await run(
    service.setScope("writer", scopeRequest(current, current)),
    session,
  );
  expect(kept.result.changed).toBe(false);
  expect(setScope).not.toHaveBeenCalled();
  const reductions = [
    { ...current, allProjects: false },
    { ...current, allDepartments: false },
    { ...current, managedDepartments: ["d1"] },
  ];
  for (const next of reductions)
    await expect(
      run(service.setScope("writer", scopeRequest(next, current)), session),
    ).rejects.toMatchObject({ code: "confirmation_required" });
  const confirmed = await run(
    service.setScope("writer", scopeRequest(noScope, current, "DELETE")),
    session,
  );
  expect(confirmed.result.changed).toBe(true);
  expect(setScope).toHaveBeenCalledWith("admin", "writer", noScope);
});

it("widens a scope without a confirmation and refuses a stale one", async () => {
  const session = await open("admin");
  const setScope = vi
    .spyOn(session.administration, "setScope")
    .mockResolvedValue(undefined);
  const wider = {
    managedDepartments: ["d2"],
    allDepartments: true,
    allProjects: true,
  };
  await run(service.setScope("writer", scopeRequest(wider, noScope)), session);
  expect(setScope).toHaveBeenCalledOnce();
  await expect(
    run(service.setScope("writer", scopeRequest(wider, wider)), session),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(
    run(
      service.setScope("writer", scopeRequest(wider, wider)),
      await open("lead"),
    ),
  ).rejects.toBeInstanceOf(McpUserError);
});

function administratorRequest(
  isAdmin: boolean,
  expected: boolean,
  confirmation?: string,
): McpUserAdministratorRequest {
  return {
    operationId: "op",
    isAdmin,
    expected: { isAdmin: expected },
    confirmation,
  };
}

it("grants and revokes administrator eligibility with a confirmation", async () => {
  patch("free", { isAdmin: true });
  const session = await open("admin");
  const setAdministrator = vi
    .spyOn(session.administration, "setAdministrator")
    .mockResolvedValue(undefined);
  const grant = administratorRequest(true, false);
  await expect(
    run(service.setAdministrator("writer", grant), session),
  ).rejects.toMatchObject({
    confirmation: { effects: ["administrator_granted"] },
  });
  await expect(
    run(
      service.setAdministrator("free", administratorRequest(false, true)),
      session,
    ),
  ).rejects.toMatchObject({
    confirmation: { effects: ["administrator_revoked"] },
  });
  const granted = await run(
    service.setAdministrator(
      "writer",
      administratorRequest(true, false, "DELETE"),
    ),
    session,
  );
  expect(granted.result.changed).toBe(true);
  expect(setAdministrator).toHaveBeenCalledWith("admin", "writer", true);
  setAdministrator.mockClear();
  const unchanged = await run(
    service.setAdministrator("writer", administratorRequest(false, false)),
    session,
  );
  expect(unchanged.result.changed).toBe(false);
  expect(setAdministrator).not.toHaveBeenCalled();
  await expect(
    run(
      service.setAdministrator("writer", administratorRequest(true, true)),
      session,
    ),
  ).rejects.toMatchObject({ code: "conflict" });
});
