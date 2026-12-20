import { describe, expect, it } from "vitest";

import { toPicaMobileUsageAccount } from "./PicaMobileUsageMapping";

import type { QuotaAccount } from "@/definition/AgentQuota";
import type { QuotaPace } from "@/definition/QuotaForecast";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const NOW = new Date("2026-06-01T12:00:00.000Z");
const FUTURE = "2026-06-01T14:00:00.000Z";
const PAST = "2026-06-01T10:00:00.000Z";

function pace(rate: number | null, isNewWindow = false): QuotaPace {
  return {
    measuredAt: NOW.getTime(),
    rate,
    isNewWindow,
    wasDepleting: false,
  };
}

function claude(overrides: Record<string, unknown>): QuotaAccount {
  return stub<QuotaAccount>({
    provider: "claude_code",
    connectionId: "c1",
    name: "Claude",
    plan: "max",
    windows: [],
    status: { kind: "reported", at: PAST },
    ...overrides,
  });
}

function claudeWindow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: "five_hour",
    usedPercentage: 50,
    resetsAt: FUTURE,
    ...overrides,
  };
}

function forecastsOf(account: QuotaAccount): unknown[] {
  return (toPicaMobileUsageAccount(account, NOW).groups[0]?.windows ?? []).map(
    (window) => window.forecast,
  );
}

describe("toPicaMobileUsageAccount for Claude", () => {
  it("projects windows with every forecast kind", () => {
    const forecastOf = (window: Record<string, unknown>): unknown =>
      forecastsOf(claude({ windows: [claudeWindow(window)] }))[0];

    expect(forecastOf({ pace: pace(0.00001) })).toEqual({
      kind: "depleting",
      timeToEmptyMs: 5_000_000,
    });
    expect(forecastOf({ pace: pace(0.000001) })).toMatchObject({
      kind: "enough",
    });
    expect(forecastOf({ pace: pace(0) })).toEqual({ kind: "steady" });
    expect(forecastOf({ pace: pace(null, true) })).toEqual({
      kind: "newWindow",
    });
    expect(forecastOf({ pace: pace(null) })).toEqual({ kind: "collecting" });
    expect(forecastOf({ usedPercentage: 100, pace: pace(0.1) })).toEqual({
      kind: "hidden",
    });
  });

  it("maps used percentages to remaining percentages", () => {
    const account = toPicaMobileUsageAccount(
      claude({
        windows: [
          claudeWindow({ usedPercentage: 99.8 }),
          claudeWindow({ usedPercentage: 0, kind: "seven_day" }),
        ],
      }),
      NOW,
    );

    expect(account).toMatchObject({
      connectionId: "c1",
      provider: "claude_code",
      name: "Claude",
      plan: "max",
      limit: null,
      status: { kind: "reported" },
    });
    expect(account.groups[0]?.windows.map((w) => w.remainingPercent)).toEqual([
      1, 100,
    ]);
    expect(account.groups[0]?.windows[1]).toMatchObject({
      key: "seven_day",
      durationMinutes: 10_080,
      target: 1,
    });
  });

  it("reports no windows when the answered windows have all ended", () => {
    const account = toPicaMobileUsageAccount(
      claude({ windows: [claudeWindow({ resetsAt: PAST })] }),
      NOW,
    );

    expect(account.status).toEqual({ kind: "no_windows", at: PAST });
    expect(account.groups[0]?.windows).toEqual([]);
  });

  it("keeps the last windows of a failed query and hides their forecast", () => {
    const account = toPicaMobileUsageAccount(
      claude({
        status: { kind: "failed", lastSuccessAt: PAST },
        windows: [
          claudeWindow({ pace: pace(0) }),
          claudeWindow({ resetsAt: PAST }),
        ],
      }),
      NOW,
    );

    expect(account.groups[0]?.windows.map((w) => w.forecast)).toEqual([
      { kind: "hidden" },
      { kind: "hidden" },
    ]);
  });

  it("shows no windows for a signed-out connection", () => {
    const account = toPicaMobileUsageAccount(
      claude({ status: { kind: "signed_out" }, windows: [claudeWindow()] }),
      NOW,
    );

    expect(account.groups[0]?.windows).toEqual([]);
  });

  it("names the execution location of the card", () => {
    const account = toPicaMobileUsageAccount(
      claude({ executionLocation: "remote" }),
      NOW,
    );

    expect(account.executionLocation).toBe("remote");
    expect(toPicaMobileUsageAccount(claude({}), NOW)).not.toHaveProperty(
      "executionLocation",
    );
  });
});

function codex(overrides: Record<string, unknown>): QuotaAccount {
  return stub<QuotaAccount>({
    provider: "codex_cli",
    connectionId: "c2",
    name: "Codex",
    plan: "plus",
    windows: [],
    isLimitReached: false,
    status: { kind: "reported", at: PAST },
    ...overrides,
  });
}

function codexWindow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: "primary",
    usedPercent: 40,
    durationMinutes: 300,
    resetsAt: FUTURE,
    ...overrides,
  };
}

