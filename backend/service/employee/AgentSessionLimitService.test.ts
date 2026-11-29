import { expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { AgentSessionLimitService } from "./AgentSessionLimitService";

import type { AgentSessionSettingsRepository } from "@/backend/database/repositories/employee/AgentSessionSettingsRepository";
import type { AccountAccess } from "@/definition/Authorization";
import type { PageAgentModel } from "@/definition/PageAgent";

const mocks = vi.hoisted(() => ({ require: vi.fn() }));

vi.mock("../agents/AgentServiceAccess", () => ({
  requireAgentAdministrator: mocks.require,
}));

const actor = { userId: "admin" } as unknown as AccountAccess;
const limits = {
  perAgent: 2,
  total: 4,
  revision: 1,
  dreamTime: "03:00",
  idleMinutes: 30,
};

function setup(models?: readonly PageAgentModel[]): {
  service: AgentSessionLimitService;
  settings: {
    read: ReturnType<typeof vi.fn>;
    logbookModel: ReturnType<typeof vi.fn>;
    saveLogbookModel: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
  };
  slots: { apply: ReturnType<typeof vi.fn>; running: number; waiting: number };
} {
  const settings = {
    read: vi.fn(async () => limits),
    logbookModel: vi.fn(async () => null),
    saveLogbookModel: vi.fn(async () => undefined),
    save: vi.fn(async () => undefined),
  };
  const slots = { apply: vi.fn(), running: 1, waiting: 2 };
  const service = new AgentSessionLimitService(
    settings as unknown as AgentSessionSettingsRepository,
    slots,
    models ? async () => models : undefined,
  );
  return { service, settings, slots };
}

const model = (
  connectionId: string | undefined,
  name: string,
): PageAgentModel =>
  ({ connectionId, model: name, name }) as unknown as PageAgentModel;

it("reads the limits and the idle minutes", async () => {
  const { service } = setup();

  expect(await service.limits()).toEqual(limits);
  expect(await service.idleMinutes()).toBe(30);
});

it("supplies the administration with models that have a connection", async () => {
  const { service } = setup([model("c1", "m1"), model(undefined, "m2")]);

  expect(await service.administration(actor)).toEqual({
    limits,
    running: 1,
    waiting: 2,
    logbookModel: null,
    logbookModels: [{ connectionId: "c1", model: "m1", label: "m1" }],
  });
  expect(mocks.require).toHaveBeenCalledWith(actor);
});

it("offers no models by default", async () => {
  const { service } = setup();

  expect((await service.administration(actor)).logbookModels).toEqual([]);
});

it("clears the logbook model with empty fields", async () => {
  const { service, settings } = setup();

  await service.saveLogbookModel(actor, { connectionId: "", model: "" });

  expect(settings.saveLogbookModel).toHaveBeenCalledWith(null);
});

it("saves an allowed logbook model", async () => {
  const { service, settings } = setup([model("c1", "m1")]);

  await service.saveLogbookModel(actor, { connectionId: "c1", model: "m1" });

  expect(settings.saveLogbookModel).toHaveBeenCalledWith({
    connectionId: "c1",
    model: "m1",
  });
});

it("rejects malformed or unavailable logbook models", async () => {
  const { service, settings } = setup([model("c1", "m1")]);

  for (const input of [
    { connectionId: "c1", model: "" },
    { connectionId: "c1", model: "other" },
    { connectionId: "other", model: "m1" },
  ])
    await expect(service.saveLogbookModel(actor, input)).rejects.toThrow(
      AgentError,
    );
  expect(settings.saveLogbookModel).not.toHaveBeenCalled();
});

it("saves valid limits and applies them", async () => {
  const { service, settings, slots } = setup();

  await service.save(actor, {
    perAgent: "2",
    total: "4",
    revision: "1",
    dreamTime: "03:00",
    idleMinutes: "30",
  });

  expect(settings.save).toHaveBeenCalledWith(limits);
  expect(slots.apply).toHaveBeenCalledWith(limits);
});

it("rejects invalid limits", async () => {
  const { service, settings } = setup();

  await expect(service.save(actor, { ...limits, perAgent: 5 })).rejects.toThrow(
    AgentError,
  );
  expect(settings.save).not.toHaveBeenCalled();
});
