import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import { AgentCatalogRepository } from "@/backend/database/repositories/agent/AgentCatalogRepository";
import { AgentCheckRepository } from "@/backend/database/repositories/agent/AgentCheckRepository";
import { InstanceSecretCipher } from "@/backend/security/InstanceSecretCipher";

import { AgentCheckService } from "./AgentCheckService";
import { AgentOperationRegistry } from "./AgentOperationRegistry";

import type { AgentErrorCode } from "@/backend/error/AgentErrors";
import type {
  ApiProviderAdapter,
  ProviderCheckOutcome,
} from "@/backend/agents/providers/ProviderContracts";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { AccountAccess } from "@/definition/Authorization";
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

function record(
  overrides: Partial<AgentConnectionRecord> = {},
): AgentConnectionRecord {
  return {
    isActive: true,
    id: "c1",
    name: "Connection",
    provider: "openai",
    hasApiKey: true,
    testModel: "gpt",
    reasoningEffort: null,
    cliLoggedInAt: null,
    cliAccountLabel: null,
    updatedAt: "2026-01-01",
    ...overrides,
  };
}

function catalogModel(id: string, isFree: boolean): AgentCatalogModel {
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

function catalogOf(models: readonly AgentCatalogModel[]): AgentModelCatalog {
  return {
    models,
    intervalHours: 24,
    nextRefreshAt: null,
    attemptedAt: null,
    refreshedAt: null,
    errorCode: null,
  };
}

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  findSecret: vi.fn(),
  setCliAccount: vi.fn(),
  save: vi.fn(),
  catalogFind: vi.fn(),
  decrypt: vi.fn(),
  checkAccess: vi.fn(),
  runModelTest: vi.fn(),
  cliCheck: vi.fn(),
  loadAfterAccess: vi.fn(),
  timeout: vi.fn(),
}));

function serviceOf(
  withTimeout = true,
  operations = new AgentOperationRegistry(),
): AgentCheckService {
  const adapter = (
    provider: ApiProviderAdapter["provider"],
  ): ApiProviderAdapter => ({
    provider,
    checkAccess: mocks.checkAccess,
    runModelTest: mocks.runModelTest,
  });
  return new AgentCheckService({
    repository: fakeOf(AgentConnectionRepository, {
      find: mocks.find,
      findSecretEncrypted: mocks.findSecret,
      setCliAccount: mocks.setCliAccount,
      checks: () => fakeOf(AgentCheckRepository, { save: mocks.save }),
      catalogs: () =>
        fakeOf(AgentCatalogRepository, { find: mocks.catalogFind }),
    }),
    catalog: { loadAfterAccess: mocks.loadAfterAccess },
    cipher: fakeOf(InstanceSecretCipher, { decrypt: mocks.decrypt }),
    providers: {
      openrouter: adapter("openrouter"),
      openai: adapter("openai"),
      google_ai_studio: adapter("google_ai_studio"),
      anthropic: adapter("anthropic"),
    },
    cli: { check: mocks.cliCheck },
    operations,
    ...(withTimeout ? { timeout: mocks.timeout } : {}),
  });
}

const OK = { ok: true, detail: { modelCount: 3, ignored: "x" } };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.find.mockResolvedValue(record());
  mocks.findSecret.mockResolvedValue("encrypted");
  mocks.decrypt.mockReturnValue("key");
  mocks.checkAccess.mockResolvedValue(OK);
  mocks.runModelTest.mockResolvedValue(OK);
  mocks.cliCheck.mockResolvedValue(OK);
  mocks.timeout.mockReturnValue(new AbortController().signal);
  mocks.catalogFind.mockResolvedValue(catalogOf([]));
});

