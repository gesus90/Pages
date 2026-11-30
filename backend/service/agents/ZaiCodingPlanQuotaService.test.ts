import { beforeEach, describe, expect, it, vi } from "vitest";

import { ZAI_CODING_PLAN_PROVIDER } from "@/definition/AgentConnection";

import { ZaiCodingPlanQuotaService } from "./ZaiCodingPlanQuotaService";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { QuotaAccount } from "@/definition/AgentQuota";
import type {
  ZaiCodingPlanQuotaAccount,
  ZaiCodingPlanQuotaWindow,
} from "@/definition/ZaiCodingPlanQuota";
import type { QuotaProbeOutcome } from "./ProviderQuotaProbe";
import type { ZaiCodingPlanReading } from "./ZaiCodingPlanQuotaProbe";

const usableFor = vi.hoisted(() => vi.fn());
vi.mock("./QuotaConnectionAccess", () => ({
  QuotaConnectionAccess: class {
    public usableFor = usableFor;
  },
}));

const NOW = new Date("2026-06-01T00:00:00.000Z");
const REPORTED = "2026-05-31T00:00:00.000Z";

function accountAt(
  accounts: readonly QuotaAccount[],
  index: number,
): ZaiCodingPlanQuotaAccount {
  const account = accounts[index];
  if (account?.provider !== "zai_coding_plan") {
    throw new Error(`Expected a Z.AI card at index ${index}.`);
  }
  return account;
}

function conn(
  id: string,
  name: string,
  overrides: Partial<AgentConnectionRecord> = {},
): AgentConnectionRecord {
  return {
    id,
    name,
    cliAccountLabel: ZAI_CODING_PLAN_PROVIDER,
    cliLoggedInAt: "2026-05-01T00:00:00.000Z",
    ...overrides,
  } as unknown as AgentConnectionRecord;
}

function windowAt(resetsAt: string | null): ZaiCodingPlanQuotaWindow {
  return {
    key: "w",
    measure: "tokens",
    length: null,
    usedPercent: 10,
    used: null,
    limit: null,
    remaining: null,
    resetsAt,
  } as unknown as ZaiCodingPlanQuotaWindow;
}

function reading(windows: ZaiCodingPlanQuotaWindow[]): ZaiCodingPlanReading {
  return {
    reportedAt: REPORTED,
    usage: { plan: "pro", windows, unreadableCount: 2 },
  };
}

function build(clock: (() => Date) | null = () => NOW): {
  service: ZaiCodingPlanQuotaService;
  refresh: ReturnType<typeof vi.fn>;
  latest: ReturnType<typeof vi.fn>;
  latestFailure: ReturnType<typeof vi.fn>;
} {
  const refresh = vi.fn((): Promise<QuotaProbeOutcome> =>
    Promise.resolve({ status: "read" }),
  );
  const latest = vi.fn((): ZaiCodingPlanReading | null => null);
  const latestFailure = vi.fn((): QuotaProbeOutcome | null => null);
  const service = new ZaiCodingPlanQuotaService({
    connections: {} as unknown as never,
    authorization: {} as unknown as never,
    groups: {} as unknown as never,
    probe: { refresh, latest, latestFailure },
    clock: clock ?? undefined,
  });
  return { service, refresh, latest, latestFailure };
}

beforeEach(() => {
  usableFor.mockReset();
});

describe("ZaiCodingPlanQuotaService", () => {
  it("lists stored cards sorted by name, only for Coding Plan keys", async () => {
    usableFor.mockResolvedValue([
      conn("b", "Beta"),
      conn("x", "Zen", { cliAccountLabel: "other" }),
      conn("a", "Alpha"),
    ]);
    const { service, refresh, latest } = build();
    latest.mockReturnValue(
      reading([windowAt("2026-07-01T00:00:00.000Z"), windowAt(null)]),
    );

    const snapshot = await service.listStoredForUser("u1");

    expect(refresh).not.toHaveBeenCalled();
    expect(usableFor).toHaveBeenCalledWith("u1", "opencode", undefined);
    expect(snapshot.readAt).toBe(NOW.toISOString());
    expect(snapshot.accounts.map((account) => account.name)).toEqual([
      "Alpha",
      "Beta",
    ]);
    expect(snapshot.accounts[0]).toMatchObject({
      plan: "pro",
      unreadableCount: 2,
      status: { kind: "stored", at: REPORTED },
    });
    expect(accountAt(snapshot.accounts, 0).windows).toHaveLength(2);
  });

  it("uses a card without kept figures and the real clock by default", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    const { service } = build(null);

    const snapshot = await service.listStoredForUser("u1");

    expect(snapshot.accounts[0]).toMatchObject({
      plan: null,
      windows: [],
      unreadableCount: 0,
    });
    expect(Number.isNaN(Date.parse(snapshot.readAt))).toBe(false);
  });

  it("shows a signed-out connection without plan and windows", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha", { cliLoggedInAt: null })]);
    const { service, latest } = build();
    latest.mockReturnValue(reading([windowAt(null)]));

    const [account] = (await service.listStoredForUser("u1")).accounts;

    expect(account).toMatchObject({
      status: { kind: "signed_out" },
      plan: null,
      windows: [],
      unreadableCount: 0,
    });
  });
});

describe("ZaiCodingPlanQuotaService queries", () => {
  it("asks Z.AI about every connection and uses the outcomes", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha"), conn("b", "Beta")]);
    const { service, refresh, latest, latestFailure } = build();
    refresh.mockResolvedValueOnce({ status: "read" });
    refresh.mockResolvedValueOnce({
      status: "failed",
      errorCode: "cli_check_failed",
    });
    latest.mockReturnValue(reading([windowAt(null)]));
    latestFailure.mockReturnValue(null);

    const { accounts } = await service.listForUser("u1");

    expect(refresh).toHaveBeenCalledTimes(2);
    expect(
      accounts.map((_, index) => accountAt(accounts, index).status.kind),
    ).toEqual(["reported", "failed"]);
  });

  it("answers an empty reading with no windows", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    const { service, latest } = build();
    latest.mockReturnValue(reading([]));

    const { accounts } = await service.listForUser("u1");

    expect(accountAt(accounts, 0).status.kind).toBe("no_windows");
  });

  it("refreshes one connection", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    const { service, refresh } = build();

    const { accounts } = await service.refreshForUser("u1", "a");

    expect(usableFor).toHaveBeenCalledWith("u1", "opencode", "a");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(accounts).toHaveLength(1);
  });

  it("returns no account for a connection the person may not use", async () => {
    usableFor.mockResolvedValue([]);
    const { service, refresh } = build();

    const snapshot = await service.refreshForUser("u1", "a");

    expect(snapshot.accounts).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("keeps windows valid at the last answer after a failed query", async () => {
    usableFor.mockResolvedValue([conn("a", "Alpha")]);
    const { service, latest, latestFailure } = build();
    latest.mockReturnValue(reading([windowAt("2026-05-31T12:00:00.000Z")]));
    latestFailure.mockReturnValue({
      status: "failed",
      errorCode: "cli_check_failed",
    });

    const { accounts } = await service.listStoredForUser("u1");

    expect(accountAt(accounts, 0).windows).toHaveLength(1);
    expect(accountAt(accounts, 0).status).toEqual({
      kind: "failed",
      lastSuccessAt: REPORTED,
    });
  });
});
