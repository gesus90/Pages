import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AntigravityQuotaService } from "./AntigravityQuotaService";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { QuotaSnapshot } from "@/definition/AgentQuota";
import type { AntigravityQuotaAccount } from "@/definition/AntigravityQuota";
import type { QuotaProbeOutcome } from "./ProviderQuotaProbe";

const usableFor = vi.hoisted(() => vi.fn());
vi.mock("./QuotaConnectionAccess", () => ({
  QuotaConnectionAccess: class {
    public usableFor = usableFor;
  },
}));

const NOW = new Date("2026-06-01T00:00:00.000Z");
const FUTURE = "2026-07-01T00:00:00.000Z";
const PAST = "2026-05-01T00:00:00.000Z";

function conn(id: string, name: string): AgentConnectionRecord {
  return { id, name } as unknown as AgentConnectionRecord;
}

function accountAt(
  snapshot: QuotaSnapshot,
  index: number,
): AntigravityQuotaAccount {
  const account = snapshot.accounts[index];
  if (account?.provider !== "antigravity") {
    throw new Error(`Expected an Antigravity card at index ${index}.`);
  }
  return account;
}

function windowAt(resetsAt: string | null): {
  resetsAt: string | null;
  remainingFraction: number;
} {
  return { resetsAt, remainingFraction: 0.5 };
}

interface Fixture {
  readonly service: AntigravityQuotaService;
  readonly list: Mock;
  readonly refresh: Mock;
  readonly latestMissedReading: Mock;
}

function fixture(clock: (() => Date) | null = () => NOW): Fixture {
  const list = vi.fn(async () => new Map<string, unknown>());
  const refresh = vi.fn(async (): Promise<QuotaProbeOutcome> => ({
    status: "read",
  }));
  const latestMissedReading = vi.fn((): QuotaProbeOutcome | null => null);
  const service = new AntigravityQuotaService({
    connections: { antigravityQuotas: () => ({ list }) },
    authorization: {},
    groups: {},
    probe: { refresh, latestMissedReading },
    clock: clock ?? undefined,
  } as unknown as never);
  return { service, list, refresh, latestMissedReading };
}

describe("AntigravityQuotaService", () => {
  beforeEach(() => {
    usableFor.mockReset();
  });

  it("answers no cards without connections", async () => {
    usableFor.mockResolvedValue([]);
    const { service, list } = fixture();
    await expect(service.listStoredForUser("u")).resolves.toEqual({
      accounts: [],
      readAt: NOW.toISOString(),
    });
    expect(list).not.toHaveBeenCalled();
  });

  it("lists stored cards sorted with status from the record", async () => {
    usableFor.mockResolvedValue([conn("b", "Beta"), conn("a", "Alpha")]);
    const { service, list } = fixture();
    list.mockResolvedValue(
      new Map([
        [
          "a",
          {
            reportedAt: "2026-05-31T00:00:00.000Z",
            groups: [
              { name: "G", windows: [windowAt(FUTURE), windowAt(PAST)] },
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
    expect(accountAt(snapshot, 0).groups).toHaveLength(1);
    expect(accountAt(snapshot, 0).groups[0]?.windows).toHaveLength(1);
    expect(accountAt(snapshot, 0).status).toEqual({
      kind: "stored",
      at: "2026-05-31T00:00:00.000Z",
    });
    expect(accountAt(snapshot, 1).groups).toEqual([]);
    expect(usableFor).toHaveBeenCalledWith("u", "antigravity", undefined);
  });

  it("queries every connection and reports signed-out cards without groups", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    const { service, list, refresh } = fixture(null);
    refresh.mockResolvedValue({ status: "signed_out" });
    list.mockResolvedValue(
      new Map([
        [
          "a",
          {
            reportedAt: null,
            groups: [{ name: "G", windows: [windowAt(null)] }],
          },
        ],
      ]),
    );
    const snapshot = await service.listForUser("u");
    expect(accountAt(snapshot, 0).status).toEqual({ kind: "signed_out" });
    expect(accountAt(snapshot, 0).groups).toEqual([]);
  });

  it("falls back to the latest missed reading", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    const { service, latestMissedReading } = fixture();
    latestMissedReading.mockReturnValue({ status: "busy" });
    const snapshot = await service.listStoredForUser("u");
    expect(accountAt(snapshot, 0).status).toEqual({
      kind: "skipped",
      lastSuccessAt: null,
    });
  });

  it("refreshes one connection", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    const { service, refresh } = fixture();
    const snapshot = await service.refreshForUser("u", "a");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(usableFor).toHaveBeenCalledWith("u", "antigravity", "a");
    expect(accountAt(snapshot, 0).status).toEqual({
      kind: "failed",
      lastSuccessAt: null,
    });
  });

  it("answers no account for an unusable connection", async () => {
    usableFor.mockResolvedValue([]);
    const { service, refresh } = fixture();
    const snapshot = await service.refreshForUser("u", "x");
    expect(snapshot.accounts).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
  });
});
