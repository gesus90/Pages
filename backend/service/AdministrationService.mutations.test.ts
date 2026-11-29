import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  account,
  administrator,
  DEPARTMENTS,
  errorCode,
  errorReason,
  fixture,
  MANAGEMENT_ROLE,
  MANAGER_ROLE,
  MEMBER_ROLE,
  rejection,
} from "./AdministrationTestFixture";
import { ADMINISTRATION_ROLE_ID } from "@/definition/Authorization";

const mocks = vi.hoisted(() => ({
  saveRole: vi.fn(),
  deleteRole: vi.fn(),
  saveDepartment: vi.fn(),
  deleteDepartment: vi.fn(),
}));

vi.mock("./RoleAdministrationService", () => ({
  RoleAdministrationService: class {
    public saveRole = mocks.saveRole;
    public deleteRole = mocks.deleteRole;
  },
}));
vi.mock("./DepartmentAdministrationService", () => ({
  DepartmentAdministrationService: class {
    public saveDepartment = mocks.saveDepartment;
    public deleteDepartment = mocks.deleteDepartment;
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("delegation", () => {
  it("delegates role changes", async () => {
    const { service } = fixture([administrator()]);

    await service.saveRole("admin", MEMBER_ROLE);
    await service.deleteRole("admin", "role-member");

    expect(mocks.saveRole).toHaveBeenCalledWith("admin", MEMBER_ROLE);
    expect(mocks.deleteRole).toHaveBeenCalledWith("admin", "role-member");
  });

  it("delegates department changes and invalidates the caches", async () => {
    const { service, cache } = fixture([administrator()]);

    await service.saveDepartment("admin", DEPARTMENTS[0]);
    expect(mocks.saveDepartment).toHaveBeenCalledWith("admin", DEPARTMENTS[0]);
    expect(cache["invalidateProjectsList"]).toHaveBeenCalled();

    await service.deleteDepartment("admin", "d1");
    expect(mocks.deleteDepartment).toHaveBeenCalledWith("admin", "d1");
    expect(cache["invalidateGitHub"]).toHaveBeenCalled();
    expect(cache["invalidateLabels"]).toHaveBeenCalled();
    expect(cache["invalidateWorkItems"]).toHaveBeenCalled();
    expect(cache["invalidatePrefix"]).toHaveBeenCalledWith("project:");
  });
});

describe("setMemberships", () => {
  it("lets an administrator change memberships", async () => {
    const { service, repository, cache } = fixture([
      administrator(),
      account("t"),
    ]);

    await service.setMemberships("admin", "t", ["d1"]);

    expect(repository.saveAccount).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "t", departments: ["d1"] }),
    );
    expect(cache["invalidateProjectMembership"]).toHaveBeenCalled();
  });

  it("rejects an unknown department and refuses ordinary users", async () => {
    const { service } = fixture([
      administrator(),
      account("plain"),
      account("t"),
    ]);

    expect(
      errorCode(await rejection(service.setMemberships("admin", "t", ["x"]))),
    ).toBe("invalidInput");
    expect(
      errorCode(await rejection(service.setMemberships("plain", "t", ["d1"]))),
    ).toBe("forbidden");
  });
});

describe("setMode", () => {
  it("switches an administrator with a role to role mode and projects roles", async () => {
    const { service, repository, cache } = fixture([
      administrator("admin", { role: MEMBER_ROLE }),
    ]);

    await service.setMode("admin", "role");

    expect(repository.saveAccount).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "role" }),
    );
    expect(repository.users.updateRole).toHaveBeenCalledWith("admin", "admin");
    expect(cache["invalidateProjectMembership"]).toHaveBeenCalled();
  });

  it("switches to admin mode without a role", async () => {
    const { service, repository } = fixture([
      administrator("admin", { mode: "role" }),
    ]);

    await service.setMode("admin", "admin");

    expect(repository.saveAccount).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "admin" }),
    );
  });

  it("refuses role mode without a role, non administrators and management", async () => {
    const { service } = fixture([
      administrator(),
      account("plain"),
      account("boss", { role: MANAGEMENT_ROLE }),
    ]);

    expect(errorCode(await rejection(service.setMode("admin", "role")))).toBe(
      "forbidden",
    );
    expect(errorCode(await rejection(service.setMode("plain", "admin")))).toBe(
      "forbidden",
    );
    expect(errorReason(await rejection(service.setMode("boss", "admin")))).toBe(
      "self_escalation",
    );
  });
});

