import { describe, expect, it, vi } from "vitest";

import { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import { AgentConnectionScopeRepository } from "@/backend/database/repositories/agent/AgentConnectionScopeRepository";

import { ACCOUNT, fakeOf } from "./AgentAvailabilityTestFixture";
import { OpenRouterQuotaProbe } from "./OpenRouterQuotaProbe";
import { OpenRouterQuotaService } from "./OpenRouterQuotaService";

import type { OpenRouterCreditSettings } from "@/backend/database/repositories/AgentConnectionRepository";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { QuotaAccount } from "@/definition/AgentQuota";
import type { AgentConnectionScope } from "@/definition/AgentConnectionScope";
import type { AccountAccess } from "@/definition/Authorization";
import type { OpenRouterQuotaAccount } from "@/definition/OpenRouterQuota";

const AT = "2026-01-01T00:00:00.000Z";
const ADMIN: AccountAccess = {
  ...ACCOUNT,
  isAgent: true,
  hasAgentAdministratorRights: true,
};
const MEMBER: AccountAccess = { ...ACCOUNT, userId: "u2" };

function accountAt(
  accounts: readonly QuotaAccount[],
  index: number,
): OpenRouterQuotaAccount {
  const account = accounts[index];
  if (account?.provider !== "openrouter") {
    throw new Error(`Expected an OpenRouter card at index ${index}.`);
  }
  return account;
}

function connectionOf(id: string): AgentConnectionRecord {
  return {
    isActive: true,
    id,
    name: `Name ${id}`,
    provider: "openrouter",
    hasApiKey: true,
    testModel: null,
    reasoningEffort: null,
    cliLoggedInAt: null,
    cliAccountLabel: null,
    updatedAt: AT,
  };
}

interface Options {
  readonly accounts?: readonly AccountAccess[];
  readonly settings?: OpenRouterCreditSettings | null;
  readonly saved?: boolean;
  readonly fresh?: { status: string; reading: { used: number } | null };
  readonly credits?: unknown;
}

const scopeRepository: ReturnType<AgentConnectionRepository["scopes"]> = fakeOf(
  AgentConnectionScopeRepository,
  {
    find: () =>
      Promise.resolve<AgentConnectionScope | null>({
        mode: "global",
        targets: [],
      }),
  },
);

function build(options: Options = {}): {
  service: OpenRouterQuotaService;
  save: ReturnType<typeof vi.fn>;
  refreshKey: ReturnType<typeof vi.fn>;
  refreshCredits: ReturnType<typeof vi.fn>;
} {
  const save = vi.fn(() => Promise.resolve(options.saved ?? true));
  const connections = fakeOf(AgentConnectionRepository, {
    list: vi.fn(() => Promise.resolve([connectionOf("c1")])),
    find: vi.fn(() => Promise.resolve(connectionOf("c1"))),
    scopes: vi.fn(() => scopeRepository),
    findOpenRouterCreditSettings: vi.fn(() =>
      Promise.resolve(options.settings === undefined ? null : options.settings),
    ),
    saveOpenRouterCreditDisplay: save,
  });
  const refreshKey = vi.fn(() => Promise.resolve());
  const refreshCredits = vi.fn(() =>
    Promise.resolve({ status: "stored", reading: null }),
  );
  const probe = fakeOf(OpenRouterQuotaProbe, {
    keyQuota: vi.fn(() =>
      Promise.resolve({ status: "stored" as const, reading: null }),
    ),
    creditQuota: vi.fn(
      () => (options.credits ?? { status: "stored", reading: null }) as never,
    ),
    refreshKey,
    refreshCredits: refreshCredits as never,
    readFreshCredits: vi.fn(() =>
      Promise.resolve(
        options.fresh ?? { status: "reported", reading: { used: 7 } },
      ),
    ) as never,
  });
  const service = new OpenRouterQuotaService({
    connections,
    authorization: {
      snapshot: () =>
        Promise.resolve({
          accounts: options.accounts ?? [ADMIN, MEMBER],
        }) as never,
    },
    groups: { findIdsByMember: () => Promise.resolve([]) },
    probe,
  });
  return { service, save, refreshKey, refreshCredits };
}

const SETTINGS: OpenRouterCreditSettings = {
  secretEncrypted: "enc",
  startAmount: null,
  usageAtStart: null,
};

describe("listStoredForUser", () => {
  it("returns no accounts for an unknown person", async () => {
    const { service } = build();
    expect((await service.listStoredForUser("nobody")).accounts).toEqual([]);
  });

  it("hides credits from a non-administrator", async () => {
    const { service } = build({ settings: SETTINGS });
    const { accounts } = await service.listStoredForUser("u2");
    expect(accounts).toEqual([
      {
        provider: "openrouter",
        connectionId: "c1",
        name: "Name c1",
        key: { status: "stored", reading: null },
      },
    ]);
  });

  it("omits credits when the connection has no credit settings", async () => {
    const { service } = build({ settings: null });
    const { accounts } = await service.listStoredForUser("u1", "c1");
    expect(accountAt(accounts, 0).credits).toBeUndefined();
  });

  it("shows account credits to an administrator", async () => {
    const { service } = build({ settings: SETTINGS });
    const { accounts } = await service.listStoredForUser("u1");
    expect(accountAt(accounts, 0).credits).toEqual({
      mode: "account",
      status: "stored",
      reading: null,
    });
  });

  it("reports a missing baseline of a manual balance", async () => {
    const reported = { status: "reported", reading: { used: 5, at: AT } };
    const { service } = build({
      settings: { ...SETTINGS, startAmount: 10 },
      credits: reported,
    });
    const { accounts } = await service.listStoredForUser("u1");
    expect(accountAt(accounts, 0).credits).toEqual({
      mode: "manual",
      startAmount: 10,
      status: "baseline_missing",
      reading: null,
    });
    const stored = build({
      settings: { ...SETTINGS, startAmount: 10 },
    });
    const other = await stored.service.listStoredForUser("u1");
    expect(accountAt(other.accounts, 0).credits).toMatchObject({
      status: "stored",
    });
  });

  it.each([
    { usageAtStart: 3, startAmount: 10, used: 5, expected: 8 },
    { usageAtStart: 3, startAmount: 10, used: 3, expected: 10 },
    { usageAtStart: 3, startAmount: 10, used: 2, expected: 10 },
    { usageAtStart: 0, startAmount: 10, used: 10, expected: 0 },
  ])(
    "subtracts the spent amount: $usageAtStart $startAmount $used",
    async ({ usageAtStart, startAmount, used, expected }) => {
      const reading = { used, at: AT, purchased: 0, remaining: 0 };
      const { service } = build({
        settings: { ...SETTINGS, startAmount, usageAtStart },
        credits: { status: "reported", reading, executionLocation: "local" },
      });
      const { accounts } = await service.listStoredForUser("u1");
      expect(accountAt(accounts, 0).credits).toMatchObject({
        mode: "manual",
        reading: { remaining: expected, at: AT },
        executionLocation: "local",
      });
    },
  );

  it("treats a floating-point residue at exhaustion as zero", async () => {
    const reading = { used: 0.7 + 0.6, at: AT };
    const { service } = build({
      settings: { ...SETTINGS, startAmount: 0.6, usageAtStart: 0.7 },
      credits: { status: "reported", reading },
    });
    const { accounts } = await service.listStoredForUser("u1");
    expect(accountAt(accounts, 0).credits).toMatchObject({
      reading: { remaining: 0 },
    });
  });

  it("keeps an empty reading of a manual balance empty", async () => {
    const { service } = build({
      settings: { ...SETTINGS, startAmount: 10, usageAtStart: 1 },
      credits: { status: "failed", reading: null },
    });
    const { accounts } = await service.listStoredForUser("u1");
    expect(accountAt(accounts, 0).credits).toMatchObject({
      status: "failed",
      reading: null,
    });
  });
});

describe("refreshForUser", () => {
  it("does nothing for an unknown person", async () => {
    const { service, refreshKey } = build();
    await service.refreshForUser("nobody");
    expect(refreshKey).not.toHaveBeenCalled();
  });

  it("refreshes only the key for a non-administrator", async () => {
    const { service, refreshKey, refreshCredits } = build({
      settings: SETTINGS,
    });
    await service.refreshForUser("u2");
    expect(refreshKey).toHaveBeenCalledWith("c1");
    expect(refreshCredits).not.toHaveBeenCalled();
  });

  it("refreshes credits for an administrator with a management key", async () => {
    const { service, refreshCredits } = build({ settings: SETTINGS });
    await service.refreshForUser("u1");
    expect(refreshCredits).toHaveBeenCalledWith("c1", "enc");
  });

  it("skips credits without a management key", async () => {
    const { service, refreshCredits } = build({
      settings: { ...SETTINGS, secretEncrypted: null },
    });
    await service.refreshForUser("u1");
    expect(refreshCredits).not.toHaveBeenCalled();
    const none = build({ settings: null });
    await none.service.refreshForUser("u1");
    expect(none.refreshCredits).not.toHaveBeenCalled();
  });
});

describe("setCreditDisplay", () => {
  it("refuses a non-administrator", async () => {
    const { service } = build({ settings: SETTINGS });
    await expect(
      service.setCreditDisplay("u2", "c1", { mode: "account" }),
    ).rejects.toThrow();
    await expect(
      service.setCreditDisplay("nobody", "c1", { mode: "account" }),
    ).rejects.toThrow();
  });

  it("saves the account display without a baseline", async () => {
    const { service, save } = build({ settings: SETTINGS });
    const update = await service.setCreditDisplay("u1", "c1", {
      mode: "account",
    });
    expect(update.isSaved).toBe(true);
    expect(save).toHaveBeenCalledWith("c1", null, "u1");
  });

  it("saves a manual display with the fresh usage as baseline", async () => {
    const { service, save } = build({ settings: SETTINGS });
    const update = await service.setCreditDisplay("u1", "c1", {
      mode: "manual",
      startAmount: 5,
    });
    expect(update.isSaved).toBe(true);
    expect(save).toHaveBeenCalledWith(
      "c1",
      { secretEncrypted: "enc", startAmount: 5, usageAtStart: 7 },
      "u1",
    );
  });

  it.each([
    { label: "no settings", options: { settings: null } },
    {
      label: "no management key",
      options: { settings: { ...SETTINGS, secretEncrypted: null } },
    },
    {
      label: "a failed read",
      options: {
        settings: SETTINGS,
        fresh: { status: "failed", reading: null },
      },
    },
    {
      label: "an empty reading",
      options: {
        settings: SETTINGS,
        fresh: { status: "reported", reading: null },
      },
    },
  ])("does not save a manual display with $label", async ({ options }) => {
    const { service, save } = build(options);
    const update = await service.setCreditDisplay("u1", "c1", {
      mode: "manual",
      startAmount: 5,
    });
    expect(update.isSaved).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it("fails when the stored balance changed meanwhile", async () => {
    const { service } = build({ settings: SETTINGS, saved: false });
    await expect(
      service.setCreditDisplay("u1", "c1", { mode: "account" }),
    ).rejects.toMatchObject({ code: "openrouter_balance_changed" });
  });
});