describe("toPicaMobileUsageAccount for Codex", () => {
  it("projects windows without a limit", () => {
    const account = toPicaMobileUsageAccount(
      codex({ windows: [codexWindow()] }),
      NOW,
    );

    expect(account.plan).toBe("plus");
    expect(account.limit).toBeNull();
    expect(account.groups[0]?.windows[0]).toMatchObject({
      key: "primary",
      kind: "primary",
      remainingPercent: 60,
    });
  });

  it("reports the limit of a reached or exhausted window", () => {
    const reached = toPicaMobileUsageAccount(
      codex({ isLimitReached: true, windows: [codexWindow()] }),
      NOW,
    );
    const exhausted = toPicaMobileUsageAccount(
      codex({ windows: [codexWindow({ usedPercent: 100 })] }),
      NOW,
    );

    expect(reached.limit).toEqual({ resetsAt: null, group: null });
    expect(exhausted.limit).toEqual({ resetsAt: FUTURE, group: null });
  });

  it("reports no limit while the last query failed", () => {
    const account = toPicaMobileUsageAccount(
      codex({
        isLimitReached: true,
        status: { kind: "failed", lastSuccessAt: null },
        windows: [codexWindow()],
      }),
      NOW,
    );

    expect(account.limit).toBeNull();
  });
});

function antigravity(overrides: Record<string, unknown>): QuotaAccount {
  return stub<QuotaAccount>({
    provider: "antigravity",
    connectionId: "c3",
    name: "Antigravity",
    groups: [],
    status: { kind: "reported", at: PAST },
    ...overrides,
  });
}

describe("toPicaMobileUsageAccount for Antigravity", () => {
  it("projects groups and names the first exhausted window as the limit", () => {
    const account = toPicaMobileUsageAccount(
      antigravity({
        groups: [
          {
            name: "Gemini",
            windows: [
              { kind: "five_hour", remainingFraction: 0.5, resetsAt: FUTURE },
            ],
          },
          {
            name: "Claude",
            windows: [
              { kind: "seven_day", remainingFraction: 0, resetsAt: FUTURE },
            ],
          },
        ],
      }),
      NOW,
    );

    expect(account.plan).toBeNull();
    expect(account.limit).toEqual({ resetsAt: FUTURE, group: "Claude" });
    expect(account.groups.map((group) => group.name)).toEqual([
      "Gemini",
      "Claude",
    ]);
    expect(account.groups[0]?.windows[0]).toMatchObject({
      remainingPercent: 50,
      durationMinutes: 300,
    });
  });

  it("reports no limit and no groups when the windows have ended", () => {
    const account = toPicaMobileUsageAccount(
      antigravity({
        groups: [
          {
            name: "Gemini",
            windows: [
              { kind: "five_hour", remainingFraction: 0, resetsAt: PAST },
            ],
          },
        ],
      }),
      NOW,
    );

    expect(account.limit).toBeNull();
    expect(account.groups).toEqual([]);
    expect(account.status).toEqual({ kind: "no_windows", at: PAST });
  });

  it("keeps at most the group limit and the stale groups of a failed query", () => {
    const groups = Array.from({ length: 51 }, (_, index) => ({
      name: `G${String(index)}`,
      windows: [{ kind: "five_hour", remainingFraction: 1, resetsAt: PAST }],
    }));
    const account = toPicaMobileUsageAccount(
      antigravity({
        groups,
        status: { kind: "skipped", lastSuccessAt: null },
      }),
      NOW,
    );

    expect(account.groups).toHaveLength(50);
    expect(account.limit).toBeNull();
  });
});

function zai(overrides: Record<string, unknown>): QuotaAccount {
  return stub<QuotaAccount>({
    provider: "zai_coding_plan",
    connectionId: "c4",
    name: "Z.ai",
    plan: "lite",
    windows: [],
    unreadableCount: 1,
    status: { kind: "reported", at: PAST },
    ...overrides,
  });
}

function zaiWindow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    key: "w",
    measure: "tokens",
    length: { unit: "hours", count: 5 },
    usedPercent: 50,
    used: 5,
    limit: 10,
    remaining: 5,
    resetsAt: FUTURE,
    ...overrides,
  };
}

