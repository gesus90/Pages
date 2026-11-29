import { vi } from "vitest";

import { AdministrationService } from "./AdministrationService";
import { ADMINISTRATION_ROLE_ID, CAPABILITY } from "@/definition/Authorization";

import type { ServerCache } from "@/backend/cache/ServerCache";
import type { PasswordHasher } from "@/backend/auth/PasswordHasher";
import type {
  AuthorizationRepository,
  AuthorizationSnapshot,
} from "@/backend/database/repositories/AuthorizationRepository";
import type {
  AccountAccess,
  AccountProfileInput,
  Department,
  UserRole,
} from "@/definition/Authorization";

export const MEMBER_ROLE: UserRole = {
  id: "role-member",
  name: "Member",
  rank: 1,
  departmentBound: false,
  permissions: [CAPABILITY.WRITE],
};
export const MANAGER_ROLE: UserRole = {
  id: "role-manager",
  name: "Manager",
  rank: 5,
  departmentBound: false,
  permissions: [
    CAPABILITY.WRITE,
    CAPABILITY.MANAGE_USERS,
    CAPABILITY.MANAGE_ROLES,
    CAPABILITY.MANAGE_DEPARTMENTS,
  ],
};
export const USER_MANAGER_ROLE: UserRole = {
  id: "role-user-manager",
  name: "User manager",
  rank: 5,
  departmentBound: false,
  permissions: [CAPABILITY.MANAGE_USERS],
};
export const MANAGEMENT_ROLE: UserRole = {
  id: ADMINISTRATION_ROLE_ID,
  name: "Management",
  rank: 9,
  departmentBound: false,
  permissions: [],
};

export const DEPARTMENTS: readonly Department[] = [
  { id: "d1", name: "One" },
  { id: "d2", name: "Two" },
  { id: "d3", name: "Three" },
];

/** Builds an active ordinary account with the given overrides. */
export function account(
  userId: string,
  overrides: Partial<AccountAccess> = {},
): AccountAccess {
  return {
    userId,
    role: MEMBER_ROLE,
    isAdmin: false,
    mode: "role",
    firstName: "First",
    lastName: "Last",
    isActive: true,
    departments: [],
    managedDepartments: [],
    allDepartments: false,
    allProjects: false,
    hasHadDepartment: false,
    ...overrides,
  };
}

/** Builds an active administrator in admin mode. */
export function administrator(
  userId = "admin",
  overrides: Partial<AccountAccess> = {},
): AccountAccess {
  return account(userId, {
    isAdmin: true,
    mode: "admin",
    role: null,
    ...overrides,
  });
}

export interface Fixture {
  readonly service: AdministrationService;
  readonly repository: {
    readonly saveAccount: ReturnType<typeof vi.fn>;
    readonly users: {
      readonly findAll: ReturnType<typeof vi.fn>;
      readonly findEmailsByUserIds: ReturnType<typeof vi.fn>;
      readonly updateProfile: ReturnType<typeof vi.fn>;
      readonly resetPasswordHash: ReturnType<typeof vi.fn>;
      readonly setActive: ReturnType<typeof vi.fn>;
      readonly updateRole: ReturnType<typeof vi.fn>;
    };
  };
  readonly cache: Record<string, ReturnType<typeof vi.fn>>;
  readonly hash: ReturnType<typeof vi.fn>;
}

/** Builds the service over a mocked authorization repository and cache. */
export function fixture(
  accounts: readonly AccountAccess[],
  channel: "ui" | "mcp" = "ui",
): Fixture {
  const snapshot: AuthorizationSnapshot = {
    accounts,
    roles: [MEMBER_ROLE, MANAGER_ROLE, USER_MANAGER_ROLE, MANAGEMENT_ROLE],
    departments: DEPARTMENTS,
  };
  const users = {
    findAll: vi.fn(async () =>
      accounts.map((entry) => ({
        id: entry.userId,
        username: entry.userId,
        displayName: entry.userId,
      })),
    ),
    findEmailsByUserIds: vi.fn(
      async () => new Map<string, string>([["admin", "admin@example.com"]]),
    ),
    updateProfile: vi.fn(),
    resetPasswordHash: vi.fn(),
    setActive: vi.fn(),
    updateRole: vi.fn(),
  };
  const repository = {
    snapshot: vi.fn(async () => snapshot),
    transaction: vi.fn(
      async (work: (scope: unknown) => Promise<unknown>): Promise<unknown> =>
        work(repository),
    ),
    users: () => users,
    saveAccount: vi.fn(),
  };
  const cache = Object.fromEntries(
    [
      "invalidateUsers",
      "invalidateProjectMembership",
      "invalidatePrefix",
      "invalidateProjectsList",
      "invalidateWorkItems",
      "invalidateLabels",
      "invalidateGitHub",
    ].map((name) => [name, vi.fn()]),
  );
  const hash = vi.fn(async (password: string) => `hash:${password}`);
  const service = new AdministrationService(
    repository as unknown as AuthorizationRepository,
    cache as unknown as ServerCache,
    { hash } as unknown as PasswordHasher,
    channel,
  );

  return {
    service,
    repository: { saveAccount: repository.saveAccount, users },
    cache,
    hash,
  };
}

/** Returns the error a promise rejects with. */
export function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.catch((error: unknown) => error);
}

/** Reads the `code` of an error. */
export function errorCode(error: unknown): unknown {
  return Reflect.get(Object(error), "code");
}

/** Reads the `reason` of the details of an error. */
export function errorReason(error: unknown): unknown {
  return Reflect.get(Object(Reflect.get(Object(error), "details")), "reason");
}

export const PROFILE: AccountProfileInput = {
  username: "jane",
  firstName: "Jane",
  lastName: "Doe",
  email: "jane@example.com",
};
