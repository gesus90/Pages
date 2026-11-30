import { beforeEach, describe, expect, it, vi } from "vitest";

import { emptyAgentConfiguration } from "@/definition/AgentConfiguration";

import { PageAgentService } from "./PageAgentService";

import type { AgentConfiguration } from "@/definition/AgentConfiguration";
import type {
  AgentProfileTarget as AgentTarget,
  AgentProfile,
} from "@/definition/AgentProfile";
import type { AgentDefinitionFiles } from "./AgentDefinitionFiles";
import type {
  AgentProfileService,
  ProfileDependencies,
} from "./AgentProfileService";

const mocks = vi.hoisted(() => ({
  issues: vi.fn((): readonly string[] => []),
  runOptions: vi.fn(),
  resolveModel: vi.fn(),
  pageModels: vi.fn(),
  connectionModels: vi.fn(),
  statuses: vi.fn(),
  savedState: vi.fn(),
}));

vi.mock("@/definition/AgentParameters", () => ({
  agentParameterIssues: mocks.issues,
}));
vi.mock("@/backend/agents/AgentConfigurationInput", () => ({
  readAgentConfiguration: (value: unknown) => value,
}));
vi.mock("./AgentProfileValidation", () => ({
  requireAllowedRunOptions: mocks.runOptions,
}));
vi.mock("./PageAgentModels", () => ({
  pageAgentModels: mocks.pageModels,
  resolvePageAgentModel: mocks.resolveModel,
}));
vi.mock("./AgentConnectionModels", () => ({
  connectionModels: mocks.connectionModels,
  connectionCatalogStatuses: mocks.statuses,
  savedConnectionState: mocks.savedState,
}));

function account(userId: string, isActive: boolean): unknown {
  return {
    userId,
    role: null,
    isAdmin: true,
    mode: "admin",
    firstName: "A",
    lastName: "B",
    isActive,
    departments: [],
    managedDepartments: [],
    allDepartments: true,
    allProjects: true,
    hasHadDepartment: false,
  };
}

function configuration(
  overrides: Partial<AgentConfiguration> = {},
): AgentConfiguration {
  return { ...emptyAgentConfiguration(), ...overrides };
}

function profile(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    id: "p1",
    name: "P",
    ownerId: "u1",
    modelProfileId: "m1",
    connectionId: "c1",
    model: "mod",
    reasoningEffort: null,
    isActive: true,
    purposes: ["agent"],
    targets: [],
    configuration: configuration(),
    revision: 2,
    ...overrides,
  };
}

function modelSource(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return profile({
    id: "m1",
    ownerId: undefined,
    configuration: undefined,
    revision: 1,
    ...overrides,
  });
}

interface Fixture {
  readonly service: PageAgentService;
  stored: AgentProfile[];
  readonly dependencies: Record<string, unknown>;
  readonly files: {
    save: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
  };
  readonly profiles: {
    catalog: ReturnType<typeof vi.fn>;
    isVisible: ReturnType<typeof vi.fn>;
  };
}

function build(extra: Record<string, unknown> = {}): Fixture {
  const fixture: Fixture = {
    stored: [],
    files: { save: vi.fn(), remove: vi.fn() },
    profiles: { catalog: vi.fn(async () => []), isVisible: vi.fn() },
    dependencies: {},
    service: undefined as never,
  };
  Object.assign(fixture.dependencies, {
    profiles: { list: async () => fixture.stored },
    connections: { id: "connections" },
    authorization: {
      snapshot: async () => ({
        accounts: [account("u1", true), account("off", false)],
        departments: [{ id: "d1", name: "D" }],
      }),
    },
    groups: {
      findAll: async () => [{ id: "g1", name: "G" }],
      findIdsByMember: async () => ["g1"],
    },
    ...extra,
  });
  const service = new PageAgentService(
    fixture.dependencies as unknown as ProfileDependencies,
    fixture.profiles as unknown as AgentProfileService,
    fixture.files as unknown as AgentDefinitionFiles,
  );
  return Object.assign(fixture, { service });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.issues.mockReturnValue([]);
  mocks.resolveModel.mockResolvedValue({
    assignment: { connection: { provider: "codex_cli" } },
  });
  mocks.pageModels.mockResolvedValue([]);
});

