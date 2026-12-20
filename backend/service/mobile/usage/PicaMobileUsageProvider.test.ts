import { describe, expect, it, vi } from "vitest";

import { PICA_MOBILE_MAXIMUM_USAGE_ACCOUNTS } from "@/definition/PicaMobileUsage";

import { PagesPicaMobileUsage } from "./PicaMobileUsageProvider";

import type { QuotaAccount } from "@/definition/AgentQuota";
import type { PicaMobileUsageServices } from "./PicaMobileUsageProvider";

/** The identity mapping keeps the provider's own decisions visible in the payload. */
vi.mock("./PicaMobileUsageMapping", () => ({
  toPicaMobileUsageAccount: (account: Record<string, unknown>) => ({
    ...account,
    ...(account["key"] === undefined
      ? {}
      : { openRouter: { key: account["key"] } }),
    plan: null,
    limit: null,
    groups: [],
  }),
}));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const session = { userId: "u1", sessionToken: "t" };
const validUser = { id: "u1", isActive: true, mustChangePassword: false };
const NOW = Date.parse("2026-06-01T12:00:00.000Z");
const ADMIN = {
  isAgent: true,
  isActive: true,
  hasAgentAdministratorRights: true,
};
const MEMBER = { isAgent: true, isActive: true };

function quota(
  id: string,
  provider = "claude_code",
  extra: Record<string, unknown> = {},
): QuotaAccount {
  return stub<QuotaAccount>({
    provider,
    connectionId: id,
    name: `name-${id}`,
    ...extra,
  });
}

function connection(id: string, provider = "claude_code"): unknown {
  return { id, provider, cliAccountLabel: null };
}

interface Setup {
  readonly usage: PagesPicaMobileUsage;
  readonly services: Record<string, ReturnType<typeof vi.fn>>;
  readonly clock: { value: number };
}

interface SetupOptions {
  readonly stored?: readonly QuotaAccount[];
  readonly connections?: readonly unknown[];
  readonly actor?: unknown;
  readonly order?: readonly string[];
  readonly refreshed?: (
    ...args: string[]
  ) => Promise<{ accounts: QuotaAccount[] }>;
  readonly users?: readonly unknown[];
  readonly scope?: unknown;
}

function setup(options: SetupOptions = {}): Setup {
  const clock = { value: NOW };
  const users = [...(options.users ?? [])];
  const getAuthenticatedUser = vi.fn(async () =>
    users.length > 0 ? users.shift() : validUser,
  );
  const scope =
    options.scope === undefined
      ? {
          viewer: { actor: options.actor ?? MEMBER },
          connections: options.connections ?? [],
        }
      : options.scope;
  const fns = {
    getAuthenticatedUser,
    listStoredForUser: vi.fn(async () => ({
      accounts: options.stored ?? [],
      readAt: "x",
    })),
    refreshForUser: vi.fn(
      options.refreshed ?? (async () => ({ accounts: [] })),
    ),
    viewFor: vi.fn(async () => scope),
    read: vi.fn(async () => ({ order: options.order ?? [] })),
  };
  const services = stub<PicaMobileUsageServices>({
    authService: { getAuthenticatedUser: fns.getAuthenticatedUser },
    quotaService: {
      listStoredForUser: fns.listStoredForUser,
      refreshForUser: fns.refreshForUser,
    },
    quotaConnectionAccess: { viewFor: fns.viewFor },
    quotaCardOrderService: { read: fns.read },
  });
  const usage = new PagesPicaMobileUsage(
    async () => services,
    () => clock.value,
  );
  return { usage, services: fns, clock };
}

const GET = { type: "usage_get", payload: {} } as const;

function refreshOf(connectionId: string): {
  readonly type: "usage_refresh";
  readonly payload: { readonly connectionId: string };
} {
  return { type: "usage_refresh", payload: { connectionId } };
}

function accountsOf(outcome: unknown): Record<string, unknown>[] {
  return (outcome as { payload: { accounts: Record<string, unknown>[] } })
    .payload.accounts;
}

