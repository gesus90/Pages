import { expect, it, vi } from "vitest";

import { PicaIdentityService } from "./PicaIdentityService";

import { CAPABILITY } from "@/definition/Authorization";

import type { AdministrationService } from "@/backend/service/AdministrationService";

type Context = Awaited<ReturnType<AdministrationService["getContext"]>>;

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function serviceOf(user: unknown, account: unknown): PicaIdentityService {
  return new PicaIdentityService(
    { getById: vi.fn(async () => doubleOf<never>(user)) },
    { getContext: vi.fn(async () => doubleOf<Context>(account)) },
  );
}

const activeUser = { isActive: true, mustChangePassword: false };

it("refuses a missing, inactive or password-bound user", async () => {
  await expect(serviceOf(null, {}).verify("u")).rejects.toThrow(
    "not authorized",
  );
  await expect(
    serviceOf({ ...activeUser, isActive: false }, {}).verify("u"),
  ).rejects.toThrow("not authorized");
  await expect(
    serviceOf({ ...activeUser, mustChangePassword: true }, {}).verify("u"),
  ).rejects.toThrow("not authorized");
});

it("refuses an inactive account", async () => {
  await expect(
    serviceOf(activeUser, { isActive: false }).verify("u"),
  ).rejects.toThrow("not authorized");
});

it("gives an administrator every capability", async () => {
  const identity = await serviceOf(activeUser, {
    isActive: true,
    isAdmin: true,
  }).verify("u");

  expect(identity).toEqual({
    userId: "u",
    isAdmin: true,
    permissions: Object.values(CAPABILITY),
  });
});

it("gives a member the permissions of the role, or none", async () => {
  const withRole = await serviceOf(activeUser, {
    isActive: true,
    isAdmin: false,
    role: { permissions: [CAPABILITY.MANAGE_ROLES] },
  }).verify("u");
  const withoutRole = await serviceOf(activeUser, {
    isActive: true,
    isAdmin: false,
    role: null,
  }).verify("u");

  expect(withRole.permissions).toEqual([CAPABILITY.MANAGE_ROLES]);
  expect(withoutRole).toMatchObject({ isAdmin: false, permissions: [] });
});

it("derives the rights of an agent account from its policy", async () => {
  const admin = await serviceOf(activeUser, {
    isActive: true,
    isAgent: true,
    hasAgentAdministratorRights: true,
    isAdmin: false,
  }).verify("u");
  const plain = await serviceOf(activeUser, {
    isActive: true,
    isAgent: true,
    isAdmin: true,
  }).verify("u");

  expect(admin.isAdmin).toBe(true);
  expect(plain.isAdmin).toBe(false);
});
