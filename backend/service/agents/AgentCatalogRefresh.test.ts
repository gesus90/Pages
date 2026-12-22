import { beforeEach, describe, expect, it, vi } from "vitest";

import { CatalogProviderClient } from "@/backend/agents/catalog/CatalogProviderClient";
import { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import { AgentCatalogRepository } from "@/backend/database/repositories/agent/AgentCatalogRepository";
import { AgentError } from "@/backend/error/AgentErrors";
import { InstanceSecretCipher } from "@/backend/security/InstanceSecretCipher";

import { AgentCatalogRefresh, nextCatalogRefresh } from "./AgentCatalogRefresh";
import { AgentOperationRegistry } from "./AgentOperationRegistry";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { AgentProviderId } from "@/definition/AgentConnection";
import type {
  AgentCatalogModel,
  AgentModelCatalog,
} from "@/definition/AgentModelCatalog";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function fakeOf<T extends object>(
  type: { readonly prototype: T },
  members: Partial<T>,
): T {
  return Object.assign(Object.create(type.prototype), members);
}

function model(id: string, isFree = false): AgentCatalogModel {
  return {
    id,
    name: id,
    contextWindow: null,
    promptPrice: null,
    completionPrice: null,
    isFree,
    reasoning: "none",
    reasoningEfforts: [],
    defaultReasoningEffort: null,
  };
}

function connection(
  overrides: Partial<AgentConnectionRecord> = {},
): AgentConnectionRecord {
  return {
    isActive: true,
    id: "c1",
    name: "Connection",
    provider: "openrouter",
    hasApiKey: true,
    testModel: null,
    reasoningEffort: null,
    cliLoggedInAt: null,
    cliAccountLabel: null,
    updatedAt: "2026-01-01",
    ...overrides,
  };
}

/** A stored provider the registry has no entry for, which the type cannot name. */
function unregisteredProvider(): AgentProviderId {
  return JSON.parse('"unregistered"');
}

const CATALOG: AgentModelCatalog = {
  models: [],
  intervalHours: 24,
  nextRefreshAt: null,
  attemptedAt: null,
  refreshedAt: null,
  errorCode: null,
};

const NOW = Date.parse("2026-01-01T00:00:00.000Z");
const LISTED = [model("openrouter/free", true), model("other")];

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  save: vi.fn(),
  assignDefaultModel: vi.fn(),
  findSecretEncrypted: vi.fn(),
  decrypt: vi.fn(),
  list: vi.fn(),
  addTranscription: vi.fn(),
  addSpeech: vi.fn(),
  addDecision: vi.fn(),
  listCli: vi.fn(),
  findConnection: vi.fn(),
}));

function refreshOf(withClock = true): {
  readonly refresh: AgentCatalogRefresh;
  readonly operations: AgentOperationRegistry;
} {
  const operations = new AgentOperationRegistry();
  const repository = fakeOf(AgentConnectionRepository, {
    find: mocks.findConnection,
    catalogs: () =>
      fakeOf(AgentCatalogRepository, {
        find: mocks.find,
        save: mocks.save,
      }),
    assignDefaultModel: mocks.assignDefaultModel,
    findSecretEncrypted: mocks.findSecretEncrypted,
  });
  const refresh = new AgentCatalogRefresh({
    repository,
    cipher: fakeOf(InstanceSecretCipher, { decrypt: mocks.decrypt }),
    client: fakeOf(CatalogProviderClient, {
      list: mocks.list,
      addTranscriptionModels: mocks.addTranscription,
      addSpeechOutputModels: mocks.addSpeech,
      addDecisionModels: mocks.addDecision,
    }),
    cli: { listModels: mocks.listCli },
    operations,
    ...(withClock ? { now: () => NOW } : {}),
  });
  return { refresh, operations };
}

function savedResult(): { models: unknown; errorCode: unknown } {
  return mocks.save.mock.calls[0][1];
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.findConnection.mockResolvedValue(connection());
  mocks.find.mockResolvedValue(CATALOG);
  mocks.findSecretEncrypted.mockResolvedValue("encrypted");
  mocks.decrypt.mockReturnValue("key");
  mocks.list.mockResolvedValue(LISTED);
  mocks.addTranscription.mockImplementation(async (models: unknown) => models);
  mocks.addSpeech.mockImplementation(async (models: unknown) => models);
  mocks.addDecision.mockImplementation(async (models: unknown) => models);
});

describe("nextCatalogRefresh", () => {
  it("has no due time for the manual interval", () => {
    expect(nextCatalogRefresh(0, NOW)).toBeNull();
  });

  it("anchors the next run to the given time", () => {
    expect(nextCatalogRefresh(24, NOW)).toBe("2026-01-02T00:00:00.000Z");
  });
});

