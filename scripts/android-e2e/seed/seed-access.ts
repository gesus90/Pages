import { AuthorizationRepository } from "../../../backend/database/repositories/AuthorizationRepository";
import { InstanceSettingsRepository } from "../../../backend/database/repositories/InstanceSettingsRepository";
import { UserGroupRepository } from "../../../backend/database/repositories/UserGroupRepository";
import { UserRepository } from "../../../backend/database/repositories/UserRepository";
import { ROLE } from "../../../definition/Role";

import {
  E2E_ACCOUNTS,
  E2E_DEPARTMENTS,
  E2E_GROUPS,
  E2E_ROLES,
} from "./e2e-fixtures";

import type {
  AccountAccess,
  UserRole,
} from "../../../definition/Authorization";
import type { E2eAccountKey } from "./e2e-fixtures";
import type { SeedContext, SeedCounts } from "./seed-support";

const COMPANY_NAME = "E2E Testfirma";

/** How each account is placed: its role, its department and whether it administers. */
const PLACEMENT: Readonly<
  Record<
    E2eAccountKey,
    {
      readonly role: UserRole | null;
      readonly departmentIds: readonly string[];
    }
  >
> = {
  admin: { role: null, departmentIds: [] },
  user: {
    role: roleOf(E2E_ROLES.employee),
    departmentIds: [E2E_DEPARTMENTS.development.id],
  },
  reader: {
    role: roleOf(E2E_ROLES.reader),
    departmentIds: [E2E_DEPARTMENTS.sales.id],
  },
};

function roleOf(role: {
  readonly id: string;
  readonly name: string;
  readonly rank: number;
  readonly permissions: UserRole["permissions"];
}): UserRole {
  return {
    id: role.id,
    name: role.name,
    rank: role.rank,
    departmentBound: true,
    permissions: role.permissions,
  };
}

function accountKeys(): readonly E2eAccountKey[] {
  return ["admin", "user", "reader"];
}

async function insertAccount(
  context: SeedContext,
  users: UserRepository,
  authorization: AuthorizationRepository,
  key: E2eAccountKey,
): Promise<void> {
  const account = E2E_ACCOUNTS[key];
  const placement = PLACEMENT[key];
  const isAdmin = key === "admin";
  const passwordHash = context.passwordHashes.get(account.username);
  if (passwordHash === undefined)
    throw new Error(`No password hash for ${account.username}.`);
  await users.insert({
    id: account.id,
    username: account.username,
    displayName: account.displayName,
    passwordHash,
    role: isAdmin ? ROLE.ADMIN : ROLE.EMPLOYEE,
    authorization: {
      roleId: placement.role?.id ?? null,
      isAdmin,
      mode: isAdmin ? "admin" : "role",
      firstName: account.firstName,
      lastName: account.lastName,
    },
    createdAt: context.clock.afterDays(-30),
  });
  const access: AccountAccess = {
    userId: account.id,
    role: placement.role,
    isAdmin,
    mode: isAdmin ? "admin" : "role",
    firstName: account.firstName,
    lastName: account.lastName,
    isActive: true,
    departments: placement.departmentIds,
    managedDepartments: [],
    allDepartments: isAdmin,
    allProjects: isAdmin,
    hasHadDepartment: placement.departmentIds.length > 0,
  };
  await authorization.saveAccount(access);
}

/**
 * Writes roles, departments, the three accounts and the plan group.
 * @param context - The database and the fixed clock.
 * @returns What was written.
 * @remarks
 * The accounts differ in what they are shared with: the administrator sees
 * everything, the user only the project and the plan of the department
 * E2E Entwicklung, the reader only the project of E2E Vertrieb.
 */
export async function seedAccess(context: SeedContext): Promise<SeedCounts> {
  const authorization = new AuthorizationRepository(context.database);
  const users = new UserRepository(context.database);
  for (const role of Object.values(E2E_ROLES))
    await authorization.saveRole(roleOf(role));
  for (const department of Object.values(E2E_DEPARTMENTS))
    await authorization.saveDepartment(department);
  for (const key of accountKeys())
    await insertAccount(context, users, authorization, key);
  await new UserGroupRepository(context.database).save({
    id: E2E_GROUPS.platformTeam.id,
    name: E2E_GROUPS.platformTeam.name,
    memberIds: [E2E_ACCOUNTS.admin.id, E2E_ACCOUNTS.user.id],
    leaderIds: [E2E_ACCOUNTS.admin.id],
  });
  await new InstanceSettingsRepository(context.database).save({
    companyName: COMPANY_NAME,
    primaryAdministratorId: E2E_ACCOUNTS.admin.id,
  });
  return {
    accounts: accountKeys().length,
    departments: Object.keys(E2E_DEPARTMENTS).length,
    roles: Object.keys(E2E_ROLES).length,
    groups: Object.keys(E2E_GROUPS).length,
  };
}
