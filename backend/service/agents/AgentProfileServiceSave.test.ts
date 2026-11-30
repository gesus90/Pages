import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentProfileService } from "./AgentProfileService";

function loose(value: unknown): never {
  return value as never;
}

const mocks = vi.hoisted(() => ({
  availability: {
    inspect: vi.fn(),
    catalog: vi.fn(),
    models: vi.fn(),
    isVisible: vi.fn(),
    resolve: vi.fn(),
  },
  requireAdministrator: vi.fn(),
  readInput: vi.fn(),
  requireRunOptions: vi.fn(),
  resolveAssignment: vi.fn(),
  resolveAssignmentFor: vi.fn(),
  requirePlanModel: vi.fn(),
  canUseConnection: vi.fn(),
  priority: vi.fn(),
  matches: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/auth/AgentProfilePolicy", () => ({
  agentProfilePriority: mocks.priority,
}));
vi.mock("@/definition/AgentFilters", () => ({
  matchesAgentFilters: mocks.matches,
}));
vi.mock("./AgentAssignmentResolution", () => ({
  resolveAgentAssignment: mocks.resolveAssignment,
  resolveAgentAssignmentFor: mocks.resolveAssignmentFor,
}));
vi.mock("./AgentProfileValidation", () => ({
  readAgentProfileInput: mocks.readInput,
  requireAllowedRunOptions: mocks.requireRunOptions,
}));
vi.mock("./AgentPlanModel", () => ({
  requirePlanConsumerModel: mocks.requirePlanModel,
}));
vi.mock("./AgentServiceAccess", () => ({
  requireAgentAdministrator: mocks.requireAdministrator,
}));
vi.mock("./AgentAvailabilityService", () => ({
  AgentAvailabilityService: class {
    public inspect = mocks.availability.inspect;
    public catalog = mocks.availability.catalog;
    public models = mocks.availability.models;
    public isVisible = mocks.availability.isVisible;
    public resolve = mocks.availability.resolve;
  },
}));
vi.mock("./AgentConnectionAccess", () => ({
  canUseAgentConnection: mocks.canUseConnection,
}));

const actor = loose({ userId: "admin" });

interface AccountRecord {
  readonly userId: string;
  readonly isActive: boolean;
  readonly firstName: string;
  readonly lastName: string;
}

function account(userId: string, isActive = true): AccountRecord {
  return { userId, isActive, firstName: "A", lastName: "B" };
}

function profileOf(id: string, extra: object = {}): Record<string, unknown> {
  return {
    id,
    name: `Profile ${id}`,
    connectionId: "c1",
    model: "m",
    reasoningEffort: "high",
    isActive: true,
    purposes: ["chat"],
    targets: [],
    revision: 3,
    ...extra,
  };
}

type Stub = ReturnType<typeof vi.fn>;

interface Built {
  readonly dependencies: {
    readonly profiles: {
      readonly list: Stub;
      readonly usages: Stub;
      readonly removeWithReferences: Stub;
      readonly save: Stub;
    };
    readonly connections: { readonly find: Stub };
    readonly authorization: { readonly snapshot: Stub };
    readonly groups: { readonly findIdsByMember: Stub; readonly findAll: Stub };
    readonly operations: { readonly run: Stub };
  };
  readonly service: AgentProfileService;
}

