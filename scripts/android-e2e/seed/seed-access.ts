import { createHash } from "node:crypto";

import { createCanvas } from "@napi-rs/canvas";

import { AuthorizationRepository } from "../../../backend/database/repositories/AuthorizationRepository";
import { InstanceSettingsRepository } from "../../../backend/database/repositories/InstanceSettingsRepository";
import { UserGroupRepository } from "../../../backend/database/repositories/UserGroupRepository";
import { UserRepository } from "../../../backend/database/repositories/UserRepository";
import { AccountIdentityRepository } from "../../../backend/database/repositories/employee/AccountIdentityRepository";
import { AgentEmployeeRepository } from "../../../backend/database/repositories/employee/AgentEmployeeRepository";
import { ROLE } from "../../../definition/Role";
import { USER_AVATAR_TYPE } from "../../../definition/User";

import {
  E2E_ACCOUNT_KEYS,
  E2E_ACCOUNTS,
  E2E_AGENT,
  E2E_DEPARTMENTS,
  E2E_GROUPS,
  E2E_ROLES,
  E2E_SIMULATION,
  E2E_TIME_ZONE,
} from "./e2e-fixtures";

import type {
  AccountAccess,
  UserRole,
} from "../../../definition/Authorization";
import type { E2eAccountKey } from "./e2e-fixtures";
import type { SeedContext, SeedCounts } from "./seed-support";

const COMPANY_NAME = "E2E Testfirma";
const AVATAR_SIZE = 96;
const MARK_WIDTH = 8;

const MARK_PASSWORD_CHANGE = `
  UPDATE users
  SET must_change_password = 1
  WHERE id = $id;
`;

const INSERT_USER_SETTINGS = `
  INSERT INTO user_settings (
      user_id,
      language,
      timezone
  )
  VALUES (
      $user_id,
      'de',
      $timezone
  );
`;

/** The distinct colours of the two profile pictures the app compares. */
const AVATAR_COLOURS: Partial<Record<E2eAccountKey, string>> = {
  userA: "#2E7D6B",
  userB: "#C2571A",
};

function employeeRole(): UserRole {
  const role = E2E_ROLES.employee;
  return {
    id: role.id,
    name: role.name,
    rank: role.rank,
    departmentBound: true,
    permissions: role.permissions,
  };
}

/** The department of every account; the administrator sees all of them. */
function departmentsOf(key: E2eAccountKey): readonly string[] {
  return key === "admin" ? [] : [E2E_DEPARTMENTS.development.id];
}

async function insertAccount(
  context: SeedContext,
  repositories: {
    readonly users: UserRepository;
    readonly authorization: AuthorizationRepository;
  },
  key: E2eAccountKey,
): Promise<void> {
  const account = E2E_ACCOUNTS[key];
  const isAdmin = key === "admin";
  const role = isAdmin ? null : employeeRole();
  const passwordHash = context.passwordHashes.get(account.username);
  if (passwordHash === undefined)
    throw new Error(`No password hash for ${account.username}.`);
  await repositories.users.insert({
    id: account.id,
    username: account.username,
    displayName: account.displayName,
    passwordHash,
    role: isAdmin ? ROLE.ADMIN : ROLE.EMPLOYEE,
    authorization: {
      roleId: role?.id ?? null,
      isAdmin,
      mode: isAdmin ? "admin" : "role",
      firstName: account.firstName,
      lastName: account.lastName,
    },
    createdAt: context.clock.afterDays(-30),
  });
  const departments = departmentsOf(key);
  const access: AccountAccess = {
    userId: account.id,
    role,
    isAdmin,
    mode: isAdmin ? "admin" : "role",
    firstName: account.firstName,
    lastName: account.lastName,
    isActive: true,
    departments,
    managedDepartments: [],
    allDepartments: isAdmin,
    allProjects: isAdmin,
    hasHadDepartment: departments.length > 0,
  };
  await repositories.authorization.saveAccount(access);
  if (account.mustChangePassword)
    await context.database.execute(MARK_PASSWORD_CHANGE, { id: account.id });
  await context.database.execute(INSERT_USER_SETTINGS, {
    user_id: account.id,
    timezone: E2E_TIME_ZONE,
  });
}