describe("PageAgentService reads", () => {
  it("builds the page and the visible agents", async () => {
    const f = build();
    const shared = profile({
      configuration: configuration({
        sharing: {
          isGlobal: false,
          targets: [
            { kind: "group", targetId: "g1" },
            { kind: "department", targetId: "d1" },
            { kind: "group", targetId: "gone" },
          ],
        },
      }),
    });
    f.stored = [
      shared,
      profile({ id: "noowner", ownerId: undefined }),
      profile({ id: "noconfig", configuration: undefined }),
      profile({ id: "nochoice", modelProfileId: undefined }),
    ];
    f.profiles.catalog.mockResolvedValue([
      { id: "p1", availability: { isUsable: true }, provider: "codex_cli" },
      { id: "noowner" },
      { id: "noconfig" },
    ]);
    const page = await f.service.page("u1");
    expect(page.isAdministrator).toBe(true);
    expect(page.workspaces).toEqual([]);
    expect(page.agents).toHaveLength(1);
    expect(page.agents[0]).toMatchObject({
      hasDeletedTargets: true,
      canEdit: true,
    });
    const visible = await f.service.visibleAgents("u1");
    expect(visible.directory.groups).toEqual([{ id: "g1", name: "G" }]);
  });

  it("uses workspace choices and marks foreign agents read-only", async () => {
    const f = build({
      workspaces: { choices: async () => [{ id: "w" }] },
    });
    f.stored = [profile({ ownerId: "other", modelProfileId: undefined })];
    f.profiles.catalog.mockResolvedValue([{ id: "p1" }]);
    const page = await f.service.page("u1");
    expect(page.workspaces).toEqual([{ id: "w" }]);
    expect(page.agents[0]).toMatchObject({
      canEdit: false,
      modelProfileId: "",
    });
  });

  it("rejects an inactive or unknown account", async () => {
    const f = build();
    await expect(f.service.page("off")).rejects.toMatchObject({
      code: "accessDenied",
    });
    await expect(f.service.models("nobody")).rejects.toMatchObject({
      code: "accessDenied",
    });
  });

  it("lists models and catalog statuses", async () => {
    const f = build();
    mocks.connectionModels.mockResolvedValue(["m"]);
    expect(await f.service.models("u1")).toEqual(["m"]);
    mocks.statuses.mockResolvedValue(["s"]);
    mocks.savedState.mockResolvedValue("saved");
    expect(await f.service.catalogStatuses("u1", null)).toEqual({
      connections: ["s"],
      canReload: true,
      savedConnection: null,
    });
    expect(await f.service.catalogStatuses("u1", "c1")).toMatchObject({
      savedConnection: "saved",
    });
  });

  it("supplies ticket choices only with a ticket service", async () => {
    const f = build();
    await expect(f.service.ticketChoices("u1")).rejects.toMatchObject({
      code: "parameter_ticket_unavailable",
    });
    const g = build({ tickets: { choices: async () => ["t"] } });
    expect(await g.service.ticketChoices("u1")).toEqual(["t"]);
  });

  it("checks visibility", async () => {
    const f = build();
    f.profiles.isVisible
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await expect(f.service.requireVisible("u1", "p1")).resolves.toBeUndefined();
    await expect(f.service.requireVisible("u1", "p1")).rejects.toMatchObject({
      code: "agent_usage_denied",
    });
  });
});

describe("PageAgentService remove", () => {
  it("removes an owned agent", async () => {
    const f = build();
    f.stored = [profile()];
    await f.service.remove("u1", "p1");
    await f.service.remove("u1", "p1", { expectedRevision: 2 });
    expect(f.files.remove).toHaveBeenCalledTimes(2);
  });

  it("refuses a foreign or missing agent and a stale revision", async () => {
    const f = build();
    f.stored = [profile({ ownerId: "other" })];
    await expect(f.service.remove("u1", "p1")).rejects.toMatchObject({
      code: "agent_usage_denied",
    });
    await expect(f.service.remove("u1", "zz")).rejects.toMatchObject({
      code: "agent_usage_denied",
    });
    f.stored = [profile()];
    await expect(
      f.service.remove("u1", "p1", { expectedRevision: 9 }),
    ).rejects.toMatchObject({ code: "profile_conflict" });
  });
});

