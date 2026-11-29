import { describe, expect, it, vi } from "vitest";

import {
  account,
  administrator,
  DEPARTMENTS,
  errorCode,
  MANAGEMENT_ROLE,
  MANAGER_ROLE,
  MEMBER_ROLE,
  rejection,
  USER_MANAGER_ROLE,
} from "./AdministrationTestFixture";
import { UserCreationService } from "./UserCreationService";
import { EmailTakenError } from "@/backend/error/UserErrors";

import type { ServerCache } from "@/backend/cache/ServerCache";
import type { PasswordHasher } from "@/backend/auth/PasswordHasher";
import type { AuthorizationRepository } from "@/backend/database/repositories/AuthorizationRepository";
import type {
  AccountAccess,
  AccountCreateInput,
} from "@/definition/Authorization";

const INPUT: AccountCreateInput = {
  username: " jane ",
  firstName: " Jane ",
  lastName: " Doe ",
  email: "jane@example.com",
  roleId: MEMBER_ROLE.id,
  isAdmin: false,
  departments: [],
};

interface Harness {
  readonly service: UserCreationService;
  readonly users: {
    readonly findByEmail: ReturnType<typeof vi.fn>;
    readonly insert: ReturnType<typeof vi.fn>;
  };
  readonly repository: { readonly saveAccount: ReturnType<typeof vi.fn> };
  readonly cache: { readonly invalidateUsers: ReturnType<typeof vi.fn> };
}

/** Builds the service over a mocked repository that knows the given accounts. */
function setup(
  accounts: readonly AccountAccess[],
  existingEmail = false,
): Harness {
  const users = {
    findByEmail: vi.fn(async () => (existingEmail ? { id: "other" } : null)),
    insert: vi.fn(),
  };
  const repository = {
    snapshot: vi.fn(async () => ({
      accounts,
      roles: [MEMBER_ROLE, MANAGER_ROLE, USER_MANAGER_ROLE, MANAGEMENT_ROLE],
      departments: DEPARTMENTS,
    })),
    transaction: vi.fn(
      async (work: (scope: unknown) => Promise<unknown>): Promise<unknown> =>
        work(repository),
    ),
    users: () => users,
    saveAccount: vi.fn(),
  };
  const cache = { invalidateUsers: vi.fn() };
  const service = new UserCreationService(
    repository as unknown as AuthorizationRepository,
    cache as unknown as ServerCache,
    {
      hash: async (value: string) => `hash:${value}`,
    } as unknown as PasswordHasher,
    "ui",
  );

  return { service, users, repository, cache };
}

describe("UserCreationService", () => {
  it("creates an account and returns the temporary password", async () => {
    const { service, users, repository, cache } = setup([administrator()]);

    const result = await service.create("admin", {
      ...INPUT,
      departments: ["d1"],
    });

    expect(result.temporaryPassword).not.toBe("");
    expect(users.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        username: "jane",
        displayName: "Jane Doe",
        passwordHash: `hash:${result.temporaryPassword}`,
        mustChangePassword: true,
      }),
    );
    expect(repository.saveAccount).toHaveBeenCalledWith(
      expect.objectContaining({ departments: ["d1"] }),
    );
    expect(cache.invalidateUsers).toHaveBeenCalled();
  });

  it("creates an administrator without a role or email", async () => {
    const { service, users } = setup([administrator()]);

    await service.create("admin", {
      ...INPUT,
      email: null,
      roleId: null,
      isAdmin: true,
    });

    expect(users.findByEmail).not.toHaveBeenCalled();
    const inserted: unknown = users.insert.mock.calls[0]?.[0];
    const authorization: unknown = Reflect.get(
      Object(inserted),
      "authorization",
    );
    expect(Reflect.get(Object(authorization), "roleId")).toBeNull();
    expect(Reflect.get(Object(authorization), "mode")).toBe("admin");
  });

  it("delivers the password instead of returning it", async () => {
    const { service } = setup([administrator()]);
    const send = vi.fn();

    const result = await service.create("admin", INPUT, { send });

    expect(result.temporaryPassword).toBe("");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "jane@example.com",
        username: " jane ",
      }),
    );
  });

  it("rejects a delivery without an email address", async () => {
    const { service } = setup([administrator()]);
    const send = vi.fn();

    const error = await rejection(
      service.create("admin", { ...INPUT, email: null }, { send }),
    );

    expect(errorCode(error)).toBe("invalidInput");
    expect(send).not.toHaveBeenCalled();
  });

  it("rejects an email that is already taken", async () => {
    const { service, users } = setup([administrator()], true);

    const error = await rejection(service.create("admin", INPUT));

    expect(error).toBeInstanceOf(EmailTakenError);
    expect(users.insert).not.toHaveBeenCalled();
  });
});

describe("UserCreationService rights", () => {
  it("rejects actors without the right to manage users", async () => {
    const { service } = setup([account("plain")]);

    const error = await rejection(service.create("plain", INPUT));

    expect(errorCode(error)).toBe("forbidden");
  });

  it("keeps the management role from creating without delivery", async () => {
    const { service } = setup([account("boss", { role: MANAGEMENT_ROLE })]);

    const error = await rejection(service.create("boss", INPUT));

    expect(Reflect.get(Object(error), "code")).toBe("FORBIDDEN");
  });

  it("lets the management role create with delivery", async () => {
    const { service } = setup([account("boss", { role: MANAGEMENT_ROLE })]);
    const send = vi.fn();

    await service.create("boss", INPUT, { send });

    expect(send).toHaveBeenCalled();
  });

  it("allows only human administrators to create administrators", async () => {
    const { service } = setup([
      account("manager", { role: MANAGER_ROLE }),
      administrator("agent", {
        isAgent: true,
        hasAgentAdministratorRights: true,
      }),
    ]);
    const input = { ...INPUT, roleId: null, isAdmin: true };

    expect(errorCode(await rejection(service.create("manager", input)))).toBe(
      "forbidden",
    );
    expect(errorCode(await rejection(service.create("agent", input)))).toBe(
      "forbidden",
    );
  });

  it("rejects an unknown role and a missing role for non-administrators", async () => {
    const { service } = setup([administrator()]);

    expect(
      errorCode(
        await rejection(service.create("admin", { ...INPUT, roleId: "x" })),
      ),
    ).toBe("invalidInput");
    expect(
      errorCode(
        await rejection(service.create("admin", { ...INPUT, roleId: null })),
      ),
    ).toBe("invalidInput");
  });

  it("rejects roles the actor may not assign", async () => {
    const { service } = setup([
      account("manager", { role: USER_MANAGER_ROLE }),
    ]);

    const error = await rejection(
      service.create("manager", { ...INPUT, roleId: MANAGER_ROLE.id }),
    );

    expect(errorCode(error)).toBe("forbidden");
  });

  it("rejects department memberships out of scope or unknown", async () => {
    const { service } = setup([
      account("manager", { role: USER_MANAGER_ROLE, departments: ["d1"] }),
      administrator(),
    ]);

    const outOfScope = await rejection(
      service.create("manager", { ...INPUT, departments: ["d2"] }),
    );
    const unknown = await rejection(
      service.create("admin", { ...INPUT, departments: ["zzz"] }),
    );

    expect(errorCode(outOfScope)).toBe("forbidden");
    expect(errorCode(unknown)).toBe("invalidInput");
  });
});