describe("listing an API provider", () => {
  it("publishes the merged listing and assigns the default model", async () => {
    const { refresh } = refreshOf();
    await expect(refresh.run("c1")).resolves.toBe(CATALOG);
    expect(mocks.addTranscription).toHaveBeenCalledTimes(1);
    expect(mocks.addSpeech).toHaveBeenCalledTimes(1);
    expect(mocks.addDecision).toHaveBeenCalledTimes(1);
    expect(mocks.assignDefaultModel).toHaveBeenCalledWith(
      "c1",
      "openrouter/free",
    );
    expect(mocks.save).toHaveBeenCalledWith(
      "c1",
      {
        models: LISTED,
        errorCode: null,
        attemptedAt: "2026-01-01T00:00:00.000Z",
      },
      "2026-01-02T00:00:00.000Z",
    );
  });

  it("keeps the chosen model and skips the extra OpenRouter listings", async () => {
    mocks.findConnection.mockResolvedValue(
      connection({ provider: "anthropic", testModel: "chosen" }),
    );
    await refreshOf(false).refresh.run("c1");
    expect(mocks.assignDefaultModel).not.toHaveBeenCalled();
    expect(mocks.addTranscription).not.toHaveBeenCalled();
    expect(savedResult().models).toBe(LISTED);
  });

  it.each([
    [null, "key"],
    ["encrypted", null],
  ])("records an unavailable secret", async (stored, key) => {
    mocks.findSecretEncrypted.mockResolvedValue(stored);
    mocks.decrypt.mockImplementation(() => {
      if (key === null) throw new Error("bad payload");
      return key;
    });
    await refreshOf().refresh.run("c1");
    expect(savedResult()).toMatchObject({
      models: null,
      errorCode: "secret_unavailable",
    });
    expect(mocks.assignDefaultModel).not.toHaveBeenCalled();
  });

  it("records an empty listing as incomplete", async () => {
    mocks.list.mockResolvedValue([]);
    await refreshOf().refresh.run("c1");
    expect(savedResult()).toMatchObject({
      models: null,
      errorCode: "catalog_incomplete",
    });
  });

  it("records an unexpected failure as unreachable", async () => {
    mocks.list.mockRejectedValue(new Error("network"));
    await refreshOf().refresh.run("c1");
    expect(savedResult().errorCode).toBe("provider_unreachable");
  });
});

describe("listing a CLI and unsupported providers", () => {
  it.each(["claude_code", "codex_cli"] as const)(
    "lists the models of a signed-in %s CLI",
    async (provider) => {
      mocks.findConnection.mockResolvedValue(
        connection({ provider, testModel: "chosen" }),
      );
      mocks.listCli.mockResolvedValue(LISTED);
      await refreshOf().refresh.run("c1");
      expect(mocks.listCli).toHaveBeenCalledTimes(1);
      expect(mocks.list).not.toHaveBeenCalled();
      expect(savedResult().models).toBe(LISTED);
    },
  );

  it("fails for a connection that does not exist", async () => {
    mocks.findConnection.mockResolvedValue(null);
    await expect(refreshOf().refresh.run("c1")).rejects.toMatchObject({
      code: "connection_not_found",
    });
  });

  it("refuses a provider without a catalog", async () => {
    mocks.findConnection.mockResolvedValue(
      connection({ provider: unregisteredProvider() }),
    );
    await expect(refreshOf().refresh.run("c1")).rejects.toMatchObject({
      code: "catalog_unsupported",
    });
  });

  it("uses the real clock when none is given", async () => {
    await refreshOf(false).refresh.run("c1");
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });
});

describe("running", () => {
  it("holds the operation lock while it lists", async () => {
    const { refresh, operations } = refreshOf();
    const running = refresh.run("c1");
    expect(() => operations.acquire("c1", "write")).toThrow(AgentError);
    await running;
    expect(() => operations.acquire("c1", "write")()).not.toThrow();
  });

  it("lists beside an agent run and leaves the run alone", async () => {
    const { refresh, operations } = refreshOf();
    const release = operations.acquireExecution("c1");
    await expect(refresh.run("c1")).resolves.toBe(CATALOG);
    expect(operations.activeExecutions("c1")).toBe(1);
    release();
  });

  it("lists once for two requests at the same time", async () => {
    const { refresh } = refreshOf();
    const [first, second] = await Promise.all([
      refresh.run("c1"),
      refresh.run("c1"),
    ]);
    expect(second).toBe(first);
    expect(mocks.list).toHaveBeenCalledTimes(1);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it("is refused while a login runs", async () => {
    const { refresh, operations } = refreshOf();
    operations.acquire("c1", "login");
    await expect(refresh.run("c1")).rejects.toMatchObject({
      code: "login_in_progress",
      reason: "login",
    });
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("swallows a listing failure after a confirmed access", async () => {
    mocks.findConnection.mockResolvedValue(null);
    await expect(refreshOf().refresh.loadAfterAccess("c1")).resolves.toBe(
      undefined,
    );
  });

  it("loads the catalog after a confirmed access", async () => {
    await refreshOf().refresh.loadAfterAccess("c1");
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it("rethrows an unexpected failure after a confirmed access", async () => {
    const failure = new Error("database");
    mocks.findConnection.mockRejectedValue(failure);
    await expect(refreshOf().refresh.loadAfterAccess("c1")).rejects.toBe(
      failure,
    );
  });

  it("aborts a running listing on shutdown and waits for its record", async () => {
    mocks.list.mockImplementation(
      (...[, , signal]: [string, string, AbortSignal]) =>
        new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        }),
    );
    const { refresh } = refreshOf();
    const running = refresh.run("c1");
    await vi.waitFor(() => {
      expect(mocks.list).toHaveBeenCalledTimes(1);
    });
    await refresh.shutdown();
    await running;
    expect(savedResult().errorCode).toBe("provider_unreachable");
  });
});