describe("API checks", () => {
  it("checks access and then loads the catalog", async () => {
    const check = await serviceOf().run(ADMIN, "c1", "auth");
    expect(check).toMatchObject({
      status: "passed",
      errorCode: null,
      detail: { modelCount: 3 },
    });
    expect(mocks.timeout).toHaveBeenCalledWith(15_000);
    expect(mocks.save).toHaveBeenCalledWith("c1", "auth", check, "admin");
    expect(mocks.loadAfterAccess).toHaveBeenCalledWith("c1");
  });

  it("runs the model test with the stored effort", async () => {
    mocks.find.mockResolvedValue(record({ reasoningEffort: "high" }));
    const check = await serviceOf().run(ADMIN, "c1", "model");
    expect(mocks.runModelTest).toHaveBeenCalledWith(
      { apiKey: "key", model: "gpt", reasoningEffort: "high" },
      expect.any(AbortSignal),
    );
    expect(mocks.timeout).toHaveBeenCalledWith(30_000);
    expect(check.detail).toMatchObject({ reasoningEffort: "high" });
    expect(mocks.loadAfterAccess).not.toHaveBeenCalled();
  });

  it("reports a failed check without loading the catalog", async () => {
    mocks.checkAccess.mockResolvedValue({
      ok: false,
      errorCode: "provider_unreachable",
      detail: {},
    });
    const check = await serviceOf().run(ADMIN, "c1", "auth");
    expect(check).toMatchObject({
      status: "failed",
      errorCode: "provider_unreachable",
    });
    expect(mocks.loadAfterAccess).not.toHaveBeenCalled();
  });

  it("requires a saved test model for a model test", async () => {
    mocks.find.mockResolvedValue(record({ testModel: null }));
    await expect(serviceOf().run(ADMIN, "c1", "model")).rejects.toMatchObject({
      code: "test_model_required",
    });
    expect(mocks.checkAccess).not.toHaveBeenCalled();
  });

  it.each([null, "encrypted"])(
    "reports an unavailable secret",
    async (stored) => {
      mocks.findSecret.mockResolvedValue(stored);
      mocks.decrypt.mockImplementation(() => {
        throw new Error("bad payload");
      });
      const check = await serviceOf().run(ADMIN, "c1", "auth");
      expect(check.errorCode).toBe("secret_unavailable");
    },
  );

  it("requires an administrator and an existing connection", async () => {
    await expect(
      serviceOf().run({ ...ADMIN, isAdmin: false, mode: "role" }, "c1", "auth"),
    ).rejects.toThrow();
    mocks.find.mockResolvedValue(null);
    await expect(serviceOf().run(ADMIN, "c1", "auth")).rejects.toMatchObject({
      code: "connection_not_found",
    });
  });

  it("uses the platform timeout when none is injected", async () => {
    await expect(
      serviceOf(false).run(ADMIN, "c1", "auth"),
    ).resolves.toMatchObject({ status: "passed" });
  });
});

describe("CLI checks", () => {
  const cli = record({ provider: "claude_code" });

  it.each([
    ["auth", 25_000, "claude_code"],
    ["model", 45_000, "claude_code"],
  ] as const)(
    "waits for the %s check of a CLI",
    async (kind, limit, provider) => {
      mocks.find.mockResolvedValue(record({ provider }));
      await serviceOf().run(ADMIN, "c1", kind);
      expect(mocks.timeout).toHaveBeenCalledWith(limit);
    },
  );

  it("gives a Coding Plan connection its own limit", async () => {
    mocks.find.mockResolvedValue(
      record({
        provider: "opencode",
        cliAccountLabel: "zai-coding-plan",
        testModel: null,
      }),
    );
    await serviceOf().run(ADMIN, "c1", "auth");
    expect(mocks.timeout).toHaveBeenCalledWith(20_000);
  });

  async function refusedWith(
    models: readonly AgentCatalogModel[],
  ): Promise<void> {
    mocks.find.mockResolvedValue(
      record({ provider: "opencode", testModel: "opencode/paid" }),
    );
    mocks.catalogFind.mockResolvedValue(catalogOf(models));
    const check = await serviceOf().run(ADMIN, "c1", "model");
    expect(check.errorCode).toBe("opencode_model_not_offered");
    expect(mocks.cliCheck).not.toHaveBeenCalled();
  }

  it("refuses a test of a model the catalog does not list", async () => {
    await refusedWith([]);
  });

  it("refuses a test of a model with a price", async () => {
    await refusedWith([catalogModel("opencode/paid", false)]);
  });

  it("tests a free model an OpenCode catalog offers", async () => {
    mocks.find.mockResolvedValue(
      record({
        provider: "opencode",
        testModel: "opencode/free",
        cliLoggedInAt: "t",
      }),
    );
    mocks.catalogFind.mockResolvedValue(
      catalogOf([catalogModel("opencode/free", true)]),
    );
    await serviceOf().run(ADMIN, "c1", "model");
    expect(mocks.cliCheck).toHaveBeenCalledTimes(1);
  });

  it("tests an OpenCode connection without a saved model", async () => {
    mocks.find.mockResolvedValue(
      record({ provider: "opencode", testModel: null, cliLoggedInAt: "t" }),
    );
    await serviceOf().run(ADMIN, "c1", "model");
    expect(mocks.cliCheck).toHaveBeenCalledTimes(1);
  });

  it("tests the saved model of another CLI without the catalog", async () => {
    mocks.find.mockResolvedValue(cli);
    await serviceOf().run(ADMIN, "c1", "model");
    expect(mocks.catalogFind).not.toHaveBeenCalled();
  });
});

describe("CLI account state", () => {
  it("records the first successful sign-in", async () => {
    mocks.find.mockResolvedValue(record({ provider: "claude_code" }));
    await serviceOf().run(ADMIN, "c1", "auth");
    expect(mocks.setCliAccount).toHaveBeenCalledWith(
      "c1",
      expect.objectContaining({ label: null }),
      "admin",
    );
  });

  it("keeps a recorded sign-in of the same account", async () => {
    mocks.find.mockResolvedValue(
      record({ provider: "claude_code", cliLoggedInAt: "t0" }),
    );
    await serviceOf().run(ADMIN, "c1", "auth");
    expect(mocks.setCliAccount).not.toHaveBeenCalled();
  });

  it("records the key provider an OpenCode check reports", async () => {
    mocks.find.mockResolvedValue(
      record({
        provider: "opencode",
        cliLoggedInAt: "t0",
        cliAccountLabel: "old",
      }),
    );
    mocks.cliCheck.mockResolvedValue({
      ok: true,
      detail: { modelProvider: "zai-coding-plan" },
    });
    await serviceOf().run(ADMIN, "c1", "auth");
    expect(mocks.setCliAccount).toHaveBeenCalledWith(
      "c1",
      { loggedInAt: "t0", label: "zai-coding-plan" },
      "admin",
    );
  });
});

