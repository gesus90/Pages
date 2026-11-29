import { describe, expect, it } from "vitest";

import { AgentIdentityService } from "./AgentIdentityService";

import { CAPABILITY } from "@/definition/Authorization";

import type { AccountAccess } from "@/definition/Authorization";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function account(overrides: Partial<AccountAccess> = {}): AccountAccess {
  return {
    userId: "user",
    role: null,
    isAdmin: false,
    mode: "role",
    firstName: "Ada",
    lastName: "Lovelace",
    isActive: true,
    departments: [],
    managedDepartments: [],
    allDepartments: false,
    allProjects: false,
    hasHadDepartment: false,
    ...overrides,
  };
}

function service(
  user: { isActive: boolean; mustChangePassword: boolean } | null,
  context: AccountAccess,
): AgentIdentityService {
  return new AgentIdentityService(
    stub({ getById: async () => user }),
    stub({ getContext: async () => context }),
  );
}

const usable = { isActive: true, mustChangePassword: false };

describe("AgentIdentityService", () => {
  it("rejects a missing, inactive or password-bound user", async () => {
    for (const user of [
      null,
      { isActive: false, mustChangePassword: false },
      { isActive: true, mustChangePassword: true },
    ]) {
      await expect(
        service(user, account()).verify("user"),
      ).rejects.toMatchObject({ code: "invalid_token", status: 401 });
    }
  });

  it("rejects an inactive account context", async () => {
    await expect(
      service(usable, account({ isActive: false })).verify("user"),
    ).rejects.toMatchObject({ code: "invalid_token" });
  });

  it("gives an administrator every capability", async () => {
    const identity = await service(
      usable,
      account({ isAdmin: true, mode: "admin" }),
    ).verify("user");
    expect(identity.isAdmin).toBe(true);
    expect(identity.permissions).toEqual(Object.values(CAPABILITY));
  });

  it("gives other accounts the permissions of their role, or none", async () => {
    const role = {
      id: "r",
      name: "Role",
      rank: 1,
      permissions: [CAPABILITY.MANAGE_USERS],
    };
    const withRole = await service(
      usable,
      account({ role: stub(role) }),
    ).verify("user");
    expect(withRole.permissions).toEqual([CAPABILITY.MANAGE_USERS]);
    expect(withRole.isAdmin).toBe(false);
    const without = await service(usable, account()).verify("user");
    expect(without.permissions).toEqual([]);
    expect(without.isManagement).toBe(false);
  });
});
