import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { SpeechSynthesisSettingsService } from "./SpeechSynthesisSettingsService";

import type { SpeechSynthesisSettingsDependencies } from "./SpeechSynthesisSettingsService";
import type { SpeechSynthesisModelEntry } from "./SpeechSynthesisModels";
import type { AccountAccess } from "@/definition/Authorization";

const listModels = vi.hoisted(() => vi.fn());

vi.mock("./SpeechSynthesisModels", async (importOriginal) => {
  const original: object = await importOriginal();
  return { ...original, listSpeechSynthesisModels: listModels };
});

const admin = {
  userId: "admin-1",
  isAgent: true,
  isActive: true,
  hasAgentAdministratorRights: true,
} as unknown as AccountAccess;

const member = {
  userId: "user-1",
  isAgent: true,
  isActive: true,
} as unknown as AccountAccess;

function model(
  overrides: Partial<SpeechSynthesisModelEntry["choice"]> = {},
): SpeechSynthesisModelEntry {
  return {
    choice: {
      connectionId: "c",
      model: "m",
      modelName: "Model",
      ...overrides,
    },
    connection: null,
    voices: ["alloy"],
  } as unknown as SpeechSynthesisModelEntry;
}

function build(
  selection: { connectionId: string; model: string } | null = null,
): SpeechSynthesisSettingsDependencies {
  return {
    settings: {
      read: vi.fn(async () => ({ selection, maxDurationMs: 60_000 })),
      save: vi.fn(async () => undefined),
    },
    connections: {},
    groups: { findIdsByMember: vi.fn(async () => ["g"]) },
    simulation: { isActive: true, scenario: "ok" },
  } as unknown as SpeechSynthesisSettingsDependencies;
}

const chosen = { connectionId: "c", model: "m" };

describe("SpeechSynthesisSettingsService", () => {
  it("exposes the simulation switch", () => {
    expect(new SpeechSynthesisSettingsService(build()).isSimulation).toBe(true);
  });

  it("denies a non-administrator", async () => {
    const service = new SpeechSynthesisSettingsService(build());
    await expect(service.administration(member)).rejects.toThrow();
  });

  it("builds the card for every status", async () => {
    listModels.mockResolvedValue([model()]);
    const ready = new SpeechSynthesisSettingsService(build(chosen));
    expect(await ready.administration(admin)).toMatchObject({
      status: "ready",
      isSimulation: true,
    });
    const none = new SpeechSynthesisSettingsService(build());
    expect(await none.administration(admin)).toMatchObject({
      status: "noModel",
    });
    const gone = new SpeechSynthesisSettingsService(
      build({ connectionId: "x", model: "y" }),
    );
    expect(await gone.administration(admin)).toMatchObject({
      status: "modelUnavailable",
    });
  });

  it("saves a valid choice and rejects invalid ones", async () => {
    listModels.mockResolvedValue([model()]);
    const dependencies = build();
    const service = new SpeechSynthesisSettingsService(dependencies);
    await service.save(admin, {
      selection: chosen,
      maxDurationMs: 30_000,
      revision: 2,
    });
    await service.save(admin, {
      selection: null,
      maxDurationMs: 30_000,
      revision: 3,
    });
    expect(dependencies.settings.save).toHaveBeenCalledTimes(2);
    await expect(
      service.save(admin, { selection: null, maxDurationMs: 5, revision: 1 }),
    ).rejects.toEqual(new AgentError("profile_invalid"));
    await expect(
      service.save(admin, {
        selection: { connectionId: "x", model: "y" },
        maxDurationMs: 30_000,
        revision: 1,
      }),
    ).rejects.toEqual(new AgentError("provider_model_not_found"));
  });

  it("returns the configuration or null", async () => {
    listModels.mockResolvedValue([model()]);
    expect(
      await new SpeechSynthesisSettingsService(build()).configuration(),
    ).toBeNull();
    expect(
      await new SpeechSynthesisSettingsService(build(chosen)).configuration(),
    ).toMatchObject({ maxDurationMs: 60_000 });
    expect(
      await new SpeechSynthesisSettingsService(
        build({ connectionId: "x", model: "y" }),
      ).configuration(),
    ).toBeNull();
  });

  it("offers voice options", async () => {
    listModels.mockResolvedValue([model()]);
    expect(
      await new SpeechSynthesisSettingsService(build(chosen)).voiceOptions(),
    ).toEqual({
      status: "ready",
      model: {
        connectionId: "c",
        model: "m",
        name: "Model",
        voices: ["alloy"],
      },
    });
    listModels.mockResolvedValue([model({ modelName: undefined })]);
    expect(
      await new SpeechSynthesisSettingsService(build(chosen)).voiceOptions(),
    ).toMatchObject({ model: { name: "m" } });
    listModels.mockResolvedValue([model({ connectionId: undefined })]);
    expect(
      await new SpeechSynthesisSettingsService(build(chosen)).voiceOptions(),
    ).toEqual({ status: "modelUnavailable", model: null });
    expect(
      await new SpeechSynthesisSettingsService(build()).voiceOptions(),
    ).toEqual({ status: "noModel", model: null });
  });
});