describe("PagesPicaMobileUsage availability and session", () => {
  it("is available only with services", async () => {
    expect(await setup().usage.isAvailable()).toBe(true);
    const unavailable = new PagesPicaMobileUsage(async () => undefined);
    expect(await unavailable.isAvailable()).toBe(false);
    await expect(unavailable.answer(session, GET)).resolves.toEqual({
      kind: "unavailable",
    });
  });

  it("uses the server clock by default", async () => {
    const services = setup().services;
    const usage = new PagesPicaMobileUsage(async () =>
      stub<PicaMobileUsageServices>({
        authService: { getAuthenticatedUser: services.getAuthenticatedUser },
        quotaService: { listStoredForUser: services.listStoredForUser },
        quotaConnectionAccess: { viewFor: services.viewFor },
        quotaCardOrderService: { read: services.read },
      }),
    );
    const outcome = await usage.answer(session, GET);

    expect(outcome).toMatchObject({ kind: "ready" });
  });

  it("ends the session when the account does not hold", async () => {
    const { usage } = setup({ users: [null] });
    await expect(usage.answer(session, GET)).resolves.toEqual({
      kind: "sessionEnded",
    });
  });

  it("ends the session when the account ended while reading", async () => {
    const { usage } = setup({ users: [validUser, null] });
    await expect(usage.answer(session, GET)).resolves.toEqual({
      kind: "sessionEnded",
    });
  });

  it("ends the session when the account has no usage scope", async () => {
    const { usage } = setup({ scope: null });
    await expect(usage.answer(session, GET)).resolves.toEqual({
      kind: "sessionEnded",
    });
  });
});

describe("PagesPicaMobileUsage stored reads", () => {
  it("orders the cards and drops those of another provider", async () => {
    const { usage } = setup({
      stored: [
        quota("c4"),
        quota("c3"),
        quota("c1"),
        quota("c2"),
        quota("gone"),
        quota("wrong", "codex_cli"),
        quota("z", "zai_coding_plan"),
        quota("z2", "zai_coding_plan"),
      ],
      connections: [
        connection("c1"),
        connection("c2"),
        connection("c3"),
        connection("c4"),
        connection("wrong"),
        {
          id: "z",
          provider: "opencode",
          cliAccountLabel: "zai-coding-plan",
        },
        { id: "z2", provider: "opencode", cliAccountLabel: "other" },
      ],
      order: ["c2", "c1"],
    });
    const outcome = await usage.answer(session, GET);

    expect(outcome).toMatchObject({
      kind: "ready",
      payload: { readAt: new Date(NOW).toISOString() },
    });
    expect(accountsOf(outcome).map((card) => card.connectionId)).toEqual([
      "c2",
      "c1",
      "c3",
      "c4",
      "z",
    ]);
    expect(outcome).not.toHaveProperty("payload.connectionId");
  });

  it("keeps at most the maximum number of cards", async () => {
    const stored = Array.from(
      { length: PICA_MOBILE_MAXIMUM_USAGE_ACCOUNTS + 1 },
      (_, index) => quota(`c${String(index)}`),
    );
    const { usage } = setup({
      stored,
      connections: stored.map((card) => connection(card.connectionId)),
    });

    expect(accountsOf(await usage.answer(session, GET))).toHaveLength(
      PICA_MOBILE_MAXIMUM_USAGE_ACCOUNTS,
    );
  });

  it("shows OpenRouter credits to administrators only", async () => {
    const openRouter = quota("o1", "openrouter", {
      key: { status: "reported", reading: null },
      credits: { mode: "account", status: "reported", reading: null },
    });
    const options = {
      stored: [openRouter],
      connections: [connection("o1", "openrouter")],
    };
    const member = await setup({ ...options, actor: MEMBER }).usage.answer(
      session,
      GET,
    );
    const admin = await setup({ ...options, actor: ADMIN }).usage.answer(
      session,
      GET,
    );

    expect(accountsOf(member)[0]).not.toHaveProperty("credits");
    expect(accountsOf(admin)[0]).toHaveProperty("credits");
  });
});

