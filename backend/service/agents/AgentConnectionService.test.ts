import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError, AgentInUseError } from "@/backend/error/AgentErrors";
import { GLOBAL_CONNECTION_SCOPE } from "@/definition/AgentConnectionScope";

import { AgentConnectionService } from "./AgentConnectionService";

import type { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { InstanceSecretCipher } from "@/backend/security/InstanceSecretCipher";
import type { AgentConnectionInput } from "@/definition/AgentConnection";
import type { AgentModelCatalog } from "@/definition/AgentModelCatalog";
import type { AccountAccess } from "@/definition/Authorization";
import type { AgentOperationRegistry } from "./AgentOperationRegistry";

const admin: AccountAccess = {
  userId: "admin",
  role: null,
  isAdmin: true,
  isAgent: true,
  hasAgentAdministratorRights: true,
  mode: "role",
  firstName: "A",
  lastName: "B",
  isActive: true,
  departments: [],
  managedDepartments: [],
  allDepartments: false,
  allProjects: false,
  hasHadDepartment: false,
};
const person: AccountAccess = { ...admin, isAgent: false, isAdmin: false };

function record(
  overrides: Partial<AgentConnectionRecord> = {},
): AgentConnectionRecord {
  return {
    isActive: true,
    id: "c1",
    name: "Conn",
    provider: "openai",
    hasApiKey: true,
    testModel: null,
    reasoningEffort: null,
    cliLoggedInAt: null,
    cliAccountLabel: null,
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function catalogOf(
  models: readonly {
    id: string;
    isFree?: boolean;
    reasoning?: "levels" | "unknown";
    reasoningEfforts?: string[];
  }[],
): AgentModelCatalog {
  return {
    models: models.map((entry) => ({
      id: entry.id,
      name: entry.id,
      contextWindow: null,
      promptPrice: null,
      completionPrice: null,
      isFree: entry.isFree ?? false,
      reasoning: entry.reasoning ?? "unknown",
      reasoningEfforts: entry.reasoningEfforts ?? [],
      defaultReasoningEffort: null,
    })),
    intervalHours: 24,
    nextRefreshAt: null,
    attemptedAt: null,
    refreshedAt: null,
    errorCode: null,
  };
}

const state = {
  connections: [record()],
  count: 0,
  usages: [] as { id: string }[],
  catalog: catalogOf([]),
  failure: null as Error | null,
};

const repo = {
  list: vi.fn(async () => state.connections),
  find: vi.fn(
    async (id: string) =>
      state.connections.find((entry) => entry.id === id) ?? null,
  ),
  count: vi.fn(async () => state.count),
  insert: vi.fn(async (...call: unknown[]) => {
    if (state.failure) throw state.failure;
    return call.length;
  }),
  update: vi.fn(async (...call: unknown[]) => {
    if (state.failure) throw state.failure;
    return call.length;
  }),
  setActive: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
  usages: vi.fn(async () => state.usages),
  scopes: () => ({
    list: async () => new Map([["c1", GLOBAL_CONNECTION_SCOPE]]),
  }),
  checks: () => ({ find: async (...call: string[]) => call[1] }),
  catalogs: () => ({ find: async () => state.catalog }),
};
const cli = {
  describe: vi.fn(async () => ({ state: "cli" })),
  cleanup: vi.fn(async () => {}),
};

function service(): AgentConnectionService {
  return new AgentConnectionService({
    repository: repo as unknown as AgentConnectionRepository,
    cipher: {
      encrypt: (context: string, text: string) => `enc(${context}|${text})`,
    } as unknown as InstanceSecretCipher,
    operations: {
      run: async (...call: [string, string, () => Promise<void>]) => call[2](),
    } as unknown as AgentOperationRegistry,
    cli: cli as unknown as ConstructorParameters<
      typeof AgentConnectionService
    >[0]["cli"],
  });
}

function codeOf(error: unknown): string | undefined {
  return error instanceof AgentError ? error.code : undefined;
}

async function failureCode(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error: unknown) {
    return codeOf(error) ?? "other";
  }
  return "none";
}

function uniqueViolation(column: string): Error {
  return Object.assign(new Error("duplicate"), {
    code: "23505",
    detail: `Key (${column})=(x) already exists.`,
  });
}

function inserted(): Record<string, unknown> {
  const call = repo.insert.mock.calls.at(-1);
  return Object.assign({}, call?.[0]);
}

function updated(): Record<string, unknown> {
  const call = repo.update.mock.calls.at(-1);
  return Object.assign({}, call?.[1]);
}

beforeEach(() => {
  vi.clearAllMocks();
  state.connections = [record()];
  state.count = 0;
  state.usages = [];
  state.catalog = catalogOf([]);
  state.failure = null;
});

describe("list", () => {
  it("requires an administrator", async () => {
    await expect(service().list(person)).rejects.toThrow();
  });

  it("summarizes API and CLI connections", async () => {
    state.connections = [
      record(),
      record({ id: "c2", provider: "opencode", openRouterModelIds: undefined }),
      record({ id: "c3", provider: "codex_cli" }),
    ];
    const list = await service().list(admin);
    expect(list.map((entry) => entry.cli)).toEqual([
      null,
      { state: "cli" },
      { state: "cli" },
    ]);
    expect(list[0]).not.toHaveProperty("openRouterModelIds");
    expect(list[1]).toHaveProperty("openRouterModelIds", {});
    expect(list[0]?.scope).toBe(GLOBAL_CONNECTION_SCOPE);
    expect(list[1]?.scope).not.toBe(GLOBAL_CONNECTION_SCOPE);
    expect(list[0]?.checks).toEqual({ auth: "auth", model: "model" });
  });
});

describe("create", () => {
  const base: AgentConnectionInput = {
    name: "New",
    provider: "openai",
    apiKey: "key",
  };

  it("stores an API connection with an encrypted key and a global scope", async () => {
    const id = await service().create(admin, base);
    expect(inserted()).toMatchObject({
      id,
      name: "New",
      provider: "openai",
      scope: GLOBAL_CONNECTION_SCOPE,
      secretEncrypted: `enc(${id}|key)`,
      actorId: "admin",
    });
    expect(inserted()).not.toHaveProperty("openRouterModelIds");
  });

  it("stores provider specific mappings, the scope and a management key", async () => {
    await service().create(admin, {
      name: "Codex",
      provider: "codex_cli",
      codexPriceMappings: "model = openai/gpt",
      scope: {
        mode: "restricted",
        targets: [{ kind: "person", targetId: "p" }],
      },
    });
    expect(inserted()).toMatchObject({
      secretEncrypted: null,
      scope: { mode: "restricted" },
    });
    expect(inserted().codexPriceMappings).toBeDefined();
    await service().create(admin, {
      name: "Open",
      provider: "opencode",
      openRouterModelIds: { "a/m": "b/r" },
    });
    expect(inserted().openRouterModelIds).toEqual({ "a/m": "b/r" });
    await service().create(admin, {
      ...base,
      provider: "openrouter",
      openRouterManagementKey: "mgmt",
    });
    expect(inserted().openRouterManagementSecret).toMatch(
      /^enc\(openrouter-management:/u,
    );
  });
});

describe("create refusals", () => {
  const base: AgentConnectionInput = {
    name: "New",
    provider: "openai",
    apiKey: "key",
  };

  it("refuses invalid creations", async () => {
    const refusals: [AgentConnectionInput, string][] = [
      [{ ...base, provider: "nope" }, "provider_invalid"],
      [{ name: "New", provider: "openai" }, "api_key_required"],
      [{ ...base, reasoningEffort: "high" }, "reasoning_effort_unsupported"],
      [
        { name: "O", provider: "opencode", testModel: "a/m" },
        "opencode_model_not_offered",
      ],
      [{ ...base, openRouterManagementKey: "mgmt" }, "provider_invalid"],
      [
        { ...base, provider: "openrouter", openRouterManagementKey: "a b" },
        "api_key_invalid_format",
      ],
    ];
    for (const [input, code] of refusals)
      expect(await failureCode(service().create(admin, input))).toBe(code);
    state.count = 50;
    expect(await failureCode(service().create(admin, base))).toBe(
      "connection_limit_reached",
    );
    await expect(service().create(person, base)).rejects.toThrow();
  });

  it("accepts a cleared management key", async () => {
    await service().create(admin, {
      ...base,
      provider: "openrouter",
      openRouterManagementKey: null,
    });
    expect(inserted().openRouterManagementSecret).toBeNull();
    await service().create(admin, { ...base, openRouterManagementKey: "" });
    expect(inserted().openRouterManagementSecret).toBeUndefined();
  });

  it("reports a duplicate name and rethrows other failures", async () => {
    state.failure = uniqueViolation('lower("name")');
    expect(await failureCode(service().create(admin, base))).toBe("name_taken");
    state.failure = uniqueViolation("lower(name)");
    expect(await failureCode(service().create(admin, base))).toBe("name_taken");
    state.failure = new Error("other");
    expect(await failureCode(service().create(admin, base))).toBe("other");
  });
});

describe("update", () => {
  it("keeps a blank key and an absent scope", async () => {
    await service().update(admin, "c1", { name: "Renamed" });
    expect(updated()).toMatchObject({
      name: "Renamed",
      secretEncrypted: null,
      clearModel: false,
      actorId: "admin",
    });
    expect(updated()).not.toHaveProperty("scope");
    expect(updated()).not.toHaveProperty("openRouterModelIds");
  });

  it("passes a new key, scope, mappings and provider specific data", async () => {
    state.connections = [record({ provider: "codex_cli" })];
    await service().update(admin, "c1", {
      name: "N",
      provider: "codex_cli",
      codexPriceMappings: "m = openai/x",
      scope: GLOBAL_CONNECTION_SCOPE,
    });
    expect(updated()).toMatchObject({ scope: GLOBAL_CONNECTION_SCOPE });
    state.connections = [record({ provider: "opencode" })];
    await service().update(admin, "c1", {
      name: "N",
      openRouterModelIds: { "a/m": "b/r" },
    });
    expect(updated().openRouterModelIds).toEqual({ "a/m": "b/r" });
    state.connections = [record()];
    await service().update(admin, "c1", { name: "N", apiKey: "new" });
    expect(updated().secretEncrypted).toBe("enc(c1|new)");
  });

  it("refuses an unknown connection and a provider change", async () => {
    expect(
      await failureCode(service().update(admin, "none", { name: "N" })),
    ).toBe("connection_not_found");
    expect(
      await failureCode(
        service().update(admin, "c1", { name: "N", provider: "anthropic" }),
      ),
    ).toBe("provider_immutable");
    await expect(
      service().update(person, "c1", { name: "N" }),
    ).rejects.toThrow();
  });
});

describe("update model choice", () => {
  it("clears the model when the choice changes and checks the effort", async () => {
    state.catalog = catalogOf([
      { id: "m", reasoning: "levels", reasoningEfforts: ["high"] },
      { id: "plain" },
    ]);
    await service().update(admin, "c1", {
      name: "N",
      testModel: "m",
      reasoningEffort: "high",
    });
    expect(updated()).toMatchObject({ clearModel: true, testModel: "m" });
    expect(
      await failureCode(
        service().update(admin, "c1", {
          name: "N",
          testModel: "plain",
          reasoningEffort: "high",
        }),
      ),
    ).toBe("reasoning_effort_unsupported");
    expect(
      await failureCode(
        service().update(admin, "c1", {
          name: "N",
          testModel: "m",
          reasoningEffort: "low",
        }),
      ),
    ).toBe("reasoning_effort_unsupported");
    state.connections = [record({ testModel: "m", reasoningEffort: "high" })];
    await service().update(admin, "c1", {
      name: "N",
      testModel: "m",
      reasoningEffort: "high",
    });
    expect(updated()).toMatchObject({ clearModel: false });
  });

  it("clears the effort only without asking the catalog", async () => {
    state.connections = [record({ reasoningEffort: "high", testModel: "m" })];
    await service().update(admin, "c1", { name: "N", testModel: "m" });
    expect(updated()).toMatchObject({
      clearModel: true,
      reasoningEffort: null,
    });
  });

  it("accepts only offered models for an OpenCode connection", async () => {
    state.connections = [record({ provider: "opencode" })];
    state.catalog = catalogOf([
      { id: "opencode/free", isFree: true },
      { id: "opencode/paid" },
    ]);
    await service().update(admin, "c1", {
      name: "N",
      testModel: "opencode/free",
    });
    expect(updated()).toMatchObject({ testModel: "opencode/free" });
    for (const testModel of ["opencode/paid", "unknown/model"])
      expect(
        await failureCode(
          service().update(admin, "c1", { name: "N", testModel }),
        ),
      ).toBe("opencode_model_not_offered");
    await service().update(admin, "c1", { name: "N" });
    state.connections = [record({ provider: "opencode", testModel: "x/y" })];
    await service().update(admin, "c1", { name: "N" });
    expect(updated()).toMatchObject({ testModel: null });
  });

  it("reports a duplicate name", async () => {
    state.failure = uniqueViolation("lower(name)");
    expect(
      await failureCode(service().update(admin, "c1", { name: "N" })),
    ).toBe("name_taken");
  });
});

describe("setActive and remove", () => {
  it("switches a connection", async () => {
    await service().setActive(admin, "c1", false);
    expect(repo.setActive).toHaveBeenCalledWith("c1", false, "admin");
    expect(
      await failureCode(service().setActive(admin, "c1", "yes" as never)),
    ).toBe("profile_invalid");
    expect(await failureCode(service().setActive(admin, "none", true))).toBe(
      "connection_not_found",
    );
  });

  it("removes an API connection without CLI cleanup", async () => {
    await service().remove(admin, "c1");
    expect(repo.remove).toHaveBeenCalledWith("c1");
    expect(cli.cleanup).not.toHaveBeenCalled();
  });

  it("cleans a CLI connection before removing it", async () => {
    state.connections = [record({ provider: "codex_cli" })];
    await service().remove(admin, "c1");
    expect(cli.cleanup).toHaveBeenCalled();
  });

  it("refuses a connection in use", async () => {
    state.usages = [{ id: "u" }];
    try {
      await service().remove(admin, "c1");
      expect.unreachable();
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(AgentInUseError);
    }
    expect(repo.remove).not.toHaveBeenCalled();
  });
});
