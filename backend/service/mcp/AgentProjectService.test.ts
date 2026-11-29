import { describe, expect, it } from "vitest";

import { AgentProjectService } from "./AgentProjectService";

import type { ProjectRepository } from "@/backend/database/repositories/ProjectRepository";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function repository(accounts: readonly object[]): ProjectRepository {
  const inner = {
    authorization: () => ({ snapshot: async () => ({ accounts }) }),
    findActiveIds: async () => ["p1", "p2"],
    findDepartmentsByProjects: async () => new Map([["p2", [{ id: "d1" }]]]),
    findAll: async () => [
      { id: "p0", name: "Archived" },
      { id: "p1", name: "Open" },
      { id: "p2", name: "Departmental" },
    ],
  };
  return stub({
    readTransaction: async (work: (value: unknown) => Promise<unknown>) =>
      work(inner),
  });
}

function account(userId: string, isAdmin: boolean, isActive = true): object {
  return {
    userId,
    isActive,
    isAdmin,
    mode: "user",
    role: null,
    departments: [],
    managedDepartments: [],
    allDepartments: false,
    allProjects: false,
    hasHadDepartment: false,
    firstName: "",
    lastName: "",
  };
}

describe("AgentProjectService", () => {
  it("rejects a missing or inactive account", async () => {
    const service = new AgentProjectService(
      repository([account("off", false, false)]),
    );
    await expect(service.listNames("off")).rejects.toMatchObject({
      status: 401,
    });
    await expect(service.listNames("none")).rejects.toMatchObject({
      status: 401,
    });
  });

  it("lists every active project for an administrator", async () => {
    const service = new AgentProjectService(
      repository([account("admin", true)]),
    );
    await expect(service.listNames("admin")).resolves.toEqual([
      "Open",
      "Departmental",
    ]);
  });

  it("applies the project read rules to other accounts", async () => {
    const service = new AgentProjectService(
      repository([account("user", false)]),
    );
    const names = await service.listNames("user");
    expect(names).not.toContain("Archived");
    expect(names).not.toContain("Departmental");
  });
});