describe("PagesPicaMobileUsage refresh", () => {
  const card = quota("c1", "claude_code", {
    status: { kind: "reported", at: "2026-06-01T11:00:00.000Z" },
  });

  it("answers an unknown connection with no card", async () => {
    const { usage, services } = setup({ connections: [connection("other")] });
    const outcome = await usage.answer(session, refreshOf("c1"));

    expect(outcome).toMatchObject({
      kind: "ready",
      payload: { connectionId: "c1", accounts: [] },
    });
    expect(services.refreshForUser).not.toHaveBeenCalled();
  });

  it("answers no card when the scope is gone", async () => {
    const { usage } = setup({ scope: null });
    await expect(usage.answer(session, refreshOf("c1"))).resolves.toEqual({
      kind: "sessionEnded",
    });
  });

  it("refreshes once, then answers from storage during the cooldown", async () => {
    const { usage, services, clock } = setup({
      connections: [connection("c1"), connection("c2")],
      refreshed: async () => ({ accounts: [card] }),
      stored: [
        card,
        quota("c2"),
        quota("c1", "claude_code", { key: { status: "reported" } }),
      ],
    });
    const first = await usage.answer(session, refreshOf("c1"));
    expect(accountsOf(first)).toEqual([
      expect.objectContaining({
        connectionId: "c1",
        status: { kind: "reported", at: "2026-06-01T11:00:00.000Z" },
      }),
    ]);
    expect(services.refreshForUser).toHaveBeenCalledWith("u1", "c1");

    clock.value += 1_000;
    const second = await usage.answer(session, refreshOf("c1"));
    expect(services.refreshForUser).toHaveBeenCalledTimes(1);
    expect(services.listStoredForUser).toHaveBeenCalledWith("u1", "c1");
    expect(accountsOf(second)).toHaveLength(1);
    expect(accountsOf(second)[0]).toMatchObject({
      status: { kind: "stored", at: "2026-06-01T11:00:00.000Z" },
    });

    clock.value += 20_000;
    await usage.answer(session, refreshOf("c1"));
    expect(services.refreshForUser).toHaveBeenCalledTimes(2);
  });

  it("keeps the cooldown of another connection while one has ended", async () => {
    const { usage, services, clock } = setup({
      connections: [connection("c1"), connection("c2")],
      stored: [quota("c1"), quota("c2")],
    });
    await usage.answer(session, refreshOf("c1"));
    clock.value += 10_000;
    await usage.answer(session, refreshOf("c2"));
    clock.value += 6_000;
    await usage.answer(session, refreshOf("c2"));

    expect(services.refreshForUser).toHaveBeenCalledTimes(2);
  });
});

