import { beforeEach, expect, it, vi } from "vitest";

import { ChatDecisionSettingsService } from "./ChatDecisionSettingsService";

import type { AccountAccess } from "@/definition/Authorization";
import type { ConversationDecisionRules } from "@/definition/ConversationDecision";
import type { Mock } from "vitest";

const mocks = vi.hoisted(() => ({
  canUseAgentConnection: vi.fn(),
  findDecisionModel: vi.fn(),
  isTextModelSelection: vi.fn(),
  listDecisionModels: vi.fn(),
  requireAgentAdministrator: vi.fn(),
}));

vi.mock("../agents/AgentConnectionAccess", () => ({
  canUseAgentConnection: mocks.canUseAgentConnection,
}));
vi.mock("../agents/AgentServiceAccess", () => ({
  requireAgentAdministrator: mocks.requireAgentAdministrator,
}));
vi.mock("./ChatDecisionModels", () => ({
  findDecisionModel: mocks.findDecisionModel,
  isTextModelSelection: mocks.isTextModelSelection,
  listDecisionModels: mocks.listDecisionModels,
}));
vi.mock("@/definition/ConversationDecision", () => ({
  isValidDecisionRules: (rules: { answerThreshold: number }) =>
    rules.answerThreshold >= 0,
}));
vi.mock("@/definition/AgentConnection", () => ({
  isApiProvider: (provider: string) => provider === "openrouter",
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const actor = doubleOf<AccountAccess>({ userId: "u1" });
const rules: ConversationDecisionRules = {
  answerThreshold: 60,
  responsibilityThreshold: 50,
  secondThreshold: 40,
  maximumResponders: 2,
};
const selection = { connectionId: "c1", model: "m1", reasoningEffort: null };
const listed = { connectionId: "c1", model: "m1", modelName: "Model One" };

interface ConnectionRow {
  id: string;
  isActive: boolean;
  provider: string;
  hasApiKey?: boolean;
  cliLoggedInAt?: Date | null;
}

interface Options {
  readonly selection?: typeof selection | null;
  readonly connections?: readonly ConnectionRow[];
  readonly catalogModels?: readonly unknown[];
  readonly auth?: { status: string } | null;
}

function setup(options: Options = {}): {
  service: ChatDecisionSettingsService;
  settings: { save: Mock<() => Promise<void>> };
} {
  const settings = {
    read: vi.fn(async () => ({
      selection: options.selection === undefined ? null : options.selection,
      rules,
    })),
    save: vi.fn(async () => undefined),
  };
  const connections = {
    list: vi.fn(async () => options.connections ?? []),
    catalogs: () => ({
      find: async () => ({ models: options.catalogModels ?? [] }),
    }),
    checks: () => ({ find: async () => options.auth ?? null }),
  };
  const groups = { findIdsByMember: vi.fn(async () => ["g1"]) };
  const service = new ChatDecisionSettingsService(
    doubleOf({ settings, connections, groups, isSimulation: false }),
  );
  return { service, settings };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.canUseAgentConnection.mockResolvedValue(true);
  mocks.isTextModelSelection.mockResolvedValue(false);
  mocks.listDecisionModels.mockResolvedValue([listed]);
  mocks.findDecisionModel.mockImplementation(
    (models: unknown[]) => models[0] ?? null,
  );
});

it("reports the card with a ready model", async () => {
  const { service } = setup({ selection });
  const result = await service.administration(actor);
  expect(result).toMatchObject({
    status: "ready",
    models: [listed],
    emptyReason: null,
  });
  expect(mocks.listDecisionModels).toHaveBeenCalledWith(expect.anything(), {
    actor,
    groupIds: ["g1"],
  });
});

it("reports no model, or an unavailable one", async () => {
  expect((await setup().service.administration(actor)).status).toBe("noModel");
  mocks.findDecisionModel.mockReturnValue(null);
  expect(
    (await setup({ selection }).service.administration(actor)).status,
  ).toBe("modelUnavailable");
});

it("counts a saved text model as not set", async () => {
  mocks.isTextModelSelection.mockResolvedValue(true);
  const { service } = setup({ selection });
  expect((await service.administration(actor)).settings.selection).toBeNull();
});

async function emptyReason(options: Options): Promise<unknown> {
  mocks.listDecisionModels.mockResolvedValue([]);
  return (await setup(options).service.administration(actor)).emptyReason;
}

it("explains an empty list of models", async () => {
  expect(await emptyReason({})).toBe("noConnections");
  expect(
    await emptyReason({
      connections: [{ id: "a", isActive: false, provider: "openrouter" }],
    }),
  ).toBe("noConnections");

  mocks.canUseAgentConnection.mockResolvedValue(false);
  const api: ConnectionRow = {
    id: "a",
    isActive: true,
    provider: "openrouter",
    hasApiKey: true,
  };
  expect(await emptyReason({ connections: [api] })).toBe(
    "noVisibleConnections",
  );

  mocks.canUseAgentConnection.mockResolvedValue(true);
  expect(await emptyReason({ connections: [api] })).toBe(
    "connectionUnavailable",
  );
  expect(
    await emptyReason({
      connections: [{ ...api, hasApiKey: false }],
      auth: { status: "passed" },
    }),
  ).toBe("connectionUnavailable");
  expect(
    await emptyReason({
      connections: [{ ...api, provider: "codex", cliLoggedInAt: null }],
    }),
  ).toBe("connectionUnavailable");
  expect(
    await emptyReason({ connections: [api], auth: { status: "failed" } }),
  ).toBe("connectionUnavailable");
  expect(
    await emptyReason({
      connections: [api],
      auth: { status: "passed" },
      catalogModels: [{}],
    }),
  ).toBe("noTextModels");
  expect(
    await emptyReason({
      connections: [{ ...api, provider: "codex", cliLoggedInAt: new Date() }],
    }),
  ).toBe("emptyCatalog");
});

it("saves a valid choice through the write queue", async () => {
  const { service, settings } = setup();
  await service.save(actor, { selection, rules, revision: 4 });
  expect(settings.save).toHaveBeenCalledWith({
    selection,
    rules,
    revision: 4,
  });
  await service.save(actor, { selection: null, rules, revision: 5 });
  expect(settings.save).toHaveBeenLastCalledWith({
    selection: null,
    rules,
    revision: 5,
  });
});

it("refuses invalid rules, reasoning levels and unlisted models", async () => {
  const { service, settings } = setup();
  await expect(
    service.save(actor, {
      selection: null,
      rules: { ...rules, answerThreshold: -1 },
      revision: 1,
    }),
  ).rejects.toMatchObject({ code: "profile_invalid" });
  await expect(
    service.save(actor, {
      selection: { ...selection, reasoningEffort: "high" },
      rules,
      revision: 1,
    }),
  ).rejects.toMatchObject({ code: "profile_invalid" });
  mocks.findDecisionModel.mockReturnValue(null);
  await expect(
    service.save(actor, { selection, rules, revision: 1 }),
  ).rejects.toMatchObject({ code: "provider_model_not_found" });
  expect(settings.save).not.toHaveBeenCalled();
});

it("resolves the model that decides now", async () => {
  expect(await setup().service.resolve()).toBeNull();
  expect(await setup({ selection }).service.resolve()).toEqual({
    connectionId: "c1",
    model: "m1",
  });
  mocks.findDecisionModel.mockReturnValue(null);
  expect(await setup({ selection }).service.resolve()).toBeNull();
});

it("supplies the rules", async () => {
  expect(await setup().service.rules()).toBe(rules);
});

it("shows the model to a group and its health state", async () => {
  expect(await setup().service.modelView()).toEqual({
    status: "noModel",
    name: null,
  });
  expect(await setup({ selection }).service.modelView()).toEqual({
    status: "ready",
    name: "Model One",
  });
  mocks.listDecisionModels.mockResolvedValue([
    { connectionId: "c1", model: "m1" },
  ]);
  expect((await setup({ selection }).service.modelView()).name).toBe("m1");
  mocks.findDecisionModel.mockReturnValue(null);
  expect(await setup({ selection }).service.modelView()).toEqual({
    status: "modelUnavailable",
    name: "m1",
  });
  expect(await setup({ selection }).service.currentStatus()).toBe(
    "modelUnavailable",
  );
});