function build(overrides: Record<string, unknown> = {}): Built {
  const dependencies = {
    profiles: {
      list: vi.fn().mockResolvedValue([]),
      usages: vi.fn().mockResolvedValue(["usage"]),
      removeWithReferences: vi.fn(),
      save: vi.fn(),
    },
    connections: { find: vi.fn().mockResolvedValue({ provider: "codex_cli" }) },
    authorization: {
      snapshot: vi.fn().mockResolvedValue({
        accounts: [account("admin"), account("user"), account("off", false)],
        departments: [{ id: "d1", name: "Dept" }],
      }),
    },
    groups: {
      findIdsByMember: vi.fn().mockResolvedValue(["g1"]),
      findAll: vi.fn().mockResolvedValue([{ id: "g1", name: "Group" }]),
    },
    operations: {
      run: vi.fn(
        async (
          connectionId: string,
          mode: string,
          work: () => Promise<unknown>,
        ) => work(),
      ),
    },
    ...overrides,
  };
  return {
    dependencies,
    service: new AgentProfileService(loose(dependencies)),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.readInput.mockImplementation((input: unknown) => input);
  mocks.priority.mockImplementation(
    (profile: { priority?: number }) => profile.priority ?? 1,
  );
});
describe("AgentProfileService save (1)", () => {
  const input = (extra: object = {}): Record<string, unknown> => ({
    ...profileOf("new"),
    revision: undefined,
    configuration: undefined,
    purposes: ["chat", "agent"],
    ...extra,
  });

  it("creates a profile and checks its assignment", async () => {
    const { service, dependencies } = build();
    mocks.readInput.mockImplementation((value: object) => value);
    const id = await service.save(actor, null, input());
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(mocks.resolveAssignment).toHaveBeenCalledTimes(1);
    expect(mocks.requirePlanModel).toHaveBeenCalledTimes(1);
    expect(dependencies.profiles.save).toHaveBeenCalledWith(
      expect.objectContaining({ id }),
    );
  });

  it("skips the plan model check for chat-only profiles and stores through files", async () => {
    const files = { save: vi.fn() };
    const { service, dependencies } = build({ files });
    await service.save(actor, null, input({ purposes: ["chat"] }));
    expect(mocks.requirePlanModel).not.toHaveBeenCalled();
    expect(files.save).toHaveBeenCalledWith(
      expect.anything(),
      dependencies.profiles,
    );
  });

  it("updates a stored profile without checking an unchanged assignment", async () => {
    const { service, dependencies } = build();
    const stored = {
      projectId: null,
      parameters: [],
      sharing: { targets: [] },
      run: "old",
    };
    dependencies.profiles.list.mockResolvedValue([
      profileOf("a", { configuration: stored }),
    ]);
    expect(await service.save(actor, "a", input({ revision: 3 }))).toBe("a");
    expect(mocks.resolveAssignment).not.toHaveBeenCalled();
    expect(mocks.readInput).toHaveBeenLastCalledWith(
      expect.objectContaining({ configuration: stored, revision: 3 }),
    );
  });

  it("rechecks the assignment when the connection, model or effort changed", async () => {
    for (const change of [
      { connectionId: "c2" },
      { model: "other" },
      { reasoningEffort: "low" },
    ]) {
      const { service, dependencies } = build();
      dependencies.profiles.list.mockResolvedValue([profileOf("a")]);
      await service.save(actor, "a", input({ revision: 3, ...change }));
    }
    expect(mocks.resolveAssignment).toHaveBeenCalledTimes(3);
  });

  it("refuses a stale revision, an unknown or user-owned profile", async () => {
    const { service, dependencies } = build();
    dependencies.profiles.list.mockResolvedValue([
      profileOf("a"),
      profileOf("u", { ownerId: "user" }),
    ]);
    await expect(
      service.save(actor, "a", input({ revision: 9 })),
    ).rejects.toMatchObject({ code: "profile_conflict" });
    await expect(
      service.save(actor, null, input({ revision: 9 })),
    ).rejects.toMatchObject({ code: "profile_conflict" });
    await expect(service.save(actor, "x", input())).rejects.toMatchObject({
      code: "profile_not_found",
    });
    await expect(service.save(actor, "u", input())).rejects.toMatchObject({
      code: "agent_usage_denied",
    });
  });
});

describe("AgentProfileService save (2)", () => {
  const input = (extra: object = {}): Record<string, unknown> => ({
    ...profileOf("new"),
    revision: undefined,
    configuration: undefined,
    purposes: ["chat", "agent"],
    ...extra,
  });

  it("refuses targets missing from the directory", async () => {
    const { service } = build();
    await expect(
      service.save(
        actor,
        null,
        input({ targets: [{ kind: "person", targetId: "ghost" }] }),
      ),
    ).rejects.toMatchObject({ code: "profile_target_invalid" });
    await expect(
      service.save(
        actor,
        null,
        input({
          targets: [
            { kind: "system", targetId: "any" },
            { kind: "person", targetId: "user" },
            { kind: "group", targetId: "g1" },
            { kind: "department", targetId: "d1" },
          ],
        }),
      ),
    ).resolves.toBeDefined();
  });
});

