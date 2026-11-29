import { expect, it, vi } from "vitest";

import { CAPABILITY } from "@/definition/Authorization";

import {
  ConversationAliasDirectory,
  ConversationMentionAliases,
} from "./ConversationMentionAliases";

import type { AuthorizationRepository } from "@/backend/database/repositories/AuthorizationRepository";
import type { AccountAccess, UserRole } from "@/definition/Authorization";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function roleOf(...permissions: UserRole["permissions"][number][]): UserRole {
  return {
    id: "role",
    name: "Role",
    rank: 1,
    departmentBound: false,
    permissions,
  };
}

function accountOf(
  userId: string,
  overrides: Partial<AccountAccess> = {},
): AccountAccess {
  return {
    userId,
    role: null,
    isAdmin: false,
    mode: "role",
    firstName: userId,
    lastName: "",
    isActive: true,
    departments: [],
    managedDepartments: [],
    allDepartments: false,
    allProjects: false,
    hasHadDepartment: false,
    ...overrides,
  };
}

const departments = [
  { id: "d1", name: "Sales Team" },
  { id: "d2", name: "Legal" },
  { id: "d3", name: "Ops" },
  { id: "d4", name: "Team" },
  { id: "d5", name: "!!!" },
];

function directoryOf(
  accounts: AccountAccess[],
  groups: { id: string; name: string; memberIds: string[] }[] = [],
): ConversationAliasDirectory {
  return new ConversationAliasDirectory(
    { roles: [], departments, accounts },
    groups,
  );
}

it("gives an unknown or inactive person no aliases", () => {
  const directory = directoryOf([accountOf("off", { isActive: false })]);

  expect(directory.forPerson("nobody")).toEqual([]);
  expect(directory.forPerson("off")).toEqual([]);
});

it("shows an administrator every department and the groups of the directory", () => {
  const admin = accountOf("a", { isAdmin: true, mode: "admin" });
  const member = accountOf("m", { departments: ["d1"] });
  const directory = directoryOf(
    [admin, member],
    [
      { id: "g1", name: "Core Crew", memberIds: ["m"] },
      { id: "g2", name: "Empty", memberIds: [] },
    ],
  );

  expect(directory.forPerson("a")).toEqual([
    { name: "core-crew", memberIds: ["m"], kind: "group" },
    { name: "empty", memberIds: [], kind: "group" },
    { name: "sales-team", kind: "department", memberIds: ["m"] },
    { name: "legal", kind: "department", memberIds: [] },
    { name: "ops", kind: "department", memberIds: [] },
  ]);
});

it("shows a person the own groups and departments, never reserved names", () => {
  const person = accountOf("p", { departments: ["d2", "d4"] });
  const directory = directoryOf(
    [person],
    [
      { id: "g1", name: "Mine", memberIds: ["p"] },
      { id: "g2", name: "Others", memberIds: ["x"] },
      { id: "g3", name: "Alle", memberIds: ["p"] },
    ],
  );

  expect(directory.forPerson("p")).toEqual([
    { name: "mine", memberIds: ["p"], kind: "group" },
    { name: "legal", kind: "department", memberIds: ["p"] },
  ]);
});

it("shows managed departments and departments of visible accounts", () => {
  const manager = accountOf("m", {
    role: roleOf(CAPABILITY.MANAGE_DEPARTMENTS, CAPABILITY.MANAGE_USERS),
    managedDepartments: ["d3"],
    departments: ["d1"],
  });
  const colleague = accountOf("c", { departments: ["d1", "d2"] });
  const directory = directoryOf(
    [manager, colleague],
    [{ id: "g", name: "Seen", memberIds: ["c"] }],
  );

  const names = directory.forPerson("m").map((alias) => alias.name);

  expect(names).toEqual(["seen", "sales-team", "legal", "ops"]);
});

it("hides a group from a manager who sees none of its members", () => {
  const manager = accountOf("m", {
    role: roleOf(CAPABILITY.MANAGE_USERS, CAPABILITY.MANAGE_ROLES),
    departments: ["d1"],
  });
  const hidden = accountOf("h", { departments: ["d2"] });
  const directory = directoryOf(
    [manager, hidden],
    [{ id: "g", name: "Hidden", memberIds: ["h"] }],
  );

  expect(directory.forPerson("m").map((alias) => alias.name)).toEqual([
    "sales-team",
  ]);
});

it("reads the snapshot and the groups of the repository", async () => {
  const snapshot = { roles: [], departments: [], accounts: [accountOf("p")] };
  const findAll = vi.fn(async () => [
    { id: "g", name: "Mine", memberIds: ["p"] },
  ]);
  const repository = doubleOf<
    Pick<AuthorizationRepository, "snapshot" | "groups">
  >({
    snapshot: vi.fn(async () => snapshot),
    groups: () => ({ findAll }),
  });

  const directory = await new ConversationMentionAliases(repository).read();

  expect(directory.forPerson("p")).toEqual([
    { name: "mine", memberIds: ["p"], kind: "group" },
  ]);
});