describe("OpenCode account state", () => {
  function failure(errorCode: AgentErrorCode): ProviderCheckOutcome {
    return { ok: false, errorCode, detail: {} };
  }

  it("keeps an OpenCode label that did not change", async () => {
    mocks.find.mockResolvedValue(
      record({
        provider: "opencode",
        cliLoggedInAt: "t0",
        cliAccountLabel: "same",
      }),
    );
    mocks.cliCheck.mockResolvedValue({
      ok: true,
      detail: { modelProvider: "same" },
    });
    await serviceOf().run(ADMIN, "c1", "auth");
    expect(mocks.setCliAccount).not.toHaveBeenCalled();
  });

  it.each(["cli_not_logged_in", "cli_auth_failed"] as const)(
    "clears the sign-in after %s",
    async (errorCode) => {
      mocks.find.mockResolvedValue(
        record({
          provider: "claude_code",
          cliLoggedInAt: "t0",
          cliAccountLabel: "label",
        }),
      );
      mocks.cliCheck.mockResolvedValue(failure(errorCode));
      await serviceOf().run(ADMIN, "c1", "auth");
      expect(mocks.setCliAccount).toHaveBeenCalledWith(
        "c1",
        { loggedInAt: null, label: null },
        "admin",
      );
    },
  );

  it("clears an OpenCode sign-in but keeps the rejected key's label", async () => {
    mocks.find.mockResolvedValue(
      record({
        provider: "opencode",
        cliLoggedInAt: "t0",
        cliAccountLabel: "zai",
      }),
    );
    mocks.cliCheck.mockResolvedValue(failure("provider_auth_failed"));
    await serviceOf().run(ADMIN, "c1", "auth");
    expect(mocks.setCliAccount).toHaveBeenCalledWith(
      "c1",
      { loggedInAt: null, label: "zai" },
      "admin",
    );
  });

  it.each([
    ["claude_code", "provider_auth_failed"],
    ["claude_code", "provider_unreachable"],
  ] as const)("leaves the %s sign-in after %s", async (provider, errorCode) => {
    mocks.find.mockResolvedValue(record({ provider, cliLoggedInAt: "t0" }));
    mocks.cliCheck.mockResolvedValue(failure(errorCode));
    await serviceOf().run(ADMIN, "c1", "auth");
    expect(mocks.setCliAccount).not.toHaveBeenCalled();
  });

  it("leaves an OpenCode sign-in after an unrelated failure", async () => {
    mocks.find.mockResolvedValue(
      record({ provider: "opencode", cliLoggedInAt: "t0" }),
    );
    mocks.cliCheck.mockResolvedValue(failure("provider_unreachable"));
    await serviceOf().run(ADMIN, "c1", "auth");
    expect(mocks.setCliAccount).not.toHaveBeenCalled();
  });
});

describe("checks beside other work", () => {
  it("runs beside an agent run and keeps its sign-in after a rejection", async () => {
    const operations = new AgentOperationRegistry();
    const release = operations.acquireExecution("c1");
    mocks.find.mockResolvedValue(
      record({ provider: "claude_code", cliLoggedInAt: "t0" }),
    );
    mocks.cliCheck.mockResolvedValue({
      ok: false,
      errorCode: "cli_not_logged_in",
      detail: {},
    });
    const check = await serviceOf(true, operations).run(ADMIN, "c1", "auth");
    expect(check).toMatchObject({
      status: "failed",
      errorCode: "cli_not_logged_in",
    });
    expect(mocks.setCliAccount).not.toHaveBeenCalled();
    expect(operations.activeExecutions("c1")).toBe(1);
    release();
  });

  it("shares one check between requests of the same kind", async () => {
    const service = serviceOf();
    const [first, second] = await Promise.all([
      service.run(ADMIN, "c1", "auth"),
      service.run(ADMIN, "c1", "auth"),
    ]);
    expect(second).toBe(first);
    expect(mocks.checkAccess).toHaveBeenCalledTimes(1);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it("is refused while a login runs", async () => {
    const operations = new AgentOperationRegistry();
    operations.acquire("c1", "login");
    await expect(
      serviceOf(true, operations).run(ADMIN, "c1", "auth"),
    ).rejects.toMatchObject({ code: "login_in_progress", reason: "login" });
    expect(mocks.checkAccess).not.toHaveBeenCalled();
  });
});