/** A square picture in one colour with a white corner mark, the same in every run. */
async function avatarImage(colour: string): Promise<Buffer> {
  const canvas = createCanvas(AVATAR_SIZE, AVATAR_SIZE);
  const context = canvas.getContext("2d");
  const quarter = AVATAR_SIZE / 4;
  context.fillStyle = colour;
  context.fillRect(0, 0, AVATAR_SIZE, AVATAR_SIZE);
  context.fillStyle = "#FFFFFF";
  context.fillRect(quarter, quarter, AVATAR_SIZE / 2, MARK_WIDTH);
  context.fillRect(quarter, quarter, MARK_WIDTH, AVATAR_SIZE / 2);
  return canvas.encode("png");
}

async function seedAvatars(users: UserRepository): Promise<number> {
  let count = 0;
  for (const key of E2E_ACCOUNT_KEYS) {
    const colour = AVATAR_COLOURS[key];
    if (colour === undefined) continue;
    const account = E2E_ACCOUNTS[key];
    const png = await avatarImage(colour);
    const digest = createHash("sha256").update(png).digest("hex");
    await users.upsertAvatar(account.id, {
      mimeType: "image/png",
      filename: `${account.username}.png`,
      data: png,
    });
    await users.updateAvatarReference(account.id, {
      avatarType: USER_AVATAR_TYPE.IMAGE,
      avatarImageUrl: `/users/${account.id}/avatar?v=${digest}`,
    });
    count += 1;
  }
  return count;
}

/**
 * The agent employee of the agent chat. It runs on the simulated model, so
 * its answers come from the simulation, never from a provider.
 */
async function seedAgent(context: SeedContext): Promise<void> {
  await new AccountIdentityRepository(context.database).insertAgent(
    E2E_AGENT.id,
    {
      username: E2E_AGENT.username,
      displayName: E2E_AGENT.displayName,
      jobTitle: "Simulierter Agent",
      avatarColor: null,
    },
  );
  await new AgentEmployeeRepository(context.database).create(E2E_AGENT.id, {
    connectionId: E2E_SIMULATION.connectionId,
    model: E2E_SIMULATION.model,
    reasoningEffort: null,
    access: "read_only",
    soul: "Antworte kurz und sachlich.",
    instructions: "",
    isLearningEnabled: false,
    voiceId: null,
    voiceSpeedTenths: 10,
    memoryCharacters: 8000,
    dreamCharacters: 4000,
  });
}

/**
 * Writes the role, the departments, the four accounts, the agent employee
 * and the plan group.
 * @param context - The database and the fixed clock.
 * @returns What was written.
 * @remarks
 * The administrator sees everything. E2E Anna and E2E Ben belong to
 * E2E Entwicklung and the plan group; they differ in the shares of the quota
 * cards, the runs they own and the conversations they are in. E2E Wechsel has
 * to change the password before Pages lets the app in. E2E Anna and E2E Ben
 * have different profile pictures; every account uses the time zone
 * Europe/Berlin.
 */
export async function seedAccess(context: SeedContext): Promise<SeedCounts> {
  const authorization = new AuthorizationRepository(context.database);
  const users = new UserRepository(context.database);
  await authorization.saveRole(employeeRole());
  for (const department of Object.values(E2E_DEPARTMENTS))
    await authorization.saveDepartment(department);
  for (const key of E2E_ACCOUNT_KEYS)
    await insertAccount(context, { users, authorization }, key);
  await seedAgent(context);
  await new UserGroupRepository(context.database).save({
    id: E2E_GROUPS.planTeam.id,
    name: E2E_GROUPS.planTeam.name,
    memberIds: [
      E2E_ACCOUNTS.admin.id,
      E2E_ACCOUNTS.userA.id,
      E2E_ACCOUNTS.userB.id,
    ],
    leaderIds: [E2E_ACCOUNTS.admin.id],
  });
  await new InstanceSettingsRepository(context.database).save({
    companyName: COMPANY_NAME,
    primaryAdministratorId: E2E_ACCOUNTS.admin.id,
  });
  return {
    accounts: E2E_ACCOUNT_KEYS.length,
    agents: 1,
    departments: Object.keys(E2E_DEPARTMENTS).length,
    roles: 1,
    groups: Object.keys(E2E_GROUPS).length,
    avatars: await seedAvatars(users),
  };
}
