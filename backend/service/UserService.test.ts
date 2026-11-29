import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import {
  account,
  administrator,
  MANAGEMENT_ROLE,
} from "./AdministrationTestFixture";
import { UserService } from "./UserService";
import {
  EmailTakenError,
  LastAdministratorError,
  RoleAssignmentDeniedError,
  UserManagementDeniedError,
  UserNotFoundError,
  UsernameTakenError,
} from "@/backend/error/UserErrors";
import { ROLE } from "@/definition/Role";

import type { PasswordHasher } from "@/backend/auth/PasswordHasher";
import type { PermissionService } from "@/backend/auth/PermissionService";
import type {
  NewUser,
  UserRepository,
} from "@/backend/database/repositories/UserRepository";
import type { AdministrationService } from "./AdministrationService";
import type { User } from "@/definition/User";

const ACTOR = { id: "actor", role: ROLE.ADMIN } as unknown as User;
const TARGET = {
  id: "target",
  username: "target",
  role: ROLE.EMPLOYEE,
  isActive: true,
} as unknown as User;
const NEW_USER = {
  id: "n",
  role: ROLE.EMPLOYEE,
  email: null,
} as unknown as NewUser;
const PROFILE = {
  displayName: "New Name",
  username: "new",
  email: "new@example.com",
  role: ROLE.ADMIN,
};

type Spies = Record<string, Mock>;

interface Harness {
  readonly repository: Spies;
  readonly permissions: Spies;
  readonly administration: Spies;
  readonly create: (withAdministration: boolean) => UserService;
}

/** Builds the service over permissive permission and repository doubles. */
function setup(): Harness {
  const repository = {
    findById: vi.fn(),
    findAll: vi.fn(async () => [TARGET]),
    findEmailsByUserIds: vi.fn(
      async () => new Map<string, string | null>([["target", "t@example.com"]]),
    ),
    findCredentialsByUsername: vi.fn(async (): Promise<unknown> => null),
    findByEmail: vi.fn(async (): Promise<unknown> => null),
    countActiveAdministrators: vi.fn(async () => 2),
    updateRole: vi.fn(),
    updateProfile: vi.fn(),
    upsertAvatar: vi.fn(),
    updateAvatarReference: vi.fn(),
    findAvatarByUserId: vi.fn(async () => "avatar"),
    findAvatarDigestByUserId: vi.fn(async () => "digest"),
    findImageAvatarDigestsByUserIds: vi.fn(async () => new Map()),
    updatePasswordHash: vi.fn(),
    insert: vi.fn(),
    setActive: vi.fn(),
    resetPasswordHash: vi.fn(),
  };
  const permissions = {
    hasPermission: vi.fn(() => true),
    canAssignRole: vi.fn(() => true),
    canManageUser: vi.fn(() => true),
  };
  const administration = {
    listUsers: vi.fn(),
    updateOwnDisplayProfile: vi.fn(),
    getContext: vi.fn(),
    setActive: vi.fn(),
    updateProfile: vi.fn(),
    resetPassword: vi.fn(async () => ({ temporaryPassword: "pw" })),
  };
  const create = (withAdministration: boolean): UserService =>
    new UserService(
      repository as unknown as UserRepository,
      permissions as unknown as PermissionService,
      withAdministration
        ? (administration as unknown as AdministrationService)
        : undefined,
    );

  return { repository, permissions, administration, create };
}