describe("PageAgentService clone", () => {
  const source = { id: "p1", expectedRevision: 2 };

  function cloneFixture(): Fixture {
    const f = build();
    f.stored = [profile(), modelSource()];
    return f;
  }

  it("clones into a new agent", async () => {
    const f = cloneFixture();
    const input = {
      name: "N",
      modelProfileId: "m1",
      reasoningEffort: null,
      configuration: configuration(),
    };
    expect(typeof (await f.service.clone("u1", source, input))).toBe("string");
    f.stored = [profile({ model: "other" }), modelSource()];
    await f.service.clone("u1", { ...source, preserveModel: false }, input);
    expect(f.files.save).toHaveBeenCalledTimes(2);
  });

  it("refuses a missing, ownerless or unshared source", async () => {
    const f = cloneFixture();
    await expect(
      f.service.clone("u1", { id: "zz", expectedRevision: 1 }, {}),
    ).rejects.toMatchObject({ code: "profile_not_found" });
    f.stored = [profile({ ownerId: undefined })];
    await expect(f.service.clone("u1", source, {})).rejects.toMatchObject({
      code: "profile_not_found",
    });
    f.stored = [profile({ ownerId: "other" })];
    await expect(f.service.clone("u1", source, {})).rejects.toMatchObject({
      code: "profile_not_found",
    });
  });

  it("refuses a stale revision, treating none as 1", async () => {
    const f = cloneFixture();
    await expect(
      f.service.clone("u1", { ...source, expectedRevision: 5 }, {}),
    ).rejects.toMatchObject({ code: "profile_conflict" });
    f.stored = [profile({ revision: undefined }), modelSource()];
    await expect(f.service.clone("u1", source, {})).rejects.toMatchObject({
      code: "profile_conflict",
    });
  });

  it("refuses a pinned model that changed", async () => {
    const f = cloneFixture();
    for (const stored of [
      [profile()],
      [profile(), modelSource({ connectionId: "c2" })],
      [profile(), modelSource({ model: "x" })],
    ]) {
      f.stored = stored;
      await expect(f.service.clone("u1", source, {})).rejects.toMatchObject({
        code: "agent_usage_denied",
      });
    }
  });
});

function definition(overrides: Record<string, unknown> = {}): unknown {
  return {
    name: " N ",
    modelProfileId: "m1",
    reasoningEffort: null,
    configuration: configuration(),
    ...overrides,
  };
}

function saveFixture(extra: Record<string, unknown> = {}): Fixture {
  const f = build(extra);
  f.stored = [modelSource(), profile()];
  return f;
}

describe("PageAgentService save", () => {
  it("creates a new agent and updates an existing one", async () => {
    const f = saveFixture();
    const created = await f.service.save("u1", null, definition());
    expect(f.files.save.mock.calls[0]?.[0]).toMatchObject({
      id: created,
      name: "N",
      revision: undefined,
      configuration: { scope: "person", accessMode: "shared" },
    });
    const updated = await f.service.save(
      "u1",
      "p1",
      definition({ revision: 2, reasoningEffort: "high" }),
    );
    expect(updated).toBe("p1");
    expect(f.files.save.mock.calls[1]?.[0]).toMatchObject({ revision: 2 });
  });

  it("refuses ownership, conflict and shape violations", async () => {
    const f = saveFixture();
    await expect(
      f.service.save("u1", "zz", definition()),
    ).rejects.toMatchObject({
      code: "agent_usage_denied",
    });
    await expect(
      f.service.save("u1", "p1", definition({ revision: 9 })),
    ).rejects.toMatchObject({ code: "profile_conflict" });
    await expect(
      f.service.save("u1", null, definition({ modelProfileId: 4 })),
    ).rejects.toMatchObject({ code: "profile_invalid" });
    await expect(f.service.save("u1", null, "text")).rejects.toMatchObject({
      code: "profile_invalid",
    });
  });

  it("limits the agents of one owner", async () => {
    const f = saveFixture();
    f.stored = [
      modelSource(),
      ...Array.from({ length: 100 }, (_, index) =>
        profile({ id: `x${index}` }),
      ),
    ];
    await expect(
      f.service.save("u1", null, definition()),
    ).rejects.toMatchObject({
      code: "profile_limit_reached",
    });
  });

  it("validates name, reasoning effort and model", async () => {
    const f = saveFixture();
    for (const name of [4, "  ", "x".repeat(201)])
      await expect(
        f.service.save("u1", null, definition({ name })),
      ).rejects.toMatchObject({ code: "profile_invalid" });
    await expect(
      f.service.save("u1", null, definition({ reasoningEffort: 3 })),
    ).rejects.toMatchObject({ code: "profile_invalid" });
    await expect(
      f.service.save("u1", null, definition({ modelProfileId: "none" })),
    ).rejects.toMatchObject({ code: "agent_usage_denied" });
  });
});

