import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { CodexQuotaService } from "./CodexQuotaService";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { QuotaSnapshot } from "@/definition/AgentQuota";
import type { CodexQuotaAccount } from "@/definition/CodexQuota";
import type { QuotaProbeOutcome } from "./ProviderQuotaProbe";

const usableFor = vi.hoisted(() => vi.fn());
const isAdministrator = vi.hoisted(() => vi.fn());
vi.mock("./QuotaConnectionAccess", () => ({
  QuotaConnectionAccess: class {
    public usableFor = usableFor;
    public isAdministrator = isAdministrator;
  },
}));

const NOW = new Date("2026-06-01T00:00:00.000Z");
const FUTURE = "2026-07-01T00:00:00.000Z";
const PAST = "2026-05-01T00:00:00.000Z";
const REPORTED = "2026-05-31T00:00:00.000Z";

function accountAt(snapshot: QuotaSnapshot, index: number): CodexQuotaAccount {
  const account = snapshot.accounts[index];
  if (account?.provider !== "codex_cli") {
    throw new Error(`Expected a Codex card at index ${index}.`);
  }
  return account;
}

function conn(id: string, name: string): AgentConnectionRecord {
  return { id, name } as unknown as AgentConnectionRecord;
}

interface Fixture {
  readonly service: CodexQuotaService;
  readonly list: Mock;
  readonly refresh: Mock;
  readonly latestFailure: Mock;
}

function fixture(clock: (() => Date) | null = () => NOW): Fixture {
  const list = vi.fn(async () => new Map<string, unknown>());
  const refresh = vi.fn(async (): Promise<QuotaProbeOutcome> => ({
    status: "read",
  }));
  const latestFailure = vi.fn((): QuotaProbeOutcome | null => null);
  const service = new CodexQuotaService({
    connections: { codexQuotas: () => ({ list }) },
    authorization: {},
    groups: {},
    probe: { refresh, latestFailure },
    clock: clock ?? undefined,
  } as unknown as never);
  return { service, list, refresh, latestFailure };
}

beforeEach(() => {
  usableFor.mockReset();
  isAdministrator.mockReset();
});

describe("CodexQuotaService", () => {
  it("answers no cards without connections", async () => {
    usableFor.mockResolvedValue([]);
    const { service, list } = fixture();
    await expect(service.listStoredForUser("u")).resolves.toEqual({
      accounts: [],
      readAt: NOW.toISOString(),
    });
    expect(list).not.toHaveBeenCalled();
  });

  it("lists stored cards sorted, hiding expired windows", async () => {
    usableFor.mockResolvedValue([conn("b", "Beta"), conn("a", "Alpha")]);
    const { service, list } = fixture();
    list.mockResolvedValue(
      new Map([
        [
          "a",
          {
            reportedAt: REPORTED,
            plan: "pro",
            isLimitReached: true,
            windows: [
              { kind: "secondary", resetsAt: FUTURE },
              { kind: "primary", resetsAt: FUTURE },
              { kind: "primary", resetsAt: PAST },
            ],
          },
        ],
      ]),
    );
    const snapshot = await service.listStoredForUser("u");
    expect(snapshot.accounts.map((account) => account.name)).toEqual([
      "Alpha",
      "Beta",
    ]);
    const first = accountAt(snapshot, 0);
    const second = accountAt(snapshot, 1);
    expect(first.windows.map((entry) => entry.kind)).toEqual([
      "primary",
      "secondary",
    ]);
    expect(first.status).toEqual({ kind: "stored", at: REPORTED });
    expect(second.windows).toEqual([]);
    expect(usableFor).toHaveBeenCalledWith("u", "codex_cli", undefined);
  });

  it("queries every connection and clears signed-out cards", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    const { service, list, refresh } = fixture(null);
    refresh.mockResolvedValue({ status: "signed_out" });
    list.mockResolvedValue(
      new Map([
        [
          "a",
          {
            reportedAt: null,
            plan: "pro",
            isLimitReached: true,
            windows: [
              { kind: "primary", resetsAt: "2999-01-01T00:00:00.000Z" },
            ],
          },
        ],
      ]),
    );
    const snapshot = await service.listForUser("u");
    const card = accountAt(snapshot, 0);
    expect(card.status).toEqual({ kind: "signed_out" });
    expect(card.windows).toEqual([]);
    expect(card.isLimitReached).toBe(false);
    expect(card.plan).toBeNull();
  });
});

