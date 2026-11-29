import { describe, expect, it, vi, type Mock } from "vitest";

import { MAXIMUM_COMPANY_NAME_LENGTH } from "@/definition/Setup";

import {
  InstanceSettingsDeniedError,
  InstanceSettingsService,
} from "./InstanceSettingsService";

import type { PermissionService } from "@/backend/auth/PermissionService";
import type { InstanceSettingsRepository } from "@/backend/database/repositories/InstanceSettingsRepository";
import type { User } from "@/definition/User";

const ACTOR = { id: "u1" } as unknown as User;

function createService(allowed = true): {
  repository: Record<string, Mock>;
  service: InstanceSettingsService;
} {
  const repository = {
    find: vi.fn().mockResolvedValue({ companyName: "Acme" }),
    findLogoVersion: vi.fn().mockResolvedValue("a b"),
    findLogo: vi.fn().mockResolvedValue(null),
    updateCompanyName: vi.fn().mockResolvedValue(undefined),
    saveLogo: vi.fn().mockResolvedValue(undefined),
    deleteLogo: vi.fn().mockResolvedValue(undefined),
  };
  const permissions = { allows: vi.fn().mockResolvedValue(allowed) };
  const service = new InstanceSettingsService(
    repository as unknown as InstanceSettingsRepository,
    permissions as unknown as PermissionService,
  );

  return { repository, service };
}

describe("InstanceSettingsService", () => {
  it("returns branding with a versioned logo address", async () => {
    const { service } = createService();

    const branding = await service.getBranding();

    expect(branding.companyName).toBe("Acme");
    expect(branding.logoUrl).toContain("?v=a%20b");
  });

  it("returns empty branding when nothing is stored", async () => {
    const { repository, service } = createService();
    repository.find.mockResolvedValue(null);
    repository.findLogoVersion.mockResolvedValue(null);

    await expect(service.getBranding()).resolves.toEqual({
      companyName: null,
      logoUrl: null,
    });
  });

  it("reads the logo", async () => {
    const { service } = createService();

    await expect(service.getLogo()).resolves.toBeNull();
  });

  it("stores a trimmed company name and rejects invalid ones", async () => {
    const { repository, service } = createService();

    await expect(service.updateCompanyName(ACTOR, "  Neu  ")).resolves.toBe(
      true,
    );
    expect(repository.updateCompanyName).toHaveBeenCalledWith("Neu");
    await expect(service.updateCompanyName(ACTOR, "   ")).resolves.toBe(false);
    await expect(
      service.updateCompanyName(
        ACTOR,
        "x".repeat(MAXIMUM_COMPANY_NAME_LENGTH + 1),
      ),
    ).resolves.toBe(false);
    expect(repository.updateCompanyName).toHaveBeenCalledTimes(1);
  });

  it("replaces and removes the logo", async () => {
    const { repository, service } = createService();
    const logo = { data: Buffer.from("x"), mimeType: "image/png" };

    await service.replaceLogo(ACTOR, logo);
    await service.removeLogo(ACTOR);

    expect(repository.saveLogo).toHaveBeenCalledWith(logo);
    expect(repository.deleteLogo).toHaveBeenCalled();
  });

  it("denies changes to actors without permission", async () => {
    const { repository, service } = createService(false);

    await expect(service.removeLogo(ACTOR)).rejects.toBeInstanceOf(
      InstanceSettingsDeniedError,
    );
    expect(repository.deleteLogo).not.toHaveBeenCalled();
  });
});
