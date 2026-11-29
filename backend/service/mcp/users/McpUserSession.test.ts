import { beforeEach, expect, it, vi } from "vitest";

import { PasswordHasher } from "@/backend/auth/PasswordHasher";
import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { ADMINISTRATION_ROLE_ID, CAPABILITY } from "@/definition/Authorization";

import { McpUserError } from "./McpUserError";
import {
  MCP_USER_CONFIRMATION_WORDS,
  McpUserSession,
  requireMcpUserConfirmation,
  requireMcpUserCurrent,
  requireMcpUserRight,
  sortedIds,
} from "./McpUserSession";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type {
  AccountAccess,
  Capability,
  UserRole,
} from "@/definition/Authorization";
import type { UserGroup } from "@/definition/UserGroup";

const world = vi.hoisted(() => ({
  accounts: [] as AccountAccess[],
  roles: [] as UserRole[],
  departments: [] as { id: string; name: string }[],
  groups: [] as UserGroup[],
}));

vi.mock("@/backend/database/repositories/AuthorizationRepository", () => ({
  AuthorizationRepository: class {
    public snapshot = async (): Promise<unknown> => ({
      accounts: world.accounts,
      roles: world.roles,
      departments: world.departments,
    });
    public groups = (): unknown => ({ findAll: async () => world.groups });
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
    account("off", { isActive: false }),
    account("multi", { departments: ["d1", "d3"] }),
  ];
  world.groups = [
    { id: "g-open", name: "Open", memberIds: ["writer"] },
    { id: "g-hidden", name: "Hidden", memberIds: ["reader"] },
    { id: "g-empty", name: "Empty", memberIds: [] },
  ];
});

it("opens a session for an active actor only", async () => {
  await expect(open("lead")).resolves.toBeInstanceOf(McpUserSession);
  await expect(open("off")).rejects.toMatchObject({ code: "invalid_token" });
  await expect(open("nobody")).rejects.toMatchObject({ code: "invalid_token" });
});

it("checks rights, current state and confirmations", () => {
  expect(() => requireMcpUserRight(true)).not.toThrow();
  expect(() => requireMcpUserRight(false)).toThrow(McpUserError);
  expect(() => requireMcpUserCurrent({ a: 1 }, { a: 1 })).not.toThrow();
  expect(() => requireMcpUserCurrent({ a: 1 }, { a: 2 })).toThrow(McpUserError);
  const question = {
    target: { type: "person", id: "u" },
    effects: ["x"],
    affectedUserIds: ["u"],
  };
  expect(() => requireMcpUserConfirmation("DELETE", question)).not.toThrow();
  expect(() => requireMcpUserConfirmation("LÖSCHEN", question)).not.toThrow();
  expect(() => requireMcpUserConfirmation(undefined, question)).toThrow(
    McpUserError,
  );
  try {
    requireMcpUserConfirmation("no", question);
  } catch (error) {
    expect(error).toMatchObject({
      confirmation: { ...question, words: MCP_USER_CONFIRMATION_WORDS },
    });
  }
  expect(sortedIds(["b", "a"])).toEqual(["a", "b"]);
});

it("requires access to the user management", async () => {
  expect((await open("lead")).requireManagement()).toBeUndefined();
  const session = await open("reader");
  expect(() => session.requireManagement()).toThrow(McpUserError);
});

it("requires capabilities, naming the reason for the management role", async () => {
  const boss = await open("boss");
  expect(() => boss.requireCapability(CAPABILITY.MANAGE_USERS)).not.toThrow();
  expect(() => boss.requireCapability(CAPABILITY.MANAGE_ROLES)).toThrow(
    AgentOperationError,
  );
  expect(() => boss.requireCapability(CAPABILITY.MANAGE_DEPARTMENTS)).toThrow(
    AgentOperationError,
  );
  try {
    boss.requireCapability(CAPABILITY.MANAGE_ROLES);
  } catch (error) {
    expect(error).toMatchObject({ details: { reason: "role_grant" } });
  }
  try {
    boss.requireCapability(CAPABILITY.MANAGE_DEPARTMENTS);
  } catch (error) {
    expect(error).toMatchObject({ details: { reason: "core_system" } });
  }
  const plain = await open("reader");
  expect(() => plain.requireCapability(CAPABILITY.WRITE)).toThrow(McpUserError);
});

it("requires personal administrator eligibility", async () => {
  expect((await open("admin")).isAdministrator).toBe(true);
  const boss = await open("boss");
  expect(() => boss.requireAdministrator()).toThrow(AgentOperationError);
  const manager = await open("lead");
  expect(() => manager.requireAdministrator()).toThrow(McpUserError);
  expect((await open("admin")).requireAdministrator()).toBeUndefined();
});

it("fingerprints the actor facts", async () => {
  const first = (await open("lead")).rightsFingerprint();
  expect(first).toMatch(/^[0-9a-f]{64}$/u);
  world.accounts = world.accounts.map((candidate) =>
    candidate.userId === "lead"
      ? { ...candidate, allProjects: true }
      : candidate,
  );
  expect((await open("lead")).rightsFingerprint()).not.toBe(first);
});

it("resolves visible accounts and hides the others alike", async () => {
  const session = await open("lead");
  expect(session.visibleAccount("writer").userId).toBe("writer");
  expect(() => session.visibleAccount("reader")).toThrow(McpUserError);
  expect(() => session.visibleAccount("nobody")).toThrow(McpUserError);
  expect(session.canSee(world.accounts[3])).toBe(false);
  expect(session.visibleIds(world.accounts)).toEqual([
    "admin",
    "boss",
    "free",
    "lead",
    "multi",
    "off",
    "writer",
  ]);
});

it("lists and resolves the role catalog", async () => {
  const session = await open("lead");
  expect(session.visibleRoles().map((item) => item.id)).toEqual([
    "reader",
    "writer",
  ]);
  expect(session.visibleRole("writer").id).toBe("writer");
  expect(() => session.visibleRole(ADMINISTRATION_ROLE_ID)).toThrow(
    McpUserError,
  );
  expect(session.holders("reader").map((item) => item.userId)).toEqual([
    "reader",
    "free",
  ]);
  expect(session.canEditRole(writer)).toBe(true);
  expect(session.canEditRole(lead)).toBe(false);
});

it("lists the departments the actor sees", async () => {
  expect(
    (await open("admin")).visibleDepartments().map((item) => item.id),
  ).toEqual(["d1", "d2", "d3"]);
  const plain = await open("writer");
  expect(plain.visibleDepartments().map((item) => item.id)).toEqual(["d1"]);
  const viaMember = await open("lead");
  expect(viaMember.visibleDepartments().map((item) => item.id)).toEqual([
    "d1",
    "d3",
  ]);
  expect(viaMember.visibleDepartment("d1").name).toBe("One");
  expect(() => viaMember.visibleDepartment("d2")).toThrow(McpUserError);
  expect(viaMember.departmentMembers("d1").map((item) => item.userId)).toEqual([
    "lead",
    "writer",
    "multi",
  ]);
});

it("lists the groups the actor sees", async () => {
  expect(await (await open("reader")).visibleGroups()).toEqual([]);
  const session = await open("lead");
  expect((await session.visibleGroups()).map((item) => item.id)).toEqual([
    "g-open",
    "g-empty",
  ]);
  expect((await session.visibleGroup("g-open")).name).toBe("Open");
  await expect(session.visibleGroup("g-hidden")).rejects.toBeInstanceOf(
    McpUserError,
  );
  const group = world.groups[0];
  expect(session.groupMembers(group).map((item) => item.userId)).toEqual([
    "writer",
  ]);
  expect(session.canChangeGroup(group)).toBe(true);
  expect(session.canChangeGroup(world.groups[1])).toBe(false);
});
