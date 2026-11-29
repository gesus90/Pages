import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { SpeechSettingsService } from "./SpeechSettingsService";

import type { AccountAccess } from "@/definition/Authorization";
import type { SpeechModelEntry } from "./SpeechModels";
import type { SpeechSettingsDependencies } from "./SpeechSettingsService";

const mocks = vi.hoisted(() => ({
  requireAgentAdministrator: vi.fn(),
  listSpeechModels: vi.fn(),
  unlistedSpeechModelStatus: vi.fn(),
}));

vi.mock("../agents/AgentServiceAccess", () => ({
  requireAgentAdministrator: mocks.requireAgentAdministrator,
}));
vi.mock("./SpeechModels", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    listSpeechModels: mocks.listSpeechModels,
    unlistedSpeechModelStatus: mocks.unlistedSpeechModelStatus,
  };
});

const actor = { userId: "admin-1" } as unknown as AccountAccess;

function entry(
  id: string,
  model: string,
  limitMs: number | null,
): SpeechModelEntry {
  return {
    choice: { id, connectionId: "c1", model },
    connection: null,
    limitMs,
  } as unknown as SpeechModelEntry;
}

interface Built {
  readonly service: SpeechSettingsService;
  readonly settings: { save: ReturnType<typeof vi.fn> };
}

function build(
  selection: { connectionId: string; model: string } | null,
): Built {
  const settings = {
    read: vi.fn(() =>
      Promise.resolve({ selection, maxDurationMs: 120_000, revision: 3 }),
    ),
    save: vi.fn(() => Promise.resolve()),
  };
  const dependencies = {
    settings,
    connections: {},
    groups: { findIdsByMember: vi.fn(() => Promise.resolve(["g1"])) },
    simulation: { isActive: true, scenario: "ok" },
  } as unknown as SpeechSettingsDependencies;
  return { service: new SpeechSettingsService(dependencies), settings };
}

const limited = entry("c1/a", "a", 30_000);
const free = entry("c1/b", "b", null);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listSpeechModels.mockResolvedValue([limited, free]);
});

describe("SpeechSettingsService", () => {
  it("reports the simulation switch", () => {
    expect(build(null).service.isSimulation).toBe(true);
  });

  it("describes a ready setting with limits", async () => {
    const { service } = build({ connectionId: "c1", model: "a" });
    const result = await service.administration(actor);

    expect(result.status).toBe("ready");
    expect(result.modelLimits).toEqual({ "c1/a": 30_000 });
    expect(result.effectiveMaxDurationMs).toBe(30_000);
    expect(result.models).toHaveLength(2);
    expect(result.isSimulation).toBe(true);
  });

  it("reports no model without a selection", async () => {
    const result = await build(null).service.administration(actor);

    expect(result.status).toBe("noModel");
    expect(result.effectiveMaxDurationMs).toBe(120_000);
  });

  it("explains an unlisted selection", async () => {
    mocks.unlistedSpeechModelStatus.mockResolvedValue("modelUnsuitable");
    const result = await build({
      connectionId: "c1",
      model: "gone",
    }).service.administration(actor);

    expect(result.status).toBe("modelUnsuitable");
  });

  it("saves a listed model or no model", async () => {
    const { service, settings } = build(null);
    const selection = { connectionId: "c1", model: "b" };
    await service.save(actor, {
      selection,
      maxDurationMs: 60_000,
      revision: 3,
    });
    await service.save(actor, {
      selection: null,
      maxDurationMs: 60_000,
      revision: 4,
    });

    expect(settings.save).toHaveBeenNthCalledWith(1, {
      selection,
      maxDurationMs: 60_000,
      revision: 3,
    });
    expect(settings.save).toHaveBeenCalledTimes(2);
  });

  it("rejects a duration outside the choices", async () => {
    await expect(
      build(null).service.save(actor, {
        selection: null,
        maxDurationMs: 5,
        revision: 1,
      }),
    ).rejects.toEqual(new AgentError("profile_invalid"));
  });

  it("rejects a model that is not listed", async () => {
    await expect(
      build(null).service.save(actor, {
        selection: { connectionId: "c1", model: "none" },
        maxDurationMs: 60_000,
        revision: 1,
      }),
    ).rejects.toEqual(new AgentError("provider_model_not_found"));
  });

  it("returns no configuration while off or unavailable", async () => {
    await expect(build(null).service.configuration()).resolves.toBeNull();
    await expect(
      build({ connectionId: "c1", model: "none" }).service.configuration(),
    ).resolves.toBeNull();
  });

  it("returns the running model with its limit", async () => {
    const result = await build({
      connectionId: "c1",
      model: "a",
    }).service.configuration();

    expect(result).toEqual({ model: limited, maxDurationMs: 30_000 });
  });
});
