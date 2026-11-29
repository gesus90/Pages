import { describe, expect, it, vi } from "vitest";

import {
  projectProjection,
  updateProjectProjection,
} from "./LegacyProjectAuthorization";
import {
  account,
  administrator,
  MANAGER_ROLE,
  MEMBER_ROLE,
} from "./AdministrationTestFixture";
import { CAPABILITY } from "@/definition/Authorization";

import type { AuthorizationRepository } from "@/backend/database/repositories/AuthorizationRepository";

describe("projectProjection", () => {
  it("maps administrators, project managers and everyone else", () => {
    const projectManager = account("m", {
      role: { ...MANAGER_ROLE, permissions: [CAPABILITY.MANAGE_PROJECTS] },
    });

    expect(projectProjection(administrator())).toBe("admin");
    expect(projectProjection(projectManager)).toBe("manager");
    expect(projectProjection(account("e", { role: MEMBER_ROLE }))).toBe(
      "employee",
    );
    expect(projectProjection(account("n", { role: null }))).toBe("employee");
  });
});

describe("updateProjectProjection", () => {
  it("writes the projection of every account", async () => {
    const updateRole = vi.fn();
    const repository = {
      snapshot: vi.fn(async () => ({
        accounts: [administrator("a"), account("b")],
        roles: [],
        departments: [],
      })),
      users: () => ({ updateRole }),
    } as unknown as AuthorizationRepository;

    await updateProjectProjection(repository);

    expect(updateRole).toHaveBeenCalledWith("a", "admin");
    expect(updateRole).toHaveBeenCalledWith("b", "employee");
  });
});
