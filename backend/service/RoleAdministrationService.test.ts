import { describe, expect, it, vi } from "vitest";

import { CAPABILITY } from "@/definition/Authorization";

import { RoleAdministrationService } from "./RoleAdministrationService";
import {
  MANAGER_ROLE,
  MEMBER_ROLE,
  account,
  administrator,
  errorCode,
  rejection,
} from "./AdministrationTestFixture";

import type { ServerCache } from "@/backend/cache/ServerCache";
import type { AuthorizationRepository } from "@/backend/database/repositories/AuthorizationRepository";
import type { AccountAccess, UserRole } from "@/definition/Authorization";

const NEW_ROLE: UserRole = {
  id: "role-new",
  name: "  Reviewer ",
  rank: 1,
  departmentBound: false,
  permissions: [CAPABILITY.WRITE],
};

function createService(
  accounts: readonly AccountAccess[],
  roles: readonly UserRole[] = [MEMBER_ROLE, MANAGER_ROLE],
): {
  service: RoleAdministrationService;
  repository: Record<string, ReturnType<typeof vi.fn>>;
  cache: { invalidateProjectMembership: ReturnType<typeof vi.fn> };
} {
  const snapshot = { accounts, roles, departments: [] };
  const updateRole = vi.fn();
  const repository: Record<string, ReturnType<typeof vi.fn>> = {
    snapshot: vi.fn(async () => snapshot),
    transaction: vi.fn(async (work: (scope: unknown) => Promise<unknown>) =>
      work(repository),
    ),
    users: vi.fn(() => ({ updateRole })),
    saveRole: vi.fn(),
    deleteRole: vi.fn(),
  };
  const cache = { invalidateProjectMembership: vi.fn() };
  const service = new RoleAdministrationService(
    repository as unknown as AuthorizationRepository,
    cache as unknown as ServerCache,
  );

  return { service, repository, cache };
}

describe("RoleAdministrationService", () => {
  it("creates a role with a trimmed name and refreshes projections", async () => {
    const { service, repository, cache } = createService([administrator()]);

    await service.saveRole("admin", NEW_ROLE);

    expect(repository.saveRole).toHaveBeenCalledWith({
      ...NEW_ROLE,
      name: "Reviewer",
    });
    expect(cache.invalidateProjectMembership).toHaveBeenCalledOnce();
  });

  it("edits an existing role", async () => {
    const { service, repository } = createService([administrator()]);

    await service.saveRole("admin", { ...MEMBER_ROLE, name: "Renamed" });

    expect(repository.saveRole).toHaveBeenCalledOnce();
  });

  it("refuses an edit the actor may not make", async () => {
    const { service, repository } = createService([
      account("member"),
      account("holder"),
    ]);

    const error = await rejection(service.saveRole("member", MANAGER_ROLE));

    expect(errorCode(error)).toBe("forbidden");
    expect(repository.saveRole).not.toHaveBeenCalled();
  });

  it("refuses to create a role without the permission", async () => {
    const { service } = createService([account("member")]);

    const error = await rejection(service.saveRole("member", NEW_ROLE));

    expect(errorCode(error)).toBe("forbidden");
  });

  it("refuses a duplicate role name", async () => {
    const { service } = createService([administrator()]);

    const error = await rejection(
      service.saveRole("admin", { ...NEW_ROLE, name: "member" }),
    );

    expect(errorCode(error)).toBe("invalidInput");
  });

  it.each<[string, Record<string, unknown>]>([
    ["an empty name", { name: " " }],
    ["a negative rank", { rank: -1 }],
    ["a fractional rank", { rank: 1.5 }],
    ["an unknown permission", { permissions: ["nothing"] }],
  ])("rejects %s", async (label, change) => {
    const { service } = createService([administrator()]);

    const input: UserRole = Object.assign({}, NEW_ROLE, change);
    const error = await rejection(service.saveRole("admin", input));

    expect(errorCode(error)).toBe("invalidInput");
  });

  it("deletes an unassigned role", async () => {
    const { service, repository } = createService([administrator()]);

    await service.deleteRole("admin", MANAGER_ROLE.id);

    expect(repository.deleteRole).toHaveBeenCalledWith(MANAGER_ROLE.id);
  });

  it("reports an unknown role", async () => {
    const { service } = createService([administrator()]);

    const error = await rejection(service.deleteRole("admin", "missing"));

    expect(errorCode(error)).toBe("notFound");
  });

  it("refuses a delete the actor may not make", async () => {
    const { service } = createService([account("member")]);

    const error = await rejection(
      service.deleteRole("member", MANAGER_ROLE.id),
    );

    expect(errorCode(error)).toBe("forbidden");
  });

  it("keeps a role that is still assigned", async () => {
    const { service, repository } = createService([
      administrator(),
      account("holder", { role: MANAGER_ROLE }),
    ]);

    const error = await rejection(service.deleteRole("admin", MANAGER_ROLE.id));

    expect(errorCode(error)).toBe("inUse");
    expect(repository.deleteRole).not.toHaveBeenCalled();
  });
});
