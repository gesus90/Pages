import { beforeEach, describe, expect, it, vi } from "vitest";

import { AGENT_SIMULATION_CONNECTIONS } from "@/definition/AgentSimulation";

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
describe("AgentProfileService reads", () => {
  it("lists administered profiles and the agents of users", async () => {
    const { service, dependencies } = build();
    dependencies.profiles.list.mockResolvedValue([
      profileOf("a"),
      profileOf("b", { ownerId: "user" }),
    ]);
    expect((await service.list(actor)).map((p) => p.id)).toEqual(["a"]);
    expect([...(await service.userAgentIds(actor))]).toEqual(["b"]);
  });

  it("refuses an inactive or unknown actor", async () => {
    const { service } = build();
    await expect(service.list(loose({ userId: "off" }))).rejects.toMatchObject({
      code: "accessDenied",
    });
    await expect(
      service.list(loose({ userId: "nobody" })),
    ).rejects.toBeDefined();
  });

  it("delegates the availability reads", async () => {
    const { service } = build();
    mocks.availability.inspect.mockResolvedValue("inspected");
    mocks.availability.catalog.mockResolvedValue("catalog");
    mocks.availability.models.mockResolvedValue("models");
    mocks.availability.isVisible.mockResolvedValue(true);
    mocks.availability.resolve.mockResolvedValue({
      assignment: "assignment",
    });
    expect(await service.inspect(actor)).toBe("inspected");
    expect(await service.catalog("u")).toBe("catalog");
    expect(await service.catalog("u", "p")).toBe("catalog");
    expect(await service.planModels("u")).toBe("models");
    expect(await service.planModels("u", "p")).toBe("models");
    expect(await service.isVisible("u", "a")).toBe(true);
    expect(await service.resolveDefinition("u", loose({}))).toEqual({
      assignment: "assignment",
    });
  });

  it("filters the list by connection provider and availability", async () => {
    const { service, dependencies } = build();
    dependencies.profiles.list.mockResolvedValue([
      profileOf("a"),
      profileOf("b"),
    ]);
    mocks.availability.inspect.mockResolvedValue({ a: "x" });
    dependencies.connections.find
      .mockResolvedValueOnce({ provider: "p" })
      .mockResolvedValueOnce(null);
    mocks.matches.mockImplementation(
      (profile: { id: string }) => profile.id === "a",
    );
    const result = await service.filteredList(actor, loose({}));
    expect(result.profiles.map((profile) => profile.id)).toEqual(["a"]);
    expect(mocks.matches).toHaveBeenLastCalledWith(expect.anything(), {
      filters: {},
      provider: undefined,
      availability: undefined,
    });
  });

  it("lists the project choices of the administrator", async () => {
    const content = { projectChoices: vi.fn().mockResolvedValue(["p"]) };
    expect(await build({ content }).service.projects(actor)).toEqual(["p"]);
    expect(await build().service.projects(actor)).toEqual([]);
  });

  it("reports usages", async () => {
    expect(await build().service.usages(actor, "a")).toEqual(["usage"]);
  });

  it("names the persons, groups and departments of the directory", async () => {
    const { service, dependencies } = build();
    dependencies.authorization.snapshot.mockResolvedValue({
      accounts: [
        account("admin"),
        { userId: "bare", isActive: true, firstName: "", lastName: "" },
      ],
      departments: ["dept"],
    });
    expect(await service.directory(actor)).toEqual({
      persons: [
        { id: "admin", name: "A B" },
        { id: "bare", name: "bare" },
      ],
      groups: [{ id: "g1", name: "Group" }],
      departments: ["dept"],
    });
  });
});

describe("AgentProfileService requireConnection", () => {
  it("lets simulated connections pass", async () => {
    const { service } = build();
    await service.requireConnection("user", AGENT_SIMULATION_CONNECTIONS.local);
    expect(mocks.canUseConnection).not.toHaveBeenCalled();
  });

  it("checks the access to a real connection", async () => {
    const { service } = build();
    mocks.canUseConnection.mockResolvedValueOnce(true);
    await expect(
      service.requireConnection("user", "c1"),
    ).resolves.toBeUndefined();
    mocks.canUseConnection.mockResolvedValueOnce(false);
    await expect(service.requireConnection("user", "c1")).rejects.toMatchObject(
      { code: "accessDenied" },
    );
  });
});

describe("AgentProfileService remove", () => {
  it("removes a profile with its references", async () => {
    const { service, dependencies } = build();
    dependencies.profiles.list.mockResolvedValue([profileOf("a")]);
    await service.remove(actor, "a");
    expect(dependencies.profiles.removeWithReferences).toHaveBeenCalledWith(
      "a",
    );
  });

  it("removes through the definition files when present", async () => {
    const files = { removeWithReferences: vi.fn() };
    const { service, dependencies } = build({ files });
    dependencies.profiles.list.mockResolvedValue([profileOf("a")]);
    await service.remove(actor, "a");
    expect(files.removeWithReferences).toHaveBeenCalledWith(
      "a",
      dependencies.profiles,
    );
  });

  it("refuses unknown and user-owned profiles", async () => {
    const { service, dependencies } = build();
    dependencies.profiles.list.mockResolvedValue([
      profileOf("u", { ownerId: "user" }),
    ]);
    await expect(service.remove(actor, "x")).rejects.toMatchObject({
      code: "profile_not_found",
    });
    await expect(service.remove(actor, "u")).rejects.toMatchObject({
      code: "agent_usage_denied",
    });
  });
});