describe("AgentProfileService save configuration (1)", () => {
  const input = (extra: object = {}): Record<string, unknown> => ({
    ...profileOf("new"),
    revision: undefined,
    configuration: undefined,
    purposes: ["chat", "agent"],
    ...extra,
  });

  const configuration = (extra: object = {}): Record<string, unknown> => ({
    projectId: null,
    parameters: [],
    sharing: { targets: [] },
    run: "new",
    ...extra,
  });

  it("checks run options against the connection and the previous options", async () => {
    const { service, dependencies } = build();
    dependencies.profiles.list.mockResolvedValue([
      profileOf("a", { configuration: { run: "previous" } }),
    ]);
    await service.save(
      actor,
      "a",
      input({ revision: 3, configuration: configuration() }),
    );
    expect(mocks.requireRunOptions).toHaveBeenCalledWith(
      "codex_cli",
      "new",
      "previous",
    );
    dependencies.connections.find.mockResolvedValue(null);
    await service.save(actor, null, input({ configuration: configuration() }));
    expect(mocks.requireRunOptions).toHaveBeenCalledTimes(1);
  });

  it("refuses sharing targets missing from the directory", async () => {
    await expect(
      build().service.save(
        actor,
        null,
        input({
          configuration: configuration({
            sharing: { targets: [{ kind: "group", targetId: "ghost" }] },
          }),
        }),
      ),
    ).rejects.toMatchObject({ code: "profile_target_invalid" });
  });

  it("requires read access to the project", async () => {
    const content = { canReadProject: vi.fn().mockResolvedValue(true) };
    const withProject = input({
      configuration: configuration({ projectId: "p1" }),
    });
    await expect(
      build({ content }).service.save(actor, null, withProject),
    ).resolves.toBeDefined();
    content.canReadProject.mockResolvedValue(false);
    await expect(
      build({ content }).service.save(actor, null, withProject),
    ).rejects.toMatchObject({ code: "agent_usage_denied" });
    await expect(
      build().service.save(actor, null, withProject),
    ).rejects.toMatchObject({ code: "agent_usage_denied" });
  });

  it("resolves the references of parameter defaults", async () => {
    const tickets = { resolve: vi.fn() };
    const workspaces = { resolve: vi.fn() };
    const content = { wiki: vi.fn() };
    const parameters = [
      {},
      { defaultValue: { type: "text" } },
      { defaultValue: { type: "ticket", ticketId: "t1" } },
      { defaultValue: { type: "workspace", workspaceId: "w1" } },
      { defaultValue: { type: "wiki", pageId: "pg" } },
    ];
    await build({ tickets, workspaces, content }).service.save(
      actor,
      null,
      input({ configuration: configuration({ parameters }) }),
    );
    expect(tickets.resolve).toHaveBeenCalledWith("admin", "t1");
    expect(workspaces.resolve).toHaveBeenCalledWith("admin", "w1", null);
    expect(content.wiki).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "admin" }),
      "pg",
    );
  });
});

describe("AgentProfileService save configuration (2)", () => {
  const input = (extra: object = {}): Record<string, unknown> => ({
    ...profileOf("new"),
    revision: undefined,
    configuration: undefined,
    purposes: ["chat", "agent"],
    ...extra,
  });

  const configuration = (extra: object = {}): Record<string, unknown> => ({
    projectId: null,
    parameters: [],
    sharing: { targets: [] },
    run: "new",
    ...extra,
  });

  it("refuses references without their service", async () => {
    const save = (defaultValue: object): Promise<string> =>
      build().service.save(
        actor,
        null,
        input({
          configuration: configuration({ parameters: [{ defaultValue }] }),
        }),
      );
    await expect(save({ type: "ticket" })).rejects.toMatchObject({
      code: "parameter_ticket_unavailable",
    });
    await expect(save({ type: "workspace" })).rejects.toMatchObject({
      code: "parameter_reference_unavailable",
    });
    await expect(save({ type: "wiki" })).rejects.toMatchObject({
      code: "parameter_reference_unavailable",
    });
  });
});