describe("PageAgentService save validation", () => {
  it("validates the configuration and its sharing targets", async () => {
    const f = saveFixture();
    const save = (value: AgentConfiguration): Promise<string> =>
      f.service.save("u1", null, definition({ configuration: value }));
    await expect(
      save(configuration({ projectId: "pr" })),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    mocks.issues.mockReturnValueOnce(["bad"]);
    await expect(save(configuration())).rejects.toMatchObject({
      code: "configuration_invalid",
    });
    const sharing = (kind: string, targetId: string): AgentConfiguration =>
      configuration({
        sharing: { isGlobal: false, targets: targets(kind, targetId) },
      });
    await expect(save(sharing("person", "u1"))).rejects.toMatchObject({
      code: "profile_target_invalid",
    });
    await expect(save(sharing("group", "none"))).rejects.toMatchObject({
      code: "profile_target_invalid",
    });
    await expect(save(sharing("department", "none"))).rejects.toMatchObject({
      code: "profile_target_invalid",
    });
    await expect(save(sharing("group", "g1"))).resolves.toBeTypeOf("string");
    await expect(save(sharing("department", "d1"))).resolves.toBeTypeOf(
      "string",
    );
  });

  it("rejects credentials in text", async () => {
    const f = saveFixture();
    await expect(
      f.service.save(
        "u1",
        null,
        definition({
          configuration: configuration({
            markdown: "token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789",
          }),
        }),
      ),
    ).rejects.toBeInstanceOf(Error);
  });
});

function withReference(value: unknown): AgentConfiguration {
  return configuration({
    parameters: parameters([
      { name: "p", label: "p", type: "text", defaultValue: value },
    ]),
  });
}

function parameters(value: unknown): AgentConfiguration["parameters"] {
  return JSON.parse(JSON.stringify(value));
}

function targets(kind: string, targetId: string): AgentTarget[] {
  return JSON.parse(JSON.stringify([{ kind, targetId }]));
}

describe("PageAgentService references", () => {
  const references = [
    {
      value: { type: "workspace", workspaceId: "w" },
      key: "workspaces",
      method: "resolve",
      code: "parameter_reference_unavailable",
    },
    {
      value: { type: "wiki", pageId: "pg" },
      key: "content",
      method: "wiki",
      code: "parameter_reference_unavailable",
    },
    {
      value: { type: "ticket", ticketId: "t" },
      key: "tickets",
      method: "resolve",
      code: "parameter_ticket_unavailable",
    },
  ];

  it.each(references)(
    "requires the service for %j",
    async ({ value, code }) => {
      const f = saveFixture();
      await expect(
        f.service.save(
          "u1",
          null,
          definition({ configuration: withReference(value) }),
        ),
      ).rejects.toMatchObject({ code });
    },
  );

  it.each(references)("resolves $key", async ({ value, key, method }) => {
    const call = vi.fn();
    const f = saveFixture({ [key]: { [method]: call } });
    await f.service.save(
      "u1",
      null,
      definition({ configuration: withReference(value) }),
    );
    expect(call).toHaveBeenCalledOnce();
  });

  it("skips parameters without a reference", async () => {
    const f = saveFixture();
    for (const value of [null, { type: "text", value: "x" }])
      await f.service.save(
        "u1",
        null,
        definition({ configuration: withReference(value) }),
      );
    expect(f.files.save).toHaveBeenCalledTimes(2);
  });
});
