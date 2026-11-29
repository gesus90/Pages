import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { DepartmentAdministrationService } from "./DepartmentAdministrationService";
import {
  account,
  administrator,
  DEPARTMENTS,
  errorCode,
  MANAGER_ROLE,
  rejection,
} from "./AdministrationTestFixture";

import type {
  AuthorizationRepository,
  AuthorizationSnapshot,
} from "@/backend/database/repositories/AuthorizationRepository";
import type { AccountAccess } from "@/definition/Authorization";

interface Setup {
  readonly service: DepartmentAdministrationService;
  readonly repository: Record<
    "saveDepartment" | "saveAccount" | "deleteDepartment",
    Mock
  >;
}

function setup(
  accounts: readonly AccountAccess[],
  references: string[] = [],
): Setup {
  const snapshot: AuthorizationSnapshot = {
    accounts,
    roles: [],
    departments: DEPARTMENTS,
  };
  const repository = {
    snapshot: vi.fn(async () => snapshot),
    transaction: vi.fn(
      async (work: (scope: unknown) => Promise<unknown>): Promise<unknown> =>
        work(repository),
    ),
    saveDepartment: vi.fn(),
    saveAccount: vi.fn(),
    deleteDepartment: vi.fn(),
    agentProfiles: () => ({
      references: vi.fn(async () => references.map((name) => ({ name }))),
    }),
    agentConnectionScopes: () => ({ references: vi.fn(async () => []) }),
  };
  const service = new DepartmentAdministrationService(
    repository as unknown as AuthorizationRepository,
  );
  return { service, repository };
}

const manager = account("mgr", {
  role: MANAGER_ROLE,
  managedDepartments: ["d1"],
});

describe("saveDepartment", () => {
  it("creates a department and adds it to the creator's scope", async () => {
    const { service, repository } = setup([manager]);

    await service.saveDepartment("mgr", { id: "new", name: "  New " });

    expect(repository.saveDepartment).toHaveBeenCalledWith({
      id: "new",
      name: "New",
    });
    expect(repository.saveAccount).toHaveBeenCalledWith({
      ...manager,
      managedDepartments: ["d1", "new"],
    });
  });

  it("renames a managed department without changing the scope", async () => {
    const { service, repository } = setup([manager]);

    await service.saveDepartment("mgr", { id: "d1", name: "Renamed" });

    expect(repository.saveDepartment).toHaveBeenCalledWith({
      id: "d1",
      name: "Renamed",
    });
    expect(repository.saveAccount).not.toHaveBeenCalled();
  });

  it("rejects invalid names, missing scope and duplicate names", async () => {
    const { service } = setup([manager, account("plain")]);

    expect(
      errorCode(
        await rejection(service.saveDepartment("mgr", { id: "x", name: " " })),
      ),
    ).toBe("invalidInput");
    expect(
      errorCode(
        await rejection(
          service.saveDepartment("plain", { id: "x", name: "X" }),
        ),
      ),
    ).toBe("forbidden");
    expect(
      errorCode(
        await rejection(service.saveDepartment("mgr", { id: "d2", name: "Y" })),
      ),
    ).toBe("forbidden");
    expect(
      errorCode(
        await rejection(
          service.saveDepartment("mgr", { id: "x", name: "two" }),
        ),
      ),
    ).toBe("invalidInput");
  });
});

describe("deleteDepartment", () => {
  it("deletes an unused department in scope", async () => {
    const { service, repository } = setup([manager]);

    await service.deleteDepartment("mgr", "d1");

    expect(repository.deleteDepartment).toHaveBeenCalledWith("d1");
  });

  it("rejects out-of-scope and in-use departments", async () => {
    const outOfScope = setup([manager]);
    const inUse = setup([administrator()], ["agent"]);

    expect(
      errorCode(
        await rejection(outOfScope.service.deleteDepartment("mgr", "d2")),
      ),
    ).toBe("forbidden");
    expect(
      errorCode(await rejection(inUse.service.deleteDepartment("admin", "d1"))),
    ).toBe("agentInUse");
    expect(inUse.repository.deleteDepartment).not.toHaveBeenCalled();
  });
});