describe("UserService without administration", () => {
  it("delegates simple reads to the repository", async () => {
    const { repository, create } = setup();
    repository.findById.mockResolvedValue(TARGET);
    const service = create(false);

    expect(await service.getById("target")).toBe(TARGET);
    expect(await service.findProfileEmail("target")).toBe("t@example.com");
    expect(await service.findProfileEmail("none")).toBeNull();
    expect(await service.getAvatar("target")).toBe("avatar");
    expect(await service.getAvatarDigest("target")).toBe("digest");
    expect(await service.getImageAvatarDigests(["target"])).toEqual(new Map());
    await service.findCredentialsByUsername("target");
    await service.updatePasswordHash("target", "hash");
    expect(repository.updatePasswordHash).toHaveBeenCalledWith(
      "target",
      "hash",
    );
  });

  it("lists users and emails only for actors who may view users", async () => {
    const { permissions, create } = setup();
    const service = create(false);

    expect(await service.findAll(ACTOR)).toEqual([TARGET]);
    expect((await service.findEmailAddresses(ACTOR, ["target"])).size).toBe(1);

    permissions.hasPermission.mockReturnValue(false);
    await expect(service.findAll(ACTOR)).rejects.toBeInstanceOf(
      UserManagementDeniedError,
    );
    await expect(
      service.findEmailAddresses(ACTOR, ["target"]),
    ).rejects.toBeInstanceOf(UserManagementDeniedError);
  });

  it("stores an own avatar and its reference", async () => {
    const { repository, create } = setup();
    const avatar = {
      avatarType: "image",
      avatarImageUrl: "/a.png",
    } as unknown as Parameters<UserService["updateOwnAvatar"]>[1];

    await create(false).updateOwnAvatar("target", avatar);

    expect(repository.upsertAvatar).toHaveBeenCalledWith("target", avatar);
    expect(repository.updateAvatarReference).toHaveBeenCalledWith("target", {
      avatarImageUrl: "/a.png",
      avatarType: "image",
    });
  });
});

describe("UserService user creation without administration", () => {
  it("creates users after checking rights, role and email", async () => {
    const { repository, permissions, create } = setup();
    const service = create(false);
    const newUser = { ...NEW_USER, email: "n@example.com" };

    await service.createUser(ACTOR, newUser);
    await service.createUser(ACTOR, { ...newUser, email: null });
    expect(repository.insert).toHaveBeenCalledTimes(2);

    repository.findByEmail.mockResolvedValueOnce({ id: "x" });
    await expect(service.createUser(ACTOR, newUser)).rejects.toBeInstanceOf(
      EmailTakenError,
    );

    permissions.canAssignRole.mockReturnValue(false);
    await expect(service.createUser(ACTOR, newUser)).rejects.toBeInstanceOf(
      RoleAssignmentDeniedError,
    );

    permissions.hasPermission.mockReturnValue(false);
    await expect(service.createUser(ACTOR, newUser)).rejects.toBeInstanceOf(
      UserManagementDeniedError,
    );
  });

  it("creates an account with a temporary password", async () => {
    const { repository, create } = setup();
    const hasher = {
      hash: async (v: string) => `h:${v}`,
    } as unknown as PasswordHasher;

    const result = await create(false).createWithTemporaryPassword(
      ACTOR,
      NEW_USER,
      hasher,
    );

    expect(repository.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        mustChangePassword: true,
        passwordHash: `h:${result.temporaryPassword}`,
      }),
    );
  });

  it("resets a password after loading the target", async () => {
    const { repository, create } = setup();
    repository.findById.mockResolvedValue(TARGET);
    const hasher = {
      hash: async (v: string) => `h:${v}`,
    } as unknown as PasswordHasher;

    const { temporaryPassword } = await create(false).resetPassword(
      ACTOR,
      "target",
      hasher,
    );

    expect(repository.resetPasswordHash).toHaveBeenCalledWith(
      "target",
      `h:${temporaryPassword}`,
    );
  });
});

