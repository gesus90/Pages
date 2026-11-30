import { describe, expect, it, vi } from "vitest";

import { LOCAL_RUNNER_CONNECTION_ID } from "@/backend/service/runner/LocalRunnerIdentity";

import { AgentPlanRemoteSources } from "./AgentPlanRemoteSources";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

vi.mock("./AgentPlanRemoteCatalog", () => ({
  remoteCliModels: vi.fn(() => [{ id: "cli" }]),
  remoteAccountModels: vi.fn(() => [{ id: "account" }]),
  remoteOpenRouterModels: vi.fn(() => [{ id: "openrouter" }]),
}));

function targetOf(overrides: object = {}): object {
  return {
    workspaceId: "ws",
    connectionId: "conn",
    connectionName: "Conn",
    workspaceName: "Work",
    ...overrides,
  };
}

function setup(
  options: {
    readonly targets?: object[];
    readonly choices?: object[];
    readonly availability?: string | null;
    readonly catalog?: object | null;
    readonly provider?: () => Promise<object>;
    readonly isAccountSupported?: boolean;
  } = {},
): { readonly sources: AgentPlanRemoteSources } {
  const {
    targets = [targetOf()],
    choices = [{ workspaceId: "ws", isUsable: true }],
    availability = null,
    catalog = {
      interpreters: [
        { id: "p1", name: "Python", version: "3" },
        { id: "p2", name: "Node", version: "20" },
      ],
      removedInterpreterIds: ["p2"],
      tools: ["tool"],
      accounts: ["acc"],
      areToolsComplete: true,
      checkedAt: "now",
    },
    provider = async () => ({
      operation: "catalog",
      freeModels: [{ id: "m1" }],
      syncedAt: "rev",
    }),
    isAccountSupported = true,
  } = options;
  const runners = {
    availability: vi.fn(async () => availability),
    catalog: vi.fn(async () => catalog),
    supportsPagesAccess: vi.fn(() => true),
    supportsOpenCode: vi.fn(() => true),
    supportsExactResultPayload: vi.fn(() => true),
    supportsBrowser: vi.fn(() => true),
    supportsAgentAccounts: vi.fn(() => isAccountSupported),
  };
  const sources = new AgentPlanRemoteSources({
    runners: runners as never,
    provider: double({ catalog: vi.fn(provider) }),
    targets: double({
      list: vi.fn(async () => targets),
      choices: vi.fn(async () => choices),
    }),
  });
  return { sources };
}

describe("AgentPlanRemoteSources", () => {
  it("reads models, interpreters and the status of a usable target", async () => {
    const { sources } = setup();
    const result = await sources.read("user", "project");
    expect(result.models.map((model) => model.id)).toEqual([
      "cli",
      "account",
      "openrouter",
    ]);
    expect(result.interpreters).toMatchObject([
      {
        id: "ws-p1",
        name: "Conn / Work / Python",
        status: "ok",
        error: null,
        remoteState: "current",
      },
      {
        id: "ws-p2",
        status: "error",
        error: "missing",
        remoteState: "removed",
      },
    ]);
    expect(result.statuses).toMatchObject([
      {
        workspaceId: "ws",
        problem: null,
        hasModelCatalog: true,
        modelIds: ["m1"],
        catalogRevision: "rev",
        isToolCatalogCurrent: true,
        interpreterIds: ["ws-p1"],
        removedInterpreterIds: ["ws-p2"],
        accounts: ["acc"],
      },
    ]);
  });

  it("skips the local runner unless selected", async () => {
    const targets = [
      targetOf({
        workspaceId: "local",
        connectionId: LOCAL_RUNNER_CONNECTION_ID,
      }),
      targetOf({ workspaceId: "other" }),
    ];
    const all = await setup({ targets, choices: [] }).sources.read("u", "p");
    expect(all.statuses.map((status) => status.workspaceId)).toEqual(["other"]);
    expect(all.statuses[0].problem).toBe("remoteWorkspace");
    const selected = await setup({ targets }).sources.read("u", "p", ["local"]);
    expect(selected.statuses[0].workspaceId).toBe("local");
    expect(selected.statuses[0].problem).toBeNull();
  });
});

describe("AgentPlanRemoteSources problems and fallbacks", () => {
  it("marks an unusable workspace without choice as a problem", async () => {
    const { sources } = setup({
      choices: [{ workspaceId: "ws", isUsable: false }],
    });
    const result = await sources.read("u", "p");
    expect(result.models).toEqual([]);
    expect(result.interpreters[0]).toMatchObject({
      status: "unchecked",
      remoteState: "unreachable",
    });
    expect(result.statuses[0].problem).toBe("remoteWorkspace");
  });

  it.each([
    ["remoteRunnerUpdate", "incompatible"],
    ["remoteCatalogStale", "stale"],
  ])("maps the availability problem %s", async (availability, state) => {
    const result = await setup({ availability }).sources.read("u", "p");
    expect(result.interpreters[0].remoteState).toBe(state);
  });

  it("tolerates a missing catalog and unsupported accounts", async () => {
    const result = await setup({
      catalog: null,
      isAccountSupported: false,
    }).sources.read("u", "p");
    expect(result.interpreters).toEqual([]);
    expect(result.statuses[0]).toMatchObject({
      tools: [],
      accounts: [],
      hasAgentAccounts: false,
      isToolCatalogCurrent: false,
    });
  });

  it("tolerates a catalog without optional parts", async () => {
    const result = await setup({
      catalog: { areToolsComplete: false },
    }).sources.read("u", "p");
    expect(result.statuses[0].accounts).toBeUndefined();
  });

  it("keeps the base status when the provider catalog is not a catalog", async () => {
    const result = await setup({
      provider: async () => ({ operation: "other" }),
    }).sources.read("u", "p");
    expect(result.statuses[0].hasModelCatalog).toBe(false);
    expect(result.models.map((model) => model.id)).toEqual(["cli", "account"]);
  });

  it("keeps the base status when the provider catalog fails", async () => {
    const result = await setup({
      provider: async () => Promise.reject(new Error("x")),
    }).sources.read("u", "p");
    expect(result.statuses[0].hasModelCatalog).toBe(false);
  });

  it("reports an empty free model list", async () => {
    const result = await setup({
      provider: async () => ({
        operation: "catalog",
        freeModels: [],
        syncedAt: "rev",
      }),
    }).sources.read("u", "p");
    expect(result.statuses[0].hasModelCatalog).toBe(false);
  });
});
