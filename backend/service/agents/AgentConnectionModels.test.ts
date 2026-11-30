import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  verified: vi.fn(),
  supports: vi.fn(),
}));
vi.mock("./AgentAssignmentResolution", () => ({
  resolveAgentAssignmentFor: mocks.resolve,
  requireVerifiedConnection: mocks.verified,
}));
vi.mock("@/definition/AgentModelCatalog", async (original) => {
  const actual = await original<Record<string, unknown>>();
  return { ...actual, supportsModelCatalog: mocks.supports };
});

import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { GLOBAL_CONNECTION_SCOPE } from "@/definition/AgentConnectionScope";

import {
  connectionCatalogStatuses,
  connectionModels,
  savedConnectionState,
} from "./AgentConnectionModels";

import type { AgentProviderId } from "@/definition/AgentConnection";
import type { AgentViewer } from "@/backend/auth/AgentProfilePolicy";
import type { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type {
  AgentCatalogModel,
  AgentModelCatalog,
} from "@/definition/AgentModelCatalog";
import type { AgentConnectionScope } from "@/definition/AgentConnectionScope";
import type { AccountAccess } from "@/definition/Authorization";

const actor: AccountAccess = {
  userId: "user",
  role: null,
  isAdmin: false,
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
const viewer: AgentViewer = { actor, groupIds: [] };

function connection(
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

function model(id: string, isFree = false): AgentCatalogModel {
  return {
    id,
    name: id,
    contextWindow: null,
    promptPrice: null,
    completionPrice: null,
    isFree,
    reasoning: "unknown",
    reasoningEfforts: [],
    defaultReasoningEffort: null,
  };
}

function catalog(
  models: readonly AgentCatalogModel[],
  errorCode: AgentModelCatalog["errorCode"] = null,
): AgentModelCatalog {
  return {
    models,
    intervalHours: 24,
    nextRefreshAt: null,
    attemptedAt: "2026-01-02T00:00:00Z",
    refreshedAt: null,
    errorCode,
  };
}

function repository(options: {
  readonly connections: readonly AgentConnectionRecord[];
  readonly catalogs?: Record<string, AgentModelCatalog>;
  readonly scope?: AgentConnectionScope | null;
}): AgentConnectionRepository {
  const scope =
    options.scope === undefined ? GLOBAL_CONNECTION_SCOPE : options.scope;
  return {
    list: async () => options.connections,
    find: async (id: string) =>
      options.connections.find((entry) => entry.id === id) ?? null,
    scopes: () => ({ find: async () => scope }),
    catalogs: () => ({
      find: async (id: string) => options.catalogs?.[id] ?? catalog([]),
    }),
  } as unknown as AgentConnectionRepository;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolve.mockResolvedValue(undefined);
  mocks.verified.mockResolvedValue(undefined);
  mocks.supports.mockImplementation(
    (provider: AgentProviderId) => provider !== "codex_cli",
  );
});

describe("connectionModels", () => {
  it("lists the models of an available connection", async () => {
    const choices = await connectionModels(
      repository({
        connections: [connection()],
        catalogs: { c1: catalog([model("m1"), model("m2")]) },
      }),
      viewer,
    );
    expect(choices.map((choice) => choice.model)).toEqual(["m1", "m2"]);
  });

  it("skips connections outside the scope, without models and unavailable ones", async () => {
    expect(
      await connectionModels(
        repository({ connections: [connection()], scope: null }),
        viewer,
      ),
    ).toEqual([]);
    expect(
      await connectionModels(
        repository({ connections: [connection()] }),
        viewer,
      ),
    ).toEqual([]);
    mocks.resolve.mockRejectedValueOnce(
      new AgentExecutionError("accessDenied"),
    );
    expect(
      await connectionModels(
        repository({
          connections: [connection()],
          catalogs: { c1: catalog([model("m1")]) },
        }),
        viewer,
      ),
    ).toEqual([]);
  });

  it("rethrows an unexpected failure", async () => {
    mocks.resolve.mockRejectedValueOnce(new Error("boom"));
    await expect(
      connectionModels(
        repository({
          connections: [connection()],
          catalogs: { c1: catalog([model("m1")]) },
        }),
        viewer,
      ),
    ).rejects.toThrow("boom");
  });

  it("offers the test model of a provider without a catalog, or nothing", async () => {
    const withModel = connection({
      provider: "codex_cli",
      testModel: "manual",
    });
    const choices = await connectionModels(
      repository({ connections: [withModel] }),
      viewer,
    );
    expect(choices.map((choice) => choice.model)).toEqual(["manual"]);
    expect(
      await connectionModels(
        repository({ connections: [connection({ provider: "codex_cli" })] }),
        viewer,
      ),
    ).toEqual([]);
  });

  it("filters the models of an OpenCode connection to those it offers", async () => {
    const choices = await connectionModels(
      repository({
        connections: [connection({ provider: "opencode" })],
        catalogs: {
          c1: catalog([model("opencode/free", true), model("opencode/paid")]),
        },
      }),
      viewer,
    );
    expect(choices.map((choice) => choice.model)).toEqual(["opencode/free"]);
  });
});

describe("connectionCatalogStatuses", () => {
  async function stateOf(
    entry: AgentModelCatalog,
    isVerified = true,
  ): Promise<string | undefined> {
    if (!isVerified)
      mocks.verified.mockRejectedValueOnce(
        new AgentExecutionError("accessDenied"),
      );
    const statuses = await connectionCatalogStatuses(
      repository({ connections: [connection()], catalogs: { c1: entry } }),
      viewer,
    );
    return statuses[0]?.state;
  }

  it("names the state of the stored catalog", async () => {
    expect(await stateOf(catalog([model("m")]), false)).toBe("unverified");
    expect(await stateOf(catalog([model("m")]))).toBe("loaded");
    expect(await stateOf(catalog([model("m")], "provider_bad_response"))).toBe(
      "failed",
    );
    expect(await stateOf(catalog([]))).toBe("empty");
    expect(await stateOf(catalog([], "catalog_incomplete"))).toBe("empty");
    expect(await stateOf(catalog([], "provider_bad_response"))).toBe("failed");
  });

  it("skips inactive and excluded connections and reports the provider group", async () => {
    expect(
      await connectionCatalogStatuses(
        repository({ connections: [connection({ isActive: false })] }),
        viewer,
      ),
    ).toEqual([]);
    expect(
      await connectionCatalogStatuses(
        repository({ connections: [connection()], scope: null }),
        viewer,
      ),
    ).toEqual([]);
    const [grouped] = await connectionCatalogStatuses(
      repository({
        connections: [
          connection({
            provider: "opencode",
            cliAccountLabel: "zai-coding-plan",
          }),
        ],
        catalogs: { c1: catalog([model("zai-coding-plan/x")]) },
      }),
      viewer,
    );
    expect(grouped).toMatchObject({ group: "zai_coding_plan", modelCount: 1 });
    const [plain] = await connectionCatalogStatuses(
      repository({ connections: [connection()] }),
      viewer,
    );
    expect(plain).not.toHaveProperty("group");
  });

  it("rethrows an unexpected verification failure", async () => {
    mocks.verified.mockRejectedValueOnce(new Error("boom"));
    await expect(
      connectionCatalogStatuses(
        repository({ connections: [connection()] }),
        viewer,
      ),
    ).rejects.toThrow("boom");
  });
});

describe("savedConnectionState", () => {
  it("separates missing, denied and available", async () => {
    const connections = [
      connection(),
      connection({ id: "off", isActive: false }),
    ];
    expect(
      await savedConnectionState(repository({ connections }), viewer, "none"),
    ).toBe("missing");
    expect(
      await savedConnectionState(repository({ connections }), viewer, "off"),
    ).toBe("missing");
    expect(
      await savedConnectionState(
        repository({ connections, scope: null }),
        viewer,
        "c1",
      ),
    ).toBe("denied");
    expect(
      await savedConnectionState(repository({ connections }), viewer, "c1"),
    ).toBe("available");
  });
});