describe("CodexQuotaService (more)", () => {
  it("falls back to the latest missed reading", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    const { service, latestFailure } = fixture();
    latestFailure.mockReturnValue({
      status: "failed",
      errorCode: "cli_check_failed",
    });
    const snapshot = await service.listStoredForUser("u");
    expect(accountAt(snapshot, 0).status).toEqual({
      kind: "failed",
      lastSuccessAt: null,
    });
  });

  it("refreshes one connection", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    const { service, refresh } = fixture();
    const snapshot = await service.refreshForUser("u", "a");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(usableFor).toHaveBeenCalledWith("u", "codex_cli", "a");
    expect(snapshot.accounts).toHaveLength(1);
  });

  it("answers no account for an unusable connection", async () => {
    usableFor.mockResolvedValue([]);
    const { service, refresh } = fixture();
    const snapshot = await service.refreshForUser("u", "x");
    expect(snapshot.accounts).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("defaults the card figures without a stored record", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    const { service } = fixture();
    const snapshot = await service.listStoredForUser("u");
    expect(accountAt(snapshot, 0).windows).toEqual([]);
  });
});

describe("CodexQuotaService reset credits", () => {
  it("names the stored reset credits and whether an administrator may redeem", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    isAdministrator.mockResolvedValue(true);
    const { service, list } = fixture();
    list.mockResolvedValue(
      new Map([
        [
          "a",
          {
            reportedAt: REPORTED,
            plan: null,
            isLimitReached: false,
            windows: [],
            resetCredits: { availableCount: 2, expiresAt: FUTURE },
          },
        ],
      ]),
    );
    const card = accountAt(await service.listStoredForUser("admin"), 0);
    expect(card.resetCredits).toEqual({
      availableCount: 2,
      expiresAt: FUTURE,
      canRedeem: true,
    });
    expect(isAdministrator).toHaveBeenCalledWith("admin");
    expect(card.plan).toBeNull();
    isAdministrator.mockResolvedValue(false);
    const other = accountAt(await service.listStoredForUser("user"), 0);
    expect(other.resetCredits?.canRedeem).toBe(false);
  });

  it("hides expired reset credits and reads no right without a credit", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha"), conn("b", "Beta")]);
    const { service, list } = fixture();
    list.mockResolvedValue(
      new Map([
        [
          "a",
          {
            reportedAt: REPORTED,
            plan: "pro",
            isLimitReached: false,
            windows: [],
            resetCredits: { availableCount: 0, expiresAt: null },
          },
        ],
        [
          "b",
          {
            reportedAt: REPORTED,
            plan: "pro",
            isLimitReached: false,
            windows: [],
          },
        ],
      ]),
    );
    const snapshot = await service.listStoredForUser("admin");
    expect(accountAt(snapshot, 0).resetCredits).toBeUndefined();
    expect(accountAt(snapshot, 1).resetCredits).toBeUndefined();
    expect(isAdministrator).not.toHaveBeenCalled();
  });

  it("shows no reset credits on a signed-out card", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    isAdministrator.mockResolvedValue(true);
    const { service, list, refresh } = fixture();
    refresh.mockResolvedValue({ status: "signed_out" });
    list.mockResolvedValue(
      new Map([
        [
          "a",
          {
            reportedAt: REPORTED,
            plan: "pro",
            isLimitReached: false,
            windows: [],
            resetCredits: { availableCount: 1, expiresAt: null },
          },
        ],
      ]),
    );
    const card = accountAt(await service.listForUser("admin"), 0);
    expect(card.resetCredits).toBeUndefined();
  });
});
