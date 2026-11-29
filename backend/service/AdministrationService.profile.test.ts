import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  account,
  administrator,
  errorCode,
  errorReason,
  fixture,
  MANAGEMENT_ROLE,
  PROFILE,
  rejection,
} from "./AdministrationTestFixture";
import type {
  AccountCreateInput,
  AccountProfileInput,
} from "@/definition/Authorization";
import type { AdministrationService } from "./AdministrationService";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
}));

vi.mock("./UserCreationService", () => ({
  UserCreationService: class {
    public create = mocks.create;
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("createUser", () => {
  const input: AccountCreateInput = {
    ...PROFILE,
    roleId: null,
    isAdmin: false,
    departments: [],
  };

  it("delegates a valid invitation to the creation service", async () => {
    const { service } = fixture([administrator()]);
    mocks.create.mockResolvedValue({ temporaryPassword: "secret" });

    const result = await service.createUser("admin", input);

    expect(result).toEqual({ temporaryPassword: "secret" });
    expect(mocks.create).toHaveBeenCalledWith("admin", input, undefined);
  });

  it("accepts a missing last name only with an invitation delivery", async () => {
    const { service } = fixture([administrator()]);
    mocks.create.mockResolvedValue({ temporaryPassword: "secret" });
    const nameless = { ...input, lastName: "" };
    const delivery = { kind: "email" } as unknown as Parameters<
      AdministrationService["createUser"]
    >[2];

    await service.createUser("admin", nameless, delivery);

    expect(mocks.create).toHaveBeenCalledWith("admin", nameless, delivery);
    expect(
      errorCode(await rejection(service.createUser("admin", nameless))),
    ).toBe("invalidInput");
  });

  it("rejects a blank first name", async () => {
    const { service } = fixture([administrator()]);

    expect(
      errorCode(
        await rejection(
          service.createUser("admin", { ...input, firstName: " " }),
        ),
      ),
    ).toBe("invalidInput");
  });
});

describe("profile validation", () => {
  const invalid: readonly [string, AccountProfileInput][] = [
    ["blank username", { ...PROFILE, username: " " }],
    ["NUL username", { ...PROFILE, username: "a\u0000b" }],
    ["NUL email", { ...PROFILE, email: "a\u0000@example.com" }],
    ["blank names", { ...PROFILE, firstName: " ", lastName: "" }],
    ["long first name", { ...PROFILE, firstName: "x".repeat(201) }],
    ["long last name", { ...PROFILE, lastName: "x".repeat(201) }],
    ["long email", { ...PROFILE, email: `${"x".repeat(320)}@example.com` }],
    ["malformed email", { ...PROFILE, email: "nope" }],
  ];

  it.each(invalid)("rejects %s", async (caseName, input) => {
    const { service, repository } = fixture([administrator(), account("t")]);

    expect(
      errorCode(await rejection(service.updateProfile("admin", "t", input))),
    ).toBe("invalidInput");
    expect(repository.users.updateProfile).not.toHaveBeenCalled();
  });

  it("accepts a profile without an email", async () => {
    const { service, repository } = fixture([administrator(), account("t")]);

    await service.updateProfile("admin", "t", { ...PROFILE, email: null });

    expect(repository.users.updateProfile).toHaveBeenCalled();
  });
});

describe("updateProfile", () => {
  it("stores trimmed names and invalidates the user cache", async () => {
    const { service, repository, cache } = fixture([
      administrator(),
      account("t"),
    ]);

    await service.updateProfile("admin", "t", {
      ...PROFILE,
      username: " jane ",
      firstName: " Jane ",
      lastName: " Doe ",
    });

    expect(repository.users.updateProfile).toHaveBeenCalledWith("t", {
      username: "jane",
      email: "jane@example.com",
      displayName: "Jane Doe",
    });
    expect(repository.saveAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "t",
        firstName: "Jane",
        lastName: "Doe",
      }),
    );
    expect(cache["invalidateUsers"]).toHaveBeenCalled();
  });

  it("refuses an actor without the right", async () => {
    const { service } = fixture([account("plain"), account("t")]);

    expect(
      errorCode(await rejection(service.updateProfile("plain", "t", PROFILE))),
    ).toBe("forbidden");
  });

  it("applies the MCP interpretation of an administrator", async () => {
    const { service, repository } = fixture(
      [administrator("admin", { mode: "role" }), account("t")],
      "mcp",
    );

    await service.updateProfile("admin", "t", PROFILE);

    expect(repository.users.updateProfile).toHaveBeenCalled();
  });
});

describe("updateOwnDisplayProfile", () => {
  const profile = {
    displayName: " Admin ",
    username: "admin",
    email: null,
  };

  it("lets an administrator change their own display profile", async () => {
    const { service, repository, cache } = fixture([administrator()]);

    await service.updateOwnDisplayProfile("admin", profile);

    expect(repository.users.updateProfile).toHaveBeenCalledWith(
      "admin",
      profile,
    );
    expect(repository.saveAccount).toHaveBeenCalledWith(
      expect.objectContaining({ firstName: "Admin", lastName: "" }),
    );
    expect(cache["invalidateUsers"]).toHaveBeenCalled();
  });

  it("refuses everyone else", async () => {
    const { service } = fixture([account("plain")]);

    expect(
      errorCode(
        await rejection(service.updateOwnDisplayProfile("plain", profile)),
      ),
    ).toBe("forbidden");
  });
});

describe("resetPassword", () => {
  it("stores the hash of a new temporary password", async () => {
    const { service, repository, hash } = fixture([
      administrator(),
      account("t"),
    ]);

    const result = await service.resetPassword("admin", "t");

    expect(hash).toHaveBeenCalledWith(result.temporaryPassword);
    expect(repository.users.resetPasswordHash).toHaveBeenCalledWith(
      "t",
      `hash:${result.temporaryPassword}`,
    );
  });

  it("refuses a user without the right", async () => {
    const { service } = fixture([account("plain"), account("t")]);

    expect(
      errorCode(await rejection(service.resetPassword("plain", "t"))),
    ).toBe("forbidden");
  });

  it("refuses management that is not an administrator", async () => {
    const { service } = fixture([
      account("boss", { role: MANAGEMENT_ROLE }),
      account("t"),
    ]);

    const error = await rejection(service.resetPassword("boss", "t"));

    expect(errorCode(error)).toBe("FORBIDDEN");
    expect(errorReason(error)).toBe("core_system");
  });

  it("refuses an agent target", async () => {
    const { service } = fixture([
      administrator(),
      account("bot", { isAgent: true }),
    ]);

    expect(
      errorCode(await rejection(service.resetPassword("admin", "bot"))),
    ).toBe("invalidInput");
  });
});

describe("setScope", () => {
  const scope = {
    managedDepartments: ["d1"],
    allDepartments: false,
    allProjects: true,
  };

  it("lets an administrator set a known scope", async () => {
    const { service, repository, cache } = fixture([
      administrator(),
      account("t"),
    ]);

    await service.setScope("admin", "t", scope);

    expect(repository.saveAccount).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "t", ...scope }),
    );
    expect(cache["invalidateProjectMembership"]).toHaveBeenCalled();
  });

  it("rejects an unknown department", async () => {
    const { service } = fixture([administrator(), account("t")]);

    expect(
      errorCode(
        await rejection(
          service.setScope("admin", "t", {
            ...scope,
            managedDepartments: ["x"],
          }),
        ),
      ),
    ).toBe("invalidInput");
  });

  it("refuses management and ordinary users", async () => {
    const { service } = fixture([
      account("boss", { role: MANAGEMENT_ROLE }),
      account("plain"),
      account("t"),
    ]);

    expect(
      errorReason(await rejection(service.setScope("boss", "t", scope))),
    ).toBe("role_grant");
    expect(
      errorCode(await rejection(service.setScope("plain", "t", scope))),
    ).toBe("forbidden");
  });
});
