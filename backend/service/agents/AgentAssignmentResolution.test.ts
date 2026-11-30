import { describe, expect, it } from "vitest";

import { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import { AgentCatalogRepository } from "@/backend/database/repositories/agent/AgentCatalogRepository";
import { AgentCheckRepository } from "@/backend/database/repositories/agent/AgentCheckRepository";
import { AgentConnectionScopeRepository } from "@/backend/database/repositories/agent/AgentConnectionScopeRepository";

import {
  requireVerifiedConnection,
  resolveAgentAssignment,
  resolveAgentAssignmentFor,
} from "./AgentAssignmentResolution";

import type { AgentViewer } from "@/backend/auth/AgentProfilePolicy";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type {
  AgentCheckSummary,
  AgentProviderId,
} from "@/definition/AgentConnection";
import type { AgentConnectionScope } from "@/definition/AgentConnectionScope";
import type { AgentCatalogModel } from "@/definition/AgentModelCatalog";

function fakeOf<T extends object>(
  type: { readonly prototype: T },
  members: Partial<T>,
): T {
  return Object.assign(Object.create(type.prototype), members);
}

function record(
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

function model(overrides: Partial<AgentCatalogModel> = {}): AgentCatalogModel {
  return {
    id: "m1",
    name: "Model One",
    contextWindow: null,
    promptPrice: null,
    completionPrice: null,
    isFree: false,
    reasoning: "none",
    reasoningEfforts: [],
    defaultReasoningEffort: null,
    ...overrides,
  };
}

const PASSED: AgentCheckSummary = {
  status: "passed",
  errorCode: null,
  checkedAt: "2026-01-01",
  durationMs: 1,
  detail: {},
};

interface Options {
  readonly connection?: AgentConnectionRecord | null;
  readonly models?: readonly AgentCatalogModel[];
  readonly auth?: AgentCheckSummary | null;
  readonly scope?: AgentConnectionScope | null;
}

function repository(options: Options = {}): AgentConnectionRepository {
  const connection =
    options.connection === undefined ? record() : options.connection;
  const auth = options.auth === undefined ? PASSED : options.auth;
  return fakeOf(AgentConnectionRepository, {
    find: async () => connection,
    catalogs: () =>
      fakeOf(AgentCatalogRepository, {
        find: async () => ({
          models: options.models ?? [model()],
          intervalHours: 24,
          nextRefreshAt: null,
          attemptedAt: null,
          refreshedAt: null,
          errorCode: null,
        }),
      }),
    checks: () => fakeOf(AgentCheckRepository, { find: async () => auth }),
    scopes: () =>
      fakeOf(AgentConnectionScopeRepository, {
        find: async () => options.scope ?? null,
      }),
  });
}

/** A stored provider the registry has no entry for, which the type cannot name. */
function unregisteredProvider(): AgentProviderId {
  return JSON.parse('"constructor"');
}

const selection = { connectionId: "c1", model: "m1", reasoningEffort: null };

describe("requireVerifiedConnection", () => {
  it.each([
    [{ connection: null }],
    [{ connection: record({ isActive: false }) }],
    [{ connection: record({ hasApiKey: false }) }],
    [{ connection: record({ provider: "claude_code" as const }) }],
  ])("rejects an unavailable connection", async (options) => {
    await expect(
      requireVerifiedConnection(repository(options), "c1"),
    ).rejects.toMatchObject({ code: "connectionUnavailable" });
  });

  it.each([null, { ...PASSED, status: "failed" as const }])(
    "rejects an api connection without a passed check",
    async (auth) => {
      await expect(
        requireVerifiedConnection(repository({ auth }), "c1"),
      ).rejects.toMatchObject({ code: "accessUnverified" });
    },
  );

  it("returns a verified api connection", async () => {
    await expect(
      requireVerifiedConnection(repository(), "c1"),
    ).resolves.toMatchObject({ id: "c1" });
  });

  it("returns a logged-in cli connection without a check", async () => {
    const connection = record({
      provider: "claude_code",
      cliLoggedInAt: "2026-01-01",
    });
    await expect(
      requireVerifiedConnection(repository({ connection }), "c1"),
    ).resolves.toBe(connection);
  });
});

describe("resolveAgentAssignment", () => {
  it("resolves the catalog model with its metadata", async () => {
    const resolved = await resolveAgentAssignment(
      repository({ models: [model({ supportsImages: true, isFree: true })] }),
      selection,
    );
    expect(resolved).toMatchObject({
      model: "m1",
      modelName: "Model One",
      isFree: true,
      supportsImages: true,
      reasoningEffort: null,
    });
  });

  it("leaves out the image support the catalog does not state", async () => {
    const resolved = await resolveAgentAssignment(repository(), selection);
    expect(resolved).not.toHaveProperty("supportsImages");
  });

  it("rejects a model the catalog does not list", async () => {
    await expect(
      resolveAgentAssignment(repository(), { ...selection, model: "gone" }),
    ).rejects.toMatchObject({ code: "modelUnavailable" });
  });

  it("accepts a supported reasoning effort", async () => {
    const resolved = await resolveAgentAssignment(
      repository({ models: [model({ reasoningEfforts: ["high"] })] }),
      { ...selection, reasoningEffort: "high" },
    );
    expect(resolved.reasoningEffort).toBe("high");
  });

  it("rejects an unsupported reasoning effort", async () => {
    await expect(
      resolveAgentAssignment(repository(), {
        ...selection,
        reasoningEffort: "high",
      }),
    ).rejects.toMatchObject({ code: "reasoningUnsupported" });
  });

  it("resolves the alias a Claude CLI connection stored", async () => {
    const connection = record({
      provider: "claude_code",
      cliLoggedInAt: "2026-01-01",
    });
    const resolved = await resolveAgentAssignment(
      repository({
        connection,
        models: [model({ id: "claude-sonnet-4", aliases: ["sonnet"] })],
      }),
      { ...selection, model: "sonnet" },
    );
    expect(resolved.model).toBe("claude-sonnet-4");
  });

  it("keeps an unresolved Claude value unknown", async () => {
    const connection = record({
      provider: "claude_code",
      cliLoggedInAt: "2026-01-01",
    });
    await expect(
      resolveAgentAssignment(repository({ connection }), {
        ...selection,
        model: "sonnet",
      }),
    ).rejects.toMatchObject({ code: "modelUnavailable" });
  });

  it("admits only models an opencode connection may run", async () => {
    const connection = record({
      provider: "opencode",
      cliLoggedInAt: "2026-01-01",
    });
    const free = model({ id: "opencode/free", isFree: true });
    await expect(
      resolveAgentAssignment(repository({ connection, models: [free] }), {
        ...selection,
        model: "opencode/free",
      }),
    ).resolves.toMatchObject({ model: "opencode/free" });
    await expect(
      resolveAgentAssignment(
        repository({ connection, models: [model({ id: "other/paid" })] }),
        { ...selection, model: "other/paid" },
      ),
    ).rejects.toMatchObject({ code: "modelUnavailable" });
  });
});

describe("a provider without a model catalog", () => {
  it("runs only the model stored as its test model", async () => {
    const connection = record({
      provider: unregisteredProvider(),
      cliLoggedInAt: "2026-01-01",
      testModel: "manual",
    });
    const resolved = await resolveAgentAssignment(
      repository({ connection, models: [] }),
      { ...selection, model: "manual" },
    );
    expect(resolved).toMatchObject({ model: "manual", reasoningEffort: null });
    expect(resolved).not.toHaveProperty("modelName");
    await expect(
      resolveAgentAssignment(repository({ connection, models: [] }), {
        ...selection,
        model: "other",
      }),
    ).rejects.toMatchObject({ code: "modelUnavailable" });
  });
});

describe("resolveAgentAssignmentFor", () => {
  const viewer: AgentViewer = {
    groupIds: [],
    actor: {
      userId: "u1",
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
    },
  };

  it("resolves when the connection has no scope", async () => {
    await expect(
      resolveAgentAssignmentFor(repository(), viewer, selection),
    ).resolves.toMatchObject({ model: "m1" });
  });

  it("resolves for a person inside the scope", async () => {
    await expect(
      resolveAgentAssignmentFor(
        repository({ scope: { mode: "global", targets: [] } }),
        viewer,
        selection,
      ),
    ).resolves.toMatchObject({ model: "m1" });
  });

  it("denies a person outside the scope", async () => {
    await expect(
      resolveAgentAssignmentFor(
        repository({ scope: { mode: "restricted", targets: [] } }),
        viewer,
        selection,
      ),
    ).rejects.toMatchObject({ code: "accessDenied" });
  });
});