describe("AgentProfileService choices", () => {
  it("offers the usable agents of the catalog", async () => {
    const { service } = build();
    mocks.availability.catalog.mockResolvedValue([
      {
        id: "a",
        name: "A",
        model: "m",
        reasoningEffort: "low",
        availability: { isUsable: true },
      },
      { id: "b", availability: { isUsable: false } },
    ]);
    expect(await service.choices("user", "agent")).toEqual([
      { id: "a", name: "A", model: "m", reasoningEffort: "low" },
    ]);
  });

  it("rejects an invalid purpose", async () => {
    await expect(
      build().service.choices("user", "other"),
    ).rejects.toMatchObject({ code: "invalidInput" });
  });

  it("offers active, resolvable chat profiles", async () => {
    const { service, dependencies } = build();
    dependencies.profiles.list.mockResolvedValue([
      profileOf("ok"),
      profileOf("inactive", { isActive: false }),
      profileOf("blocked"),
      profileOf("broken"),
      profileOf("unassigned", { priority: 0 }),
      profileOf("project", { configuration: { projectId: "p" } }),
      profileOf("agent-only", { purposes: ["agent"] }),
    ]);
    const { AgentExecutionError } =
      await import("@/backend/error/AgentExecutionErrors");
    mocks.resolveAssignmentFor.mockImplementation(
      async (
        connections: unknown,
        viewer: unknown,
        profile: { id: string },
      ) => {
        if (profile.id === "blocked")
          throw new AgentExecutionError("accessDenied");
        if (profile.id === "broken") throw new Error("boom");
      },
    );
    await expect(service.choices("user", "chat")).rejects.toThrow("boom");
    dependencies.profiles.list.mockResolvedValue([
      profileOf("ok"),
      profileOf("inactive", { isActive: false }),
      profileOf("blocked"),
    ]);
    expect(await service.choices("user", "chat")).toEqual([
      { id: "ok", name: "Profile ok", model: "m", reasoningEffort: "high" },
    ]);
  });
});

describe("AgentProfileService resolve", () => {
  it("uses the Pica settings for chat when configured", async () => {
    const pica = { resolve: vi.fn().mockResolvedValue("pica") };
    expect(await build({ pica }).service.resolve("user", "chat")).toBe("pica");
  });

  it("resolves an agent definition by ID", async () => {
    const { service } = build();
    await expect(service.resolve("user", "agent")).rejects.toMatchObject({
      code: "profileSelectionRequired",
    });
    mocks.availability.resolve.mockResolvedValue({ assignment: "assigned" });
    expect(await service.resolve("user", "agent", "a")).toBe("assigned");
  });

  it("resolves an explicit chat profile with its run options", async () => {
    const { service, dependencies } = build();
    dependencies.profiles.list.mockResolvedValue([
      profileOf("a", { configuration: { run: "options" } }),
      profileOf("plain"),
      profileOf("off", { isActive: false }),
    ]);
    mocks.resolveAssignmentFor.mockResolvedValue({ model: "m" });
    expect(await service.resolve("user", "chat", "a")).toEqual({
      model: "m",
      run: "options",
    });
    expect(await service.resolve("user", "chat", "plain")).toEqual({
      model: "m",
    });
    await expect(service.resolve("user", "chat", "off")).rejects.toMatchObject({
      code: "accessDenied",
    });
    await expect(
      service.resolve("user", "chat", "ghost"),
    ).rejects.toMatchObject({
      code: "accessDenied",
    });
  });

  it("picks the only assigned chat profile", async () => {
    const { service, dependencies } = build();
    dependencies.profiles.list.mockResolvedValue([profileOf("only")]);
    mocks.resolveAssignmentFor.mockResolvedValue({ model: "m" });
    expect(await service.resolve("user", "chat")).toEqual({ model: "m" });
  });

  it("refuses no or several assigned profiles and keeps the highest priority", async () => {
    const { service, dependencies } = build();
    dependencies.profiles.list.mockResolvedValue([]);
    await expect(service.resolve("user", "chat")).rejects.toMatchObject({
      code: "roleMissing",
    });
    dependencies.profiles.list.mockResolvedValue([
      profileOf("a"),
      profileOf("b"),
    ]);
    await expect(service.resolve("user", "chat")).rejects.toMatchObject({
      code: "profileSelectionRequired",
    });
    dependencies.profiles.list.mockResolvedValue([
      profileOf("a", { priority: 1 }),
      profileOf("b", { priority: 2 }),
    ]);
    mocks.resolveAssignmentFor.mockResolvedValue({ model: "m" });
    await service.resolve("user", "chat");
    expect(mocks.resolveAssignmentFor).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ id: "b" }),
    );
  });

  it("includes project profiles for the agent purpose only", async () => {
    const { service, dependencies } = build();
    dependencies.profiles.list.mockResolvedValue([
      profileOf("p", {
        purposes: ["chat", "agent"],
        configuration: { projectId: "p1" },
      }),
    ]);
    mocks.resolveAssignmentFor.mockResolvedValue({ model: "m" });
    await expect(service.resolve("user", "chat")).rejects.toMatchObject({
      code: "roleMissing",
    });
  });
});
