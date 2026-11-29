import { beforeEach, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { ChatError } from "@/backend/error/ChatErrors";

import { PicaSettingsService } from "./PicaSettingsService";

import type { AgentProfile } from "@/definition/AgentProfile";
import type { PicaSettings } from "@/definition/PicaSettings";

const mocks = vi.hoisted(() => ({
  defaultAgentRunOptions: vi.fn(),
  isApiProvider: vi.fn(),
  hasChatAdapter: vi.fn(),
  modelConsumerRefusal: vi.fn(),
  catalogModelChoice: vi.fn(),
  resolveAgentAssignment: vi.fn(),
  resolveAgentAssignmentFor: vi.fn(),
  connectionModels: vi.fn(),
  requireAgentAdministrator: vi.fn(),
  picaAcpRunner: vi.fn(),
  picaSelectionAdoption: vi.fn(),
}));

vi.mock("@/definition/AgentConfiguration", () => ({
  defaultAgentRunOptions: mocks.defaultAgentRunOptions,
}));
vi.mock("@/definition/AgentConnection", () => ({
  isApiProvider: mocks.isApiProvider,
}));
vi.mock("@/definition/AgentModelConsumers", () => ({
  hasChatAdapter: mocks.hasChatAdapter,
  modelConsumerRefusal: mocks.modelConsumerRefusal,
}));
vi.mock("@/definition/AgentModelChoice", () => ({
  catalogModelChoice: mocks.catalogModelChoice,
}));
vi.mock("../agents/AgentAssignmentResolution", () => ({
  resolveAgentAssignment: mocks.resolveAgentAssignment,
  resolveAgentAssignmentFor: mocks.resolveAgentAssignmentFor,
}));
vi.mock("../agents/AgentConnectionModels", () => ({
  connectionModels: mocks.connectionModels,
}));
vi.mock("../agents/AgentServiceAccess", () => ({
  requireAgentAdministrator: mocks.requireAgentAdministrator,
}));
vi.mock("./acp/PicaAcpRunners", () => ({
  picaAcpRunner: mocks.picaAcpRunner,
}));
vi.mock("./PicaSelectionAdoption", () => ({
  picaSelectionAdoption: mocks.picaSelectionAdoption,
}));

const SELECTION = {
  connectionId: "c1",
  model: "m1",
  reasoningEffort: null,
} as const;

const ASSIGNMENT = {
  connection: { id: "c1", provider: "codex" },
  model: "m1",
  reasoningEffort: null,
};

function settings(overrides: Record<string, unknown> = {}): PicaSettings {
  return {
    isEnabled: true,
    selection: SELECTION,
    run: null,
    revision: 3,
    legacyChecked: true,
    ...overrides,
  } as unknown as PicaSettings;
}

interface Harness {
  readonly service: PicaSettingsService;
  readonly settingsRepository: { read: Mock; save: Mock };
  readonly catalog: { find: Mock };
  readonly connections: { find: Mock };
  readonly requireManagedConnection: Mock;
}

function build(
  options: {
    stored?: PicaSettings;
    profiles?: readonly AgentProfile[];
    requireManagedConnection?: boolean;
  } = {},
): Harness {
  const settingsRepository = {
    read: vi.fn(async () => options.stored ?? settings()),
    save: vi.fn(async () => undefined),
  };
  const catalog = {
    find: vi.fn(async () => ({
      models: [{ id: "m1", isFree: true }],
    })),
  };
  const connections = {
    find: vi.fn(async () => ({ provider: "api" })),
    catalogs: vi.fn(() => catalog),
  };
  const requireManagedConnection = vi.fn(async () => undefined);
  const dependencies = {
    settings: settingsRepository,
    connections,
    profiles: { list: vi.fn(async () => options.profiles ?? []) },
    authorization: {
      snapshot: vi.fn(async () => ({
        accounts: [
          { userId: "admin", isActive: true },
          { userId: "off", isActive: false },
        ],
      })),
    },
    groups: { findIdsByMember: vi.fn(async () => ["g1"]) },
    ...(options.requireManagedConnection === false
      ? {}
      : { requireManagedConnection }),
  };
  const service = new PicaSettingsService(
    dependencies as unknown as ConstructorParameters<
      typeof PicaSettingsService
    >[0],
  );
  return {
    service,
    settingsRepository,
    catalog,
    connections,
    requireManagedConnection,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.resolveAgentAssignmentFor.mockResolvedValue(ASSIGNMENT);
  mocks.resolveAgentAssignment.mockResolvedValue(ASSIGNMENT);
  mocks.modelConsumerRefusal.mockReturnValue(null);
  mocks.catalogModelChoice.mockReturnValue({ provider: "codex", model: "m1" });
  mocks.connectionModels.mockResolvedValue([{ id: "m1" }]);
  mocks.picaSelectionAdoption.mockResolvedValue(null);
  mocks.picaAcpRunner.mockReturnValue({ runOptions: vi.fn() });
});

async function codeOf(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error: unknown) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

it("reports an API connection without a chat adapter as a missing choice", async () => {
  const { service, connections } = build();
  mocks.resolveAgentAssignmentFor.mockRejectedValue(
    new AgentExecutionError("connectionUnavailable"),
  );
  mocks.isApiProvider.mockReturnValue(true);
  mocks.hasChatAdapter.mockReturnValue(false);

  await expect(codeOf(service.resolve("admin"))).resolves.toBe(
    "picaModelSelectionRequired",
  );
  expect(connections.find).toHaveBeenCalledWith("c1");
});

it("keeps the real reason for any other unresolved connection", async () => {
  const cases: readonly (() => void)[] = [
    () => {
      mocks.isApiProvider.mockReturnValue(true);
      mocks.hasChatAdapter.mockReturnValue(true);
    },
    () => mocks.isApiProvider.mockReturnValue(false),
  ];
  for (const arrange of cases) {
    const { service } = build();
    mocks.resolveAgentAssignmentFor.mockRejectedValue(
      new AgentExecutionError("connectionUnavailable"),
    );
    arrange();

    await expect(codeOf(service.resolve("admin"))).resolves.toBe(
      "connectionUnavailable",
    );
  }
});

it("passes on denied access and unrelated failures when resolving", async () => {
  const denied = build();
  mocks.resolveAgentAssignmentFor.mockRejectedValueOnce(
    new AgentExecutionError("accessDenied"),
  );
  const other = build();
  mocks.resolveAgentAssignmentFor.mockRejectedValueOnce(new Error("boom"));
  const missing = build();
  missing.connections.find.mockResolvedValue(undefined);
  mocks.resolveAgentAssignmentFor.mockRejectedValueOnce(
    new AgentExecutionError("connectionUnavailable"),
  );

  await expect(codeOf(denied.service.resolve("admin"))).resolves.toBe(
    "accessDenied",
  );
  await expect(other.service.resolve("admin")).rejects.toThrow("boom");
  await expect(codeOf(missing.service.resolve("admin"))).resolves.toBe(
    "connectionUnavailable",
  );
});

it("refuses a model Pica's rule does not accept", async () => {
  const { service } = build();
  mocks.modelConsumerRefusal.mockReturnValue("noChat");

  await expect(codeOf(service.resolve("admin"))).resolves.toBe(
    "picaModelUnsupported",
  );
});

it("checks a model the catalog does not name by provider and id", async () => {
  const { service, catalog } = build();
  catalog.find.mockResolvedValue({ models: [] });

  await service.resolve("admin");

  expect(mocks.modelConsumerRefusal).toHaveBeenCalledWith("pica", {
    provider: "codex",
    model: "m1",
  });
});

it("checks a catalog model with its price class", async () => {
  const { service } = build();

  await service.resolve("admin");

  expect(mocks.modelConsumerRefusal).toHaveBeenCalledWith("pica", {
    provider: "codex",
    model: "m1",
    isFree: true,
  });
});

it("turns a runner configuration failure into an unavailable connection", async () => {
  const chatFailure = build();
  mocks.picaAcpRunner.mockReturnValue({
    runOptions: () => {
      throw new ChatError("acpProviderUnsupported");
    },
  });
  const otherFailure = build();

  await expect(codeOf(chatFailure.service.resolve("admin"))).resolves.toBe(
    "connectionUnavailable",
  );

  mocks.picaAcpRunner.mockReturnValue({
    runOptions: () => {
      throw new Error("boom");
    },
  });
  await expect(otherFailure.service.resolve("admin")).rejects.toThrow("boom");
});