describe("UserService changes without administration", () => {
  it("requires a manageable target", async () => {
    const { repository, permissions, create } = setup();
    const service = create(false);

    permissions.hasPermission.mockReturnValue(false);
    await expect(
      service.setActive(ACTOR, "target", true),
    ).rejects.toBeInstanceOf(UserManagementDeniedError);

    permissions.hasPermission.mockReturnValue(true);
    repository.findById.mockResolvedValue(null);
    await expect(
      service.setActive(ACTOR, "target", true),
    ).rejects.toBeInstanceOf(UserNotFoundError);

    repository.findById.mockResolvedValue(TARGET);
    permissions.canManageUser.mockReturnValue(false);
    await expect(
      service.setActive(ACTOR, "target", true),
    ).rejects.toBeInstanceOf(UserManagementDeniedError);
  });

  it("protects the last active administrator when deactivating", async () => {
    const { repository, create } = setup();
    const service = create(false);
    repository.findById.mockResolvedValue({ ...TARGET, role: ROLE.ADMIN });

    repository.countActiveAdministrators.mockResolvedValueOnce(1);
    await expect(
      service.setActive(ACTOR, "target", false),
    ).rejects.toBeInstanceOf(LastAdministratorError);

    await service.setActive(ACTOR, "target", false);
    await service.setActive(ACTOR, "target", true);
    repository.findById.mockResolvedValue(TARGET);
    await service.setActive(ACTOR, "target", false);
    expect(repository.setActive).toHaveBeenCalledTimes(3);
  });

  it("updates a user and rejects an email of someone else", async () => {
    const { repository, create } = setup();
    const service = create(false);
    repository.findById.mockResolvedValue(TARGET);
    const profile = { displayName: "N", username: "n", email: "n@example.com" };

    await service.updateUser(ACTOR, "target", { ...profile, email: null });
    repository.findByEmail.mockResolvedValueOnce({ id: "target" });
    await service.updateUser(ACTOR, "target", profile);
    repository.findByEmail.mockResolvedValueOnce({ id: "other" });
    await expect(
      service.updateUser(ACTOR, "target", profile),
    ).rejects.toBeInstanceOf(EmailTakenError);
    await service.updateUser(ACTOR, "target", profile);

    expect(repository.updateProfile).toHaveBeenCalledTimes(3);
  });

  it("changes roles with the rank and last administrator checks", async () => {
    const { repository, permissions, create } = setup();
    const service = create(false);
    repository.findById.mockResolvedValue({ ...TARGET, role: ROLE.ADMIN });

    await service.setRole(ACTOR, "target", ROLE.ADMIN);
    repository.countActiveAdministrators.mockResolvedValueOnce(1);
    await expect(
      service.setRole(ACTOR, "target", ROLE.MANAGER),
    ).rejects.toBeInstanceOf(LastAdministratorError);
    await service.setRole(ACTOR, "target", ROLE.MANAGER);

    repository.findById.mockResolvedValue({
      ...TARGET,
      role: ROLE.ADMIN,
      isActive: false,
    });
    await service.setRole(ACTOR, "target", ROLE.MANAGER);
    repository.findById.mockResolvedValue(TARGET);
    await service.setRole(ACTOR, "target", ROLE.MANAGER);
    expect(repository.updateRole).toHaveBeenCalledTimes(4);

    permissions.canAssignRole.mockReturnValue(false);
    await expect(
      service.setRole(ACTOR, "target", ROLE.ADMIN),
    ).rejects.toBeInstanceOf(RoleAssignmentDeniedError);
  });
});

