import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { ClaudeQuotaService } from "./ClaudeQuotaService";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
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
const REPORTED = "2026-05-31T00:00:00.000Z";

function conn(id: string, name: string): AgentConnectionRecord {
  return { id, name } as unknown as AgentConnectionRecord;
}

interface Fixture {
  readonly service: ClaudeQuotaService;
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
  const service = new ClaudeQuotaService({
    connections: { quotas: () => ({ list }) },
    authorization: {},
    groups: {},
    probe: { refresh, latestFailure },
    clock: clock ?? undefined,
  } as unknown as never);
  return { service, list, refresh, latestFailure };
}

beforeEach(() => {
  usableFor.mockReset();
});

describe("ClaudeQuotaService", () => {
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
            plan: "max",
            windows: [
              { kind: "seven_day", resetsAt: FUTURE },
              { kind: "five_hour", resetsAt: FUTURE },
              { kind: "five_hour", resetsAt: PAST },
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
    const [first, second] = snapshot.accounts as unknown as Array<{
      windows: Array<{ kind: string }>;
      status: unknown;
    }>;
    expect(first?.windows.map((entry) => entry.kind)).toEqual([
      "five_hour",
      "seven_day",
    ]);
    expect(first?.status).toEqual({ kind: "stored", at: REPORTED });
    expect(second?.windows).toEqual([]);
    expect(usableFor).toHaveBeenCalledWith("u", "claude_code", undefined);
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
            plan: "max",
            windows: [
              { kind: "five_hour", resetsAt: "2999-01-01T00:00:00.000Z" },
            ],
          },
        ],
      ]),
    );
    const snapshot = await service.listForUser("u");
    const [card] = snapshot.accounts as unknown as Array<{
      windows: unknown[];
      status: unknown;
      plan: unknown;
    }>;
    expect(card?.status).toEqual({ kind: "signed_out" });
    expect(card?.windows).toEqual([]);
  });
});

describe("ClaudeQuotaService (more)", () => {
  it("falls back to the latest missed reading", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    const { service, latestFailure } = fixture();
    latestFailure.mockReturnValue({
      status: "failed",
      errorCode: "cli_check_failed",
    });
    const snapshot = await service.listStoredForUser("u");
    expect(snapshot.accounts[0]?.status).toEqual({
      kind: "failed",
      lastSuccessAt: null,
    });
  });

  it("refreshes one connection", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    const { service, refresh } = fixture();
    const snapshot = await service.refreshForUser("u", "a");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(usableFor).toHaveBeenCalledWith("u", "claude_code", "a");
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
    expect(snapshot.accounts[0]?.windows).toEqual([]);
  });
});
