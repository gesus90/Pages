import { beforeEach, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";

import { PicaSettingsService } from "./PicaSettingsService";

import type { AgentProfile } from "@/definition/AgentProfile";
import type { PicaSettings } from "@/definition/PicaSettings";
import type { ResolvedAgentAssignment } from "../agents/AgentAssignmentResolution";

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

function assignment(
  overrides: Record<string, unknown> = {},
): ResolvedAgentAssignment {
  const value = { ...ASSIGNMENT, ...overrides };
  return value as unknown as ResolvedAgentAssignment;
}

function profile(overrides: Record<string, unknown> = {}): AgentProfile {
  return {
    ownerId: null,
    purposes: ["chat"],
    targets: [{ kind: "system", targetId: "chat" }],
    connectionId: "c1",
    model: "m1",
    reasoningEffort: null,
    isActive: true,
    configuration: null,
    ...overrides,
  } as unknown as AgentProfile;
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

it("reads checked settings without taking the queue", async () => {
  const { service, settingsRepository } = build();

  await expect(service.read()).resolves.toMatchObject({ revision: 3 });
  expect(settingsRepository.read).toHaveBeenCalledOnce();
});

it("adopts the legacy profile once and reads the result", async () => {
  const unchecked = settings({ legacyChecked: false, isEnabled: false });
  const { service, settingsRepository } = build({
    stored: unchecked,
    profiles: [
      profile({
        configuration: { run: { mode: "x" } },
      }),
    ],
  });
  settingsRepository.read
    .mockResolvedValueOnce(unchecked)
    .mockResolvedValueOnce(unchecked)
    .mockResolvedValue(settings());

  await expect(service.read()).resolves.toMatchObject({ isEnabled: true });
  expect(settingsRepository.save).toHaveBeenCalledWith({
    ...unchecked,
    isEnabled: true,
    selection: SELECTION,
    run: { mode: "x" },
  });
});

it("returns settings another reader adopted while waiting", async () => {
  const unchecked = settings({ legacyChecked: false });
  const { service, settingsRepository } = build();
  settingsRepository.read
    .mockResolvedValueOnce(unchecked)
    .mockResolvedValueOnce(settings());

  await expect(service.read()).resolves.toMatchObject({ legacyChecked: true });
  expect(settingsRepository.save).not.toHaveBeenCalled();
});

it("adopts nothing for none or several legacy candidates", async () => {
  const unchecked = settings({ legacyChecked: false });
  for (const profiles of [[], [profile(), profile()]]) {
    const { service, settingsRepository } = build({
      stored: unchecked,
      profiles,
    });

    await service.read();

    expect(settingsRepository.save).toHaveBeenCalledWith({
      ...unchecked,
      isEnabled: false,
      selection: null,
      run: null,
    });
  }
});

it("keeps an inactive or unusable legacy profile disabled", async () => {
  const unchecked = settings({ legacyChecked: false });
  const inactive = build({
    stored: unchecked,
    profiles: [profile({ isActive: false })],
  });
  const unusable = build({ stored: unchecked, profiles: [profile()] });
  const broken = build({ stored: unchecked, profiles: [profile()] });
  mocks.resolveAgentAssignment
    .mockRejectedValueOnce(new AgentExecutionError("roleMissing"))
    .mockRejectedValueOnce(new Error("database down"));

  await inactive.service.read();
  await unusable.service.read();
  await expect(broken.service.read()).rejects.toThrow("database down");

  expect(inactive.settingsRepository.save).toHaveBeenCalledWith(
    expect.objectContaining({ isEnabled: false, selection: SELECTION }),
  );
  expect(unusable.settingsRepository.save).toHaveBeenCalledWith(
    expect.objectContaining({ isEnabled: false }),
  );
});

it("ignores profiles that are no system chat of the installation", async () => {
  const unchecked = settings({ legacyChecked: false });
  const profiles = [
    profile({ ownerId: "someone" }),
    profile({ configuration: { projectId: "p1" } }),
    profile({ purposes: ["plans"] }),
    profile({ targets: [{ kind: "project", targetId: "chat" }] }),
    profile({ targets: [{ kind: "system", targetId: "plans" }] }),
    profile({ configuration: {} }),
  ];
  const { service, settingsRepository } = build({
    stored: unchecked,
    profiles,
  });

  await service.read();

  expect(settingsRepository.save).toHaveBeenCalledWith(
    expect.objectContaining({ selection: SELECTION, isEnabled: true }),
  );
});

it("requires Pica to be enabled", async () => {
  const enabled = build();
  const disabled = build({ stored: settings({ isEnabled: false }) });

  await expect(enabled.service.requireEnabled()).resolves.toBeUndefined();
  await expect(codeOf(disabled.service.requireEnabled())).resolves.toBe(
    "disabled",
  );
});

it("refuses new work while the configuration is being saved", async () => {
  const { service, settingsRepository } = build();
  let finish: () => void = () => undefined;
  settingsRepository.save.mockImplementation(
    () =>
      new Promise<undefined>((resolve) => (finish = () => resolve(undefined))),
  );

  const saving = service.save("admin", {
    isEnabled: true,
    selection: SELECTION,
    revision: 3,
  });
  await vi.waitFor(() => expect(settingsRepository.save).toHaveBeenCalled());

  await expect(codeOf(service.requireEnabled())).resolves.toBe("disabled");
  finish();
  await saving;
  await expect(service.requireEnabled()).resolves.toBeUndefined();
});

it("admits work only while enabled and runs it inside the queue", async () => {
  const enabled = build();
  const disabled = build({ stored: settings({ isEnabled: false }) });
  const work = vi.fn(async () => "done");

  await expect(enabled.service.admit(work)).resolves.toBe("done");
  await expect(codeOf(disabled.service.admit(work))).resolves.toBe("disabled");
  expect(work).toHaveBeenCalledOnce();
});

it("resolves the assignment of the person and checks the connection", async () => {
  const { service, requireManagedConnection } = build();
  const withRun = build({ stored: settings({ run: { mode: "r" } }) });

  await expect(service.resolve("admin")).resolves.toEqual(ASSIGNMENT);
  await expect(withRun.service.resolve("admin")).resolves.toEqual({
    ...ASSIGNMENT,
    run: { mode: "r" },
  });

  expect(requireManagedConnection).toHaveBeenCalledWith(ASSIGNMENT);
});

it("resolves without a managed connection check where none is configured", async () => {
  const { service } = build({ requireManagedConnection: false });

  await expect(service.resolve("admin")).resolves.toEqual(ASSIGNMENT);
});

it("refuses to resolve for a disabled, unselected or unknown person", async () => {
  const disabled = build({ stored: settings({ isEnabled: false }) });
  const flipping = build();
  flipping.settingsRepository.read
    .mockResolvedValueOnce(settings())
    .mockResolvedValueOnce(settings({ isEnabled: false }));
  const unselected = build({ stored: settings({ selection: null }) });
  const unknown = build();
  const inactive = build();

  await expect(codeOf(disabled.service.resolve("admin"))).resolves.toBe(
    "disabled",
  );
  await expect(codeOf(flipping.service.resolve("admin"))).resolves.toBe(
    "disabled",
  );
  await expect(codeOf(unselected.service.resolve("admin"))).resolves.toBe(
    "roleMissing",
  );
  await expect(codeOf(unknown.service.resolve("nobody"))).resolves.toBe(
    "accessDenied",
  );
  await expect(codeOf(inactive.service.resolve("off"))).resolves.toBe(
    "accessDenied",
  );
});

it("detects a changed connection, model or reasoning effort of a pinned turn", async () => {
  const { service } = build();
  const same = assignment();

  await expect(service.requireCurrent("admin", same)).resolves.toBeUndefined();
  for (const changed of [
    assignment({ connection: { id: "c2" } }),
    assignment({ model: "m2" }),
    assignment({ reasoningEffort: "high" }),
  ])
    await expect(
      codeOf(service.requireCurrent("admin", changed)),
    ).resolves.toBe("contextChanged");
});

it("reports the saved choice and the models without an error", async () => {
  const { service, requireManagedConnection } = build();
  mocks.picaSelectionAdoption.mockResolvedValue({ model: "m9" });

  const result = await service.administration("admin");

  expect(result.models).toEqual([{ id: "m1" }]);
  expect(result.settings).toMatchObject({
    error: null,
    adoption: { model: "m9" },
  });
  expect(requireManagedConnection).toHaveBeenCalled();
  expect(mocks.requireAgentAdministrator).toHaveBeenCalledWith(
    expect.objectContaining({ userId: "admin" }),
  );
});

it("applies the saved run options when reporting the choice", async () => {
  const { service, requireManagedConnection } = build({
    stored: settings({ run: { mode: "r" } }),
    requireManagedConnection: true,
  });

  const result = await service.administration("admin");

  expect(result.settings).not.toHaveProperty("adoption");
  expect(requireManagedConnection).toHaveBeenCalledWith({
    ...ASSIGNMENT,
    run: { mode: "r" },
  });
});

it("works without a managed connection check when reporting the choice", async () => {
  const { service } = build({ requireManagedConnection: false });

  const result = await service.administration("admin");

  expect(result.settings.error).toBeNull();
});

it("names the reason a saved choice does not work", async () => {
  const none = build({ stored: settings({ selection: null }) });
  const several = build({
    stored: settings({ selection: null }),
    profiles: [profile(), profile()],
  });
  const refused = build();
  mocks.resolveAgentAssignmentFor.mockRejectedValueOnce(
    new AgentExecutionError("connectionUnavailable"),
  );
  mocks.connectionModels.mockResolvedValue([]);

  expect((await none.service.administration("admin")).settings.error).toBe(
    "roleMissing",
  );
  expect((await several.service.administration("admin")).settings.error).toBe(
    "profileSelectionRequired",
  );
  expect((await refused.service.administration("admin")).settings.error).toBe(
    "connectionUnavailable",
  );
});

it("passes on an unexpected failure while reporting the choice", async () => {
  const { service } = build();
  mocks.resolveAgentAssignmentFor.mockRejectedValue(new Error("boom"));

  await expect(service.administration("admin")).rejects.toThrow("boom");
});

it("saves a new enabled choice and stops the old work", async () => {
  const { service, settingsRepository, requireManagedConnection } = build({
    stored: settings({ selection: { ...SELECTION, connectionId: "c0" } }),
  });
  const stop = vi.fn(async () => undefined);
  service.setStopHandler(stop);
  mocks.defaultAgentRunOptions.mockReturnValue({ mode: "default" });

  await service.save("admin", {
    isEnabled: true,
    selection: SELECTION,
    revision: 3,
  });

  expect(mocks.defaultAgentRunOptions).toHaveBeenCalledWith("codex");
  expect(settingsRepository.save).toHaveBeenCalledWith({
    isEnabled: true,
    selection: SELECTION,
    run: { mode: "default" },
    revision: 3,
  });
  expect(requireManagedConnection).toHaveBeenCalledWith({
    ...ASSIGNMENT,
    run: { mode: "default" },
  });
  expect(stop).toHaveBeenCalledOnce();
});

it("keeps the run options when only the model changes", async () => {
  const { service, settingsRepository } = build({
    stored: settings({
      selection: { ...SELECTION, model: "m0" },
      run: { mode: "kept" },
    }),
  });
  const stop = vi.fn(async () => undefined);
  service.setStopHandler(stop);

  await service.save("admin", {
    isEnabled: true,
    selection: SELECTION,
    revision: 3,
  });

  expect(mocks.defaultAgentRunOptions).not.toHaveBeenCalled();
  expect(settingsRepository.save).toHaveBeenCalledWith(
    expect.objectContaining({ run: { mode: "kept" } }),
  );
  expect(stop).toHaveBeenCalledOnce();
});

it("does not stop anything when an enabled choice stays the same", async () => {
  const { service, settingsRepository } = build({
    requireManagedConnection: false,
  });
  const stop = vi.fn(async () => undefined);
  service.setStopHandler(stop);

  await service.save("admin", {
    isEnabled: true,
    selection: SELECTION,
    revision: 3,
  });

  expect(settingsRepository.save).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
});

it("disables Pica, keeps the stored choice and stops its work", async () => {
  const { service, settingsRepository } = build();
  const stop = vi.fn(async () => undefined);
  service.setStopHandler(stop);

  await service.save("admin", {
    isEnabled: false,
    selection: null,
    revision: 3,
  });

  expect(settingsRepository.save).toHaveBeenCalledWith({
    isEnabled: false,
    selection: SELECTION,
    run: null,
    revision: 3,
  });
  expect(stop).toHaveBeenCalledOnce();
  expect(mocks.resolveAgentAssignmentFor).not.toHaveBeenCalled();
});

it("saves without a stop handler", async () => {
  const { service, settingsRepository } = build();

  await service.save("admin", {
    isEnabled: false,
    selection: null,
    revision: 3,
  });

  expect(settingsRepository.save).toHaveBeenCalledOnce();
});

it("rejects a stale revision and an enabled Pica without a choice", async () => {
  const { service, settingsRepository } = build({
    stored: settings({ selection: null }),
  });

  const stale = service.save("admin", {
    isEnabled: true,
    selection: SELECTION,
    revision: 2,
  });
  const empty = service.save("admin", {
    isEnabled: true,
    selection: null,
    revision: 3,
  });

  await expect(stale).rejects.toBeInstanceOf(AgentError);
  await expect(codeOf(empty)).resolves.toBe("roleMissing");
  expect(settingsRepository.save).not.toHaveBeenCalled();
});

it("starts the first choice with the defaults of its provider", async () => {
  const { service, settingsRepository } = build({
    stored: settings({ selection: null }),
  });
  mocks.defaultAgentRunOptions.mockReturnValue(null);

  await service.save("admin", {
    isEnabled: true,
    selection: SELECTION,
    revision: 3,
  });

  expect(settingsRepository.save).toHaveBeenCalledWith(
    expect.objectContaining({ run: null }),
  );
});

it("frees the queue when saving fails", async () => {
  const { service, settingsRepository } = build();
  settingsRepository.save.mockRejectedValueOnce(new Error("disk"));

  await expect(
    service.save("admin", { isEnabled: false, selection: null, revision: 3 }),
  ).rejects.toThrow("disk");
  await expect(service.requireEnabled()).resolves.toBeUndefined();
});

it("refuses an inactive or unknown administrator before saving", async () => {
  const { service } = build();

  await expect(
    codeOf(
      service.save("off", { isEnabled: false, selection: null, revision: 3 }),
    ),
  ).resolves.toBe("accessDenied");
});
