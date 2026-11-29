import { describe, expect, it, vi } from "vitest";

import { DEFAULT_USER_SETTINGS } from "@/definition/Settings";

import { SettingsService } from "./SettingsService";

import type {
  StoredUserSettings,
  UserSettingsRepository,
} from "@/backend/database/repositories/UserSettingsRepository";

function createService(stored: Partial<StoredUserSettings> | null): {
  service: SettingsService;
  repository: Record<string, ReturnType<typeof vi.fn>>;
} {
  const repository = {
    findByUserId: vi.fn().mockResolvedValue(stored),
    upsert: vi.fn().mockResolvedValue(undefined),
    upsertLanguage: vi.fn().mockResolvedValue(undefined),
  };

  return {
    service: new SettingsService(
      repository as unknown as UserSettingsRepository,
    ),
    repository,
  };
}

describe("SettingsService", () => {
  it("falls back to the defaults without stored settings", async () => {
    const { service } = createService(null);

    await expect(service.getUserSettings("u1")).resolves.toEqual(
      DEFAULT_USER_SETTINGS,
    );
  });

  it("falls back for unsupported or empty stored choices", async () => {
    const { service } = createService({
      currency: "XXX",
      dateFormat: "",
      theme: null,
      timezone: "Nowhere/Land",
      weekStart: "never",
    });

    await expect(service.getUserSettings("u1")).resolves.toEqual(
      DEFAULT_USER_SETTINGS,
    );
  });

  it("keeps supported stored choices", async () => {
    const { service } = createService({
      currency: "USD",
      dateFormat: DEFAULT_USER_SETTINGS.dateFormat,
      language: "de",
      theme: "dark",
      timezone: DEFAULT_USER_SETTINGS.timezone,
      weekStart: DEFAULT_USER_SETTINGS.weekStart,
      notifyAssignments: false,
      notifyDesktop: false,
      notifyDueDates: false,
      notifyEmail: false,
      notifyMentions: false,
      notifyWeeklySummary: false,
      notifyCalendarInvitations: false,
    });

    const settings = await service.getUserSettings("u1");

    expect(settings.currency).toBe("USD");
    expect(settings.theme).toBe("dark");
    expect(settings.language).toBe("de");
    expect(Object.values(settings.notifications)).toEqual(Array(7).fill(false));
  });

  it("persists the chosen settings", async () => {
    const { service, repository } = createService(null);

    await service.updateSettings("u1", DEFAULT_USER_SETTINGS);

    expect(repository.upsert).toHaveBeenCalledWith(
      "u1",
      expect.objectContaining({
        theme: DEFAULT_USER_SETTINGS.theme,
        notifyEmail: DEFAULT_USER_SETTINGS.notifications.email,
      }),
    );
  });

  it("persists the chosen language", async () => {
    const { service, repository } = createService(null);

    await service.updateLanguage("u1", "de");

    expect(repository.upsertLanguage).toHaveBeenCalledWith("u1", "de");
  });
});