describe("toPicaMobileUsageAccount for Z.ai", () => {
  it("adds the counters of each window", () => {
    const account = toPicaMobileUsageAccount(
      zai({ windows: [zaiWindow()] }),
      NOW,
    );

    expect(account).toMatchObject({
      plan: "lite",
      unreadableCount: 1,
      limit: null,
    });
    expect(account.groups[0]?.windows[0]).toMatchObject({
      kind: "tokens",
      durationMinutes: 300,
      used: 5,
      limit: 10,
      remaining: 5,
      measure: "tokens",
      length: { unit: "hours", count: 5 },
      remainingPercent: 50,
    });
  });

  it("names the limit of one exhausted window", () => {
    const account = toPicaMobileUsageAccount(
      zai({ windows: [zaiWindow({ usedPercent: 100 })] }),
      NOW,
    );

    expect(account.limit).toEqual({ resetsAt: FUTURE, group: null });
  });

  it("projects windows without a measured value or a known frame", () => {
    const account = toPicaMobileUsageAccount(
      zai({
        windows: [
          zaiWindow({ usedPercent: null, resetsAt: null }),
          zaiWindow({ usedPercent: null, resetsAt: PAST }),
          zaiWindow({ usedPercent: null }),
        ],
      }),
      NOW,
    );
    const [unknown, ended, running] = account.groups[0]?.windows ?? [];

    expect(unknown).toMatchObject({
      target: null,
      forecast: { kind: "unavailable" },
      remainingPercent: null,
    });
    expect(ended).toMatchObject({ target: null, forecast: { kind: "hidden" } });
    expect(running).toMatchObject({
      target: 40,
      forecast: { kind: "unavailable" },
    });
  });

  it("hides the forecast of unmeasured windows after a failed query", () => {
    const account = toPicaMobileUsageAccount(
      zai({
        status: { kind: "failed", lastSuccessAt: null },
        windows: [zaiWindow({ usedPercent: null, resetsAt: null })],
      }),
      NOW,
    );

    expect(account.groups[0]?.windows[0]?.forecast).toEqual({ kind: "hidden" });
  });

  it("hides the forecast of a stale window with a known frame", () => {
    const account = toPicaMobileUsageAccount(
      zai({
        status: { kind: "failed", lastSuccessAt: null },
        windows: [zaiWindow({ usedPercent: null })],
      }),
      NOW,
    );

    expect(account.groups[0]?.windows[0]).toMatchObject({
      target: 40,
      forecast: { kind: "hidden" },
    });
  });

  it("shows no windows for a signed-out connection", () => {
    const account = toPicaMobileUsageAccount(
      zai({ status: { kind: "signed_out" }, windows: [zaiWindow()] }),
      NOW,
    );

    expect(account.groups[0]?.windows).toEqual([]);
  });
});

function openRouter(overrides: Record<string, unknown>): QuotaAccount {
  return stub<QuotaAccount>({
    provider: "openrouter",
    connectionId: "c5",
    name: "OpenRouter",
    key: { status: "reported", reading: null },
    ...overrides,
  });
}

describe("toPicaMobileUsageAccount for OpenRouter", () => {
  it("maps a key without a reading and without credits", () => {
    const account = toPicaMobileUsageAccount(openRouter({}), NOW);

    expect(account).toEqual({
      connectionId: "c5",
      provider: "openrouter",
      name: "OpenRouter",
      plan: null,
      limit: null,
      groups: [],
      openRouter: {
        key: { status: "reported", reading: null },
        credits: undefined,
      },
    });
  });

  it("maps the reading of the key with and without a limit", () => {
    const reading = {
      usage: 1,
      remaining: 2,
      reset: "daily",
      at: PAST,
    };
    const without = toPicaMobileUsageAccount(
      openRouter({ key: { status: "reported", reading } }),
      NOW,
    );
    const withLimit = toPicaMobileUsageAccount(
      openRouter({
        key: { status: "reported", reading: { ...reading, limit: 3 } },
      }),
      NOW,
    );

    expect(without.openRouter?.key.reading).toEqual({
      ...reading,
      limit: null,
    });
    expect(withLimit.openRouter?.key.reading?.limit).toBe(3);
  });
});

describe("toPicaMobileUsageAccount for OpenRouter credits", () => {
  it("maps manual and account credits", () => {
    const manual = toPicaMobileUsageAccount(
      openRouter({
        credits: {
          mode: "manual",
          status: "reported",
          startAmount: 10,
          reading: { remaining: 4, at: PAST },
        },
      }),
      NOW,
    );
    const account = toPicaMobileUsageAccount(
      openRouter({
        credits: {
          mode: "account",
          status: "reported",
          reading: { purchased: 10, used: 4, remaining: 6, at: PAST },
        },
      }),
      NOW,
    );
    const missing = toPicaMobileUsageAccount(
      openRouter({
        credits: { mode: "account", status: "failed", reading: null },
      }),
      NOW,
    );

    expect(manual.openRouter?.credits).toEqual({
      mode: "manual",
      status: "reported",
      reading: { remaining: 4, at: PAST },
    });
    expect(account.openRouter?.credits).toEqual({
      mode: "account",
      status: "reported",
      reading: { purchased: 10, used: 4, remaining: 6, at: PAST },
    });
    expect(missing.openRouter?.credits).toEqual({
      mode: "account",
      status: "failed",
      reading: null,
    });
  });

  it("takes the execution location from the key or the credits", () => {
    const fromKey = toPicaMobileUsageAccount(
      openRouter({
        key: { status: "reported", reading: null, executionLocation: "local" },
      }),
      NOW,
    );
    const fromCredits = toPicaMobileUsageAccount(
      openRouter({
        credits: {
          mode: "account",
          status: "failed",
          reading: null,
          executionLocation: "remote",
        },
      }),
      NOW,
    );

    expect(fromKey.executionLocation).toBe("local");
    expect(fromCredits.executionLocation).toBe("remote");
  });
});