describe("setAdministrator", () => {
  it("grants administrator eligibility and keeps the mode", async () => {
    const { service, repository, cache } = fixture([
      administrator(),
      account("t"),
    ]);

    await service.setAdministrator("admin", "t", true);

    expect(repository.saveAccount).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "t", isAdmin: true, mode: "role" }),
    );
    expect(cache["invalidateProjectMembership"]).toHaveBeenCalled();
  });

  it("revokes eligibility when another administrator remains", async () => {
    const { service, repository } = fixture([
      administrator(),
      account("t", { isAdmin: true, mode: "admin" }),
    ]);

    await service.setAdministrator("admin", "t", false);

    expect(repository.saveAccount).not.toHaveBeenCalledWith(
      expect.objectContaining({ userId: "t", isAdmin: true }),
    );
  });

  it("refuses revoking the last administrator", async () => {
    const { service } = fixture([administrator()]);

    expect(
      errorCode(
        await rejection(service.setAdministrator("admin", "admin", false)),
      ),
    ).toBe("lastAdministrator");
  });

  it("refuses revoking eligibility from an inactive or roleless account", async () => {
    const { service } = fixture([
      administrator(),
      administrator("other", { isActive: false }),
      administrator("second"),
    ]);

    expect(
      errorCode(
        await rejection(service.setAdministrator("admin", "second", false)),
      ),
    ).toBe("invalidInput");
    expect(
      errorCode(
        await rejection(service.setAdministrator("admin", "other", false)),
      ),
    ).toBe("invalidInput");
  });

  it("refuses agents, ordinary users and management", async () => {
    const { service } = fixture([
      administrator(),
      administrator("bot", {
        isAgent: true,
        hasAgentAdministratorRights: true,
      }),
      account("plain"),
      account("boss", { role: MANAGEMENT_ROLE }),
    ]);

    expect(
      errorCode(
        await rejection(service.setAdministrator("admin", "bot", true)),
      ),
    ).toBe("invalidInput");
    expect(
      errorCode(
        await rejection(service.setAdministrator("bot", "plain", true)),
      ),
    ).toBe("forbidden");
    expect(
      errorCode(
        await rejection(service.setAdministrator("plain", "plain", true)),
      ),
    ).toBe("forbidden");
    expect(
      errorReason(
        await rejection(service.setAdministrator("boss", "plain", true)),
      ),
    ).toBe("role_grant");
  });
});

describe("assignRole", () => {
  it("assigns a role and projects the legacy role", async () => {
    const { service, repository, cache } = fixture([
      administrator(),
      account("t"),
    ]);

    await service.assignRole("admin", "t", "role-manager");

    expect(repository.saveAccount).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "t", role: MANAGER_ROLE }),
    );
    expect(repository.users.updateRole).toHaveBeenCalled();
    expect(cache["invalidateProjectMembership"]).toHaveBeenCalled();
  });

  it("rejects an unknown role", async () => {
    const { service } = fixture([administrator(), account("t")]);

    expect(
      errorCode(await rejection(service.assignRole("admin", "t", "role-x"))),
    ).toBe("notFound");
  });

  it("refuses an actor without the right", async () => {
    const { service } = fixture([account("plain"), account("t")]);

    expect(
      errorCode(
        await rejection(service.assignRole("plain", "t", "role-member")),
      ),
    ).toBe("forbidden");
  });

  it("refuses management granting the administration role", async () => {
    const { service } = fixture([
      account("boss", { role: MANAGEMENT_ROLE }),
      account("t"),
    ]);

    expect(
      errorReason(
        await rejection(
          service.assignRole("boss", "t", ADMINISTRATION_ROLE_ID),
        ),
      ),
    ).toBe("role_grant");
  });

  it("refuses a role above the actor's rank", async () => {
    const { service } = fixture([
      account("actor", { role: { ...MANAGER_ROLE, rank: 2 } }),
      account("t"),
    ]);

    expect(
      errorCode(
        await rejection(service.assignRole("actor", "t", "role-manager")),
      ),
    ).toBe("forbidden");
  });

  it("refuses changing a holder of the administration role", async () => {
    const { service } = fixture([
      account("actor", { role: { ...MANAGER_ROLE, rank: 20 } }),
      account("boss", { role: MANAGEMENT_ROLE }),
    ]);

    expect(
      errorCode(
        await rejection(service.assignRole("actor", "boss", "role-member")),
      ),
    ).toBe("FORBIDDEN");
  });

  it("lets an administrator change a holder of the administration role", async () => {
    const { service, repository } = fixture([
      administrator(),
      account("boss", { role: MANAGEMENT_ROLE }),
    ]);

    await service.assignRole("admin", "boss", "role-member");

    expect(repository.saveAccount).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "boss", role: MEMBER_ROLE }),
    );
  });
});

describe("setActive", () => {
  it("deactivates a user while another administrator remains", async () => {
    const { service, repository, cache } = fixture([
      administrator(),
      administrator("t"),
    ]);

    await service.setActive("admin", "t", false);

    expect(repository.users.setActive).toHaveBeenCalledWith("t", false);
    expect(cache["invalidateUsers"]).toHaveBeenCalled();
    expect(cache["invalidateWorkItems"]).toHaveBeenCalled();
  });

  it("deactivates an ordinary user and reactivates without the last-administrator check", async () => {
    const { service, repository } = fixture([
      administrator(),
      account("t"),
      administrator("off", { isActive: false }),
    ]);

    await service.setActive("admin", "t", false);
    await service.setActive("admin", "off", true);

    expect(repository.users.setActive).toHaveBeenCalledWith("off", true);
  });

  it("refuses deactivating the last administrator and unauthorised actors", async () => {
    const { service } = fixture([
      administrator(),
      account("plain"),
      account("t"),
    ]);

    expect(
      errorCode(await rejection(service.setActive("admin", "admin", false))),
    ).toBe("lastAdministrator");
    expect(
      errorCode(await rejection(service.setActive("plain", "t", false))),
    ).toBe("forbidden");
  });
});