describe("UserService.updateOwnProfile without administration", () => {
  const STORED = {
    ...TARGET,
    id: "actor",
    username: "new",
    role: ROLE.ADMIN,
  } as unknown as User;

  it("is reserved for administrators of an existing account", async () => {
    const { repository, create } = setup();
    const service = create(false);

    await expect(
      service.updateOwnProfile({ ...ACTOR, role: ROLE.MANAGER }, PROFILE),
    ).rejects.toBeInstanceOf(UserManagementDeniedError);

    repository.findById.mockResolvedValue(null);
    await expect(
      service.updateOwnProfile(ACTOR, PROFILE),
    ).rejects.toBeInstanceOf(UserNotFoundError);
  });

  it("checks username and email ownership", async () => {
    const { repository, create } = setup();
    const service = create(false);
    repository.findById.mockResolvedValue({ ...STORED, username: "old" });

    repository.findCredentialsByUsername.mockResolvedValueOnce({
      user: { id: "other" },
    });
    await expect(
      service.updateOwnProfile(ACTOR, PROFILE),
    ).rejects.toBeInstanceOf(UsernameTakenError);

    repository.findCredentialsByUsername.mockResolvedValueOnce({
      user: { id: "actor" },
    });
    await service.updateOwnProfile(ACTOR, PROFILE);

    repository.findByEmail.mockResolvedValueOnce({ id: "other" });
    await expect(
      service.updateOwnProfile(ACTOR, PROFILE),
    ).rejects.toBeInstanceOf(EmailTakenError);

    repository.findByEmail.mockResolvedValueOnce({ id: "actor" });
    await service.updateOwnProfile(ACTOR, PROFILE);
    await service.updateOwnProfile(ACTOR, { ...PROFILE, email: null });
    expect(repository.updateProfile).toHaveBeenCalledTimes(3);
  });

  it("guards role changes", async () => {
    const { repository, permissions, create } = setup();
    const service = create(false);
    const demotion = { ...PROFILE, role: ROLE.MANAGER };
    repository.findById.mockResolvedValue(STORED);

    permissions.canAssignRole.mockReturnValueOnce(false);
    await expect(
      service.updateOwnProfile(ACTOR, demotion),
    ).rejects.toBeInstanceOf(RoleAssignmentDeniedError);

    repository.countActiveAdministrators.mockResolvedValueOnce(1);
    await expect(
      service.updateOwnProfile(ACTOR, demotion),
    ).rejects.toBeInstanceOf(LastAdministratorError);

    await service.updateOwnProfile(ACTOR, demotion);
    repository.findById.mockResolvedValue({ ...STORED, isActive: false });
    await service.updateOwnProfile(ACTOR, demotion);
    repository.findById.mockResolvedValue({ ...STORED, role: ROLE.EMPLOYEE });
    await service.updateOwnProfile(ACTOR, demotion);
    expect(repository.updateRole).toHaveBeenCalledTimes(3);
  });
});

describe("UserService with administration", () => {
  it("maps the visible users and emails", async () => {
    const { administration, create } = setup();
    administration.listUsers.mockResolvedValue([
      { id: "a", username: "a", displayName: "A", email: "a@example.com" },
      { id: "b", username: "b", displayName: "B", email: null },
    ]);
    const service = create(true);

    const users = await service.findAll(ACTOR);
    const emails = await service.findEmailAddresses(ACTOR, ["a"]);

    expect(users.map((user) => user.id)).toEqual(["a", "b"]);
    expect([...emails]).toEqual([["a", "a@example.com"]]);
  });

  it("delegates changes to the administration", async () => {
    const { administration, create } = setup();
    const service = create(true);
    const hasher = {} as unknown as PasswordHasher;

    await service.updateOwnProfile(ACTOR, PROFILE);
    await service.setActive(ACTOR, "target", true);
    await service.updateUser(ACTOR, "target", {
      displayName: "N",
      username: "n",
      email: null,
    });
    const reset = await service.resetPassword(ACTOR, "target", hasher);

    expect(administration.updateOwnDisplayProfile).toHaveBeenCalled();
    expect(administration.setActive).toHaveBeenCalledWith(
      "actor",
      "target",
      true,
    );
    expect(administration.updateProfile).toHaveBeenCalledWith(
      "actor",
      "target",
      expect.objectContaining({ firstName: "N", lastName: "" }),
    );
    expect(reset.temporaryPassword).toBe("pw");
  });

  it("refuses fixed-role creation and role assignment", async () => {
    const service = setup().create(true);

    await expect(service.createUser(ACTOR, NEW_USER)).rejects.toBeInstanceOf(
      UserManagementDeniedError,
    );
    await expect(
      service.setRole(ACTOR, "target", ROLE.ADMIN),
    ).rejects.toBeInstanceOf(RoleAssignmentDeniedError);
  });

  it("keeps the management role from setting its own password hash", async () => {
    const { repository, administration, create } = setup();
    const service = create(true);

    administration.getContext.mockResolvedValue(
      account("boss", { role: MANAGEMENT_ROLE }),
    );
    await expect(
      service.updatePasswordHash("boss", "hash"),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    administration.getContext.mockResolvedValue(
      administrator("boss", { role: MANAGEMENT_ROLE }),
    );
    await service.updatePasswordHash("boss", "hash");
    administration.getContext.mockResolvedValue(account("plain"));
    await service.updatePasswordHash("plain", "hash");
    expect(repository.updatePasswordHash).toHaveBeenCalledTimes(2);
  });
});