describe("PagesPicaMobileUsage refresh of OpenRouter and stored cards", () => {
  it("reads the stored card of the caller for OpenRouter", async () => {
    const openRouter = quota("o1", "openrouter", {
      key: { status: "reported", reading: null },
    });
    const invalid = quota("o1", "openrouter", {
      key: { status: "invalid_key", reading: null },
    });
    const { usage, services } = setup({
      connections: [connection("o1", "openrouter")],
      refreshed: async () => ({ accounts: [openRouter] }),
      stored: [invalid, openRouter],
    });
    const outcome = await usage.answer(session, refreshOf("o1"));

    expect(services.listStoredForUser).toHaveBeenCalledWith("u1", "o1");
    expect(accountsOf(outcome)).toHaveLength(1);
    expect(accountsOf(outcome)[0]).toMatchObject({
      key: { status: "invalid_key" },
    });
  });

  it("marks a cooled-down OpenRouter key as stored", async () => {
    const openRouter = quota("o1", "openrouter", {
      key: { status: "reported", reading: null },
    });
    const { usage } = setup({
      connections: [connection("o1", "openrouter")],
      stored: [openRouter],
    });
    await usage.answer(session, refreshOf("o1"));
    const outcome = await usage.answer(session, refreshOf("o1"));

    expect(accountsOf(outcome)[0]).toMatchObject({
      openRouter: { key: { status: "stored" } },
    });
  });

  it("leaves a cooled-down OpenRouter card with an invalid key unchanged", async () => {
    const invalid = quota("o1", "openrouter", {
      key: { status: "invalid_key", reading: null },
    });
    const { usage } = setup({
      connections: [connection("o1", "openrouter")],
      stored: [invalid],
    });
    await usage.answer(session, refreshOf("o1"));
    const outcome = await usage.answer(session, refreshOf("o1"));

    expect(accountsOf(outcome)[0]).toMatchObject({
      openRouter: { key: { status: "invalid_key" } },
    });
  });

  it("leaves a cooled-down card without status or key unchanged", async () => {
    const plain = quota("c1");
    const { usage } = setup({
      connections: [connection("c1")],
      stored: [plain],
    });
    await usage.answer(session, refreshOf("c1"));
    const outcome = await usage.answer(session, refreshOf("c1"));

    expect(accountsOf(outcome)[0]).not.toHaveProperty("status");
  });

  it("describes a stored status that never answered", async () => {
    const failed = quota("c1", "claude_code", {
      status: { kind: "failed", lastSuccessAt: "2026-05-01T00:00:00.000Z" },
    });
    const signedOut = quota("c1", "claude_code", {
      status: { kind: "signed_out" },
    });
    for (const [stored, at] of [
      [failed, "2026-05-01T00:00:00.000Z"],
      [signedOut, null],
    ] as const) {
      const { usage } = setup({
        connections: [connection("c1")],
        stored: [stored],
      });
      await usage.answer(session, refreshOf("c1"));
      const outcome = await usage.answer(session, refreshOf("c1"));

      expect(accountsOf(outcome)[0]).toMatchObject({
        status: { kind: "stored", at },
      });
    }
  });
});

describe("PagesPicaMobileUsage refresh queries", () => {
  const card = quota("c1");

  it("joins equal refreshes into one query", async () => {
    let finish: (value: { accounts: QuotaAccount[] }) => void = () => undefined;
    const { usage, services } = setup({
      connections: [connection("c1")],
      refreshed: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    const first = usage.answer(session, refreshOf("c1"));
    const second = usage.answer(session, refreshOf("c1"));
    await vi.waitFor(() => {
      expect(services.refreshForUser).toHaveBeenCalledTimes(1);
    });
    finish({ accounts: [card] });
    await Promise.all([first, second]);

    expect(services.refreshForUser).toHaveBeenCalledTimes(1);
  });

  it("frees the slot and starts the cooldown after a failed query", async () => {
    const failure = new Error("down");
    const { usage, services } = setup({
      connections: [connection("c1")],
      refreshed: async () => {
        throw failure;
      },
    });

    await expect(usage.answer(session, refreshOf("c1"))).rejects.toBe(failure);
    await expect(usage.answer(session, refreshOf("c1"))).resolves.toMatchObject(
      { kind: "ready" },
    );
    expect(services.refreshForUser).toHaveBeenCalledTimes(1);
  });

  it("queues queries beyond four at once and passes the slot on", async () => {
    const finishers = new Map<string, () => void>();
    const ids = ["a", "b", "c", "d", "e"];
    const connections = ids.map((id) => connection(id));
    const { usage, services } = setup({
      connections,
      refreshed: (...args) =>
        new Promise((resolve) => {
          finishers.set(args[1] ?? "", () => {
            resolve({ accounts: [] });
          });
        }),
    });
    const answers = ids.map((id) => usage.answer(session, refreshOf(id)));
    await vi.waitFor(() => {
      expect(finishers.size).toBe(4);
    });
    expect(services.refreshForUser).toHaveBeenCalledTimes(4);

    finishers.get("a")?.();
    await vi.waitFor(() => {
      expect(finishers.size).toBe(5);
    });
    for (const finish of finishers.values()) finish();
    await Promise.all(answers);

    expect(services.refreshForUser).toHaveBeenCalledTimes(5);
  });
});
