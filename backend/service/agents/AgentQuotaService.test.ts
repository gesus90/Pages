import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentQuotaService } from "./AgentQuotaService";

import type { QuotaSnapshot } from "@/definition/AgentQuota";

function snap(names: string[], readAt: string): QuotaSnapshot {
  return {
    accounts: names.map((name) => ({ name })),
    readAt,
  } as unknown as QuotaSnapshot;
}

interface ProviderMock {
  readonly listStoredForUser: Mock;
  readonly listForUser: Mock;
  readonly refreshForUser: Mock;
}

function provider(names: string[], readAt: string): ProviderMock {
  const value = snap(names, readAt);
  return {
    listStoredForUser: vi.fn(async () => value),
    listForUser: vi.fn(async () => value),
    refreshForUser: vi.fn(async () => value),
  };
}

interface Fixture {
  readonly service: AgentQuotaService;
  readonly openRouter: Record<string, Mock>;
  readonly claude: ProviderMock;
  readonly addPace: Mock;
}

function fixture(): Fixture {
  const openRouter = {
    listStoredForUser: vi.fn(async () =>
      snap(["Delta"], "2026-01-01T00:00:00.000Z"),
    ),
    refreshForUser: vi.fn(async () => snap([], "2026-01-01T00:00:00.000Z")),
    setCreditDisplay: vi.fn(async () => ({ updated: true })),
  };
  const addPace = vi.fn(async (snapshot: QuotaSnapshot) => snapshot);
  const claude = provider(["Charlie"], "2026-01-03T00:00:00.000Z");
  const codex = provider(["Alpha"], "2026-01-04T00:00:00.000Z");
  const antigravity = provider(["Bravo"], "2026-01-01T00:00:00.000Z");
  const zaiCodingPlan = provider(["Echo"], "2026-01-01T12:00:00.000Z");
  const service = new AgentQuotaService({
    measurements: { addPace },
    claude,
    codex,
    antigravity,
    openRouter,
    zaiCodingPlan,
  } as unknown as never);
  return { service, openRouter, claude, addPace };
}

const MERGED = ["Alpha", "Bravo", "Charlie", "Delta", "Echo"];

describe("AgentQuotaService", () => {
  it("merges the stored cards of all providers", async () => {
    const { service, addPace } = fixture();
    const result = await service.listStoredForUser("u");
    expect(result.accounts.map((account) => account.name)).toEqual(MERGED);
    expect(result.readAt).toBe("2026-01-04T00:00:00.000Z");
    expect(addPace).toHaveBeenCalledTimes(1);
  });

  it("asks every provider on a full list", async () => {
    const { service, openRouter, claude } = fixture();
    const result = await service.listForUser("u");
    expect(result.accounts.map((account) => account.name)).toEqual(MERGED);
    expect(claude.listForUser).toHaveBeenCalledWith("u");
    expect(openRouter.refreshForUser).toHaveBeenCalledWith("u");
  });

  it("refreshes one connection", async () => {
    const { service, openRouter, claude } = fixture();
    const result = await service.refreshForUser("u", "c");
    expect(result.accounts).toHaveLength(5);
    expect(claude.refreshForUser).toHaveBeenCalledWith("u", "c");
    expect(openRouter.listStoredForUser).toHaveBeenCalledWith("u", "c");
  });

  it("delegates the balance display", async () => {
    const { service, openRouter } = fixture();
    const display = "credits" as never;
    await expect(
      service.setOpenRouterBalanceDisplay("u", "c", display),
    ).resolves.toEqual({ updated: true });
    expect(openRouter.setCreditDisplay).toHaveBeenCalledWith("u", "c", display);
  });
});
