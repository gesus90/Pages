import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import { AgentCatalogRepository } from "@/backend/database/repositories/agent/AgentCatalogRepository";

import { AgentCatalogRefresh } from "./AgentCatalogRefresh";
import { AgentCatalogService } from "./AgentCatalogService";
import { AgentOperationRegistry } from "./AgentOperationRegistry";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { AgentProviderId } from "@/definition/AgentConnection";
import type { AccountAccess } from "@/definition/Authorization";
import type { AgentModelCatalog } from "@/definition/AgentModelCatalog";

function fakeOf<T extends object>(
  type: { readonly prototype: T },
  members: Partial<T>,
): T {
  return Object.assign(Object.create(type.prototype), members);
}

/** A stored provider the registry has no entry for, which the type cannot name. */
function unregisteredProvider(): AgentProviderId {
  return JSON.parse('"unregistered"');
}

const ADMIN: AccountAccess = {
  userId: "admin",
  role: null,
  isAdmin: true,
  mode: "admin",
  firstName: "A",
  lastName: "B",
  isActive: true,
  departments: [],
  managedDepartments: [],
  allDepartments: true,
  allProjects: true,
  hasHadDepartment: false,
};

const CATALOG: AgentModelCatalog = {
  models: [],
  intervalHours: 24,
  nextRefreshAt: null,
  attemptedAt: null,
  refreshedAt: null,
  errorCode: null,
};

function record(provider: AgentProviderId): AgentConnectionRecord {
  return {
    isActive: true,
    id: provider,
    name: provider,
    provider,
    hasApiKey: true,
    testModel: null,
    reasoningEffort: null,
    cliLoggedInAt: null,
    cliAccountLabel: null,
    updatedAt: "2026-01-01",
  };
}

const configure = vi.fn<AgentCatalogRepository["configure"]>();
const refreshRun = vi.fn<AgentCatalogRefresh["run"]>();
const list = vi.fn<AgentConnectionRepository["list"]>();
const find = vi.fn<AgentConnectionRepository["find"]>();

function service(): AgentCatalogService {
  return new AgentCatalogService(
    fakeOf(AgentConnectionRepository, {
      list,
      find,
      catalogs: () =>
        fakeOf(AgentCatalogRepository, {
          find: async () => CATALOG,
          configure,
        }),
    }),
    fakeOf(AgentCatalogRefresh, { run: refreshRun }),
    new AgentOperationRegistry(),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  configure.mockResolvedValue(undefined);
  refreshRun.mockResolvedValue(CATALOG);
});

describe("list", () => {
  it("reads the stored catalogs of the providers that have one", async () => {
    list.mockResolvedValue([
      record("openrouter"),
      record(unregisteredProvider()),
    ]);
    await expect(service().list(ADMIN)).resolves.toEqual({
      openrouter: CATALOG,
    });
  });

  it("requires an administrator", async () => {
    await expect(
      service().list({ ...ADMIN, isAdmin: false, mode: "role" }),
    ).rejects.toThrow();
  });
});

describe("configure", () => {
  it("stores the interval with its next due time", async () => {
    find.mockResolvedValue(record("openrouter"));
    await service().configure(ADMIN, "openrouter", 24);
    expect(configure).toHaveBeenCalledWith(
      "openrouter",
      24,
      expect.any(String),
    );
  });

  it("stores no due time for manual refresh", async () => {
    find.mockResolvedValue(record("openrouter"));
    await service().configure(ADMIN, "openrouter", 0);
    expect(configure).toHaveBeenCalledWith("openrouter", 0, null);
  });

  it("rejects an interval that is not offered", async () => {
    await expect(service().configure(ADMIN, "c1", 5)).rejects.toMatchObject({
      code: "catalog_interval_invalid",
    });
  });

  it("rejects a missing connection or one without a catalog", async () => {
    find.mockResolvedValue(null);
    await expect(service().configure(ADMIN, "c1", 24)).rejects.toMatchObject({
      code: "connection_not_found",
    });
    find.mockResolvedValue(record(unregisteredProvider()));
    await expect(service().configure(ADMIN, "c1", 24)).rejects.toMatchObject({
      code: "catalog_unsupported",
    });
    expect(configure).not.toHaveBeenCalled();
  });
});

describe("run", () => {
  it("refreshes through the shared executor", async () => {
    await expect(service().run(ADMIN, "c1")).resolves.toBe(CATALOG);
    expect(refreshRun).toHaveBeenCalledWith("c1");
  });
});
