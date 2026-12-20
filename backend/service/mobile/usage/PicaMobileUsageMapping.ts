import {
  ANTIGRAVITY_QUOTA_GROUP_LIMIT,
  firstAntigravityQuotaLimit,
  isAntigravityWindowExhausted,
  remainingQuotaPercentage,
  visibleAntigravityQuotaGroups,
} from "@/definition/AntigravityQuota";
import {
  usedWholePercentage,
  visibleClaudeQuotaWindows,
} from "@/definition/ClaudeQuota";
import {
  codexLimitResetsAt,
  isCodexWindowExhausted,
  visibleCodexQuotaWindows,
} from "@/definition/CodexQuota";
import { openRouterExecutionLocation } from "@/definition/OpenRouterQuota";
import {
  FIXED_QUOTA_MINUTES,
  quotaForecast,
  quotaWindowTiming,
} from "@/definition/QuotaForecast";
import {
  isZaiWindowExhausted,
  visibleZaiQuotaWindows,
  zaiLimitResetsAt,
  zaiWindowMinutes,
} from "@/definition/ZaiCodingPlanQuota";

import type { QuotaAccount } from "@/definition/AgentQuota";
import type { AntigravityQuotaAccount } from "@/definition/AntigravityQuota";
import type { ClaudeQuotaStatus } from "@/definition/ClaudeQuota";
import type { CodexQuotaAccount } from "@/definition/CodexQuota";
import type { OpenRouterQuotaAccount } from "@/definition/OpenRouterQuota";
import type {
  PicaMobileUsageAccount,
  PicaMobileUsageWindow,
} from "@/definition/PicaMobileUsage";
import type { QuotaFrame, QuotaPace } from "@/definition/QuotaForecast";
import type { ZaiCodingPlanQuotaAccount } from "@/definition/ZaiCodingPlanQuota";

interface UsageWindowInput extends QuotaFrame {
  readonly key: string;
  readonly kind: PicaMobileUsageWindow["kind"];
  readonly remainingPercent: number | null;
  readonly measuredRemaining: number | null;
  readonly isExhausted: boolean;
  readonly pace?: QuotaPace;
}

function isStale(status: ClaudeQuotaStatus): boolean {
  return status.kind === "failed" || status.kind === "skipped";
}

function hasCurrentLimit(status: ClaudeQuotaStatus): boolean {
  return status.kind === "stored" || status.kind === "reported";
}

function statusWithWindows(
  status: ClaudeQuotaStatus,
  hasWindows: boolean,
): ClaudeQuotaStatus {
  return status.kind === "reported" && !hasWindows
    ? { kind: "no_windows", at: status.at }
    : status;
}

function withVisibleWindows<Window>(
  windows: readonly Window[],
  status: ClaudeQuotaStatus,
  visible: (answeredAt: string | null) => readonly Window[],
): readonly Window[] {
  if (status.kind === "signed_out") return [];
  if (status.kind === "failed" || status.kind === "skipped") return windows;
  return visible(status.at);
}

function unknownUsageProjection(
  input: QuotaFrame,
  now: number,
  stale: boolean,
): Pick<PicaMobileUsageWindow, "target" | "forecast"> {
  const timing = quotaWindowTiming(input);
  if (timing === null)
    return {
      target: null,
      forecast: { kind: stale ? "hidden" : "unavailable" },
    };
  if (timing.reset <= now)
    return { target: null, forecast: { kind: "hidden" } };
  return {
    target: Math.round(
      100 * Math.min(1, (timing.reset - now) / timing.duration),
    ),
    forecast: { kind: stale ? "hidden" : "unavailable" },
  };
}

function windowProjection(
  input: UsageWindowInput,
  now: Date,
  stale: boolean,
): PicaMobileUsageWindow {
  const { key, kind, durationMinutes, resetsAt, remainingPercent } = input;
  const frame = { key, kind, durationMinutes, resetsAt, remainingPercent };
  if (input.measuredRemaining === null)
    return { ...frame, ...unknownUsageProjection(input, now.getTime(), stale) };
  const { target, forecast } = quotaForecast({
    ...input,
    now: now.getTime(),
    isStale: stale,
    remaining: input.measuredRemaining,
  });
  if (forecast.kind === "enough")
    return {
      ...frame,
      target,
      forecast: {
        kind: forecast.kind,
        restAtResetPercent: forecast.restAtReset,
      },
    };
  if (forecast.kind === "depleting")
    return {
      ...frame,
      target,
      forecast: { kind: forecast.kind, timeToEmptyMs: forecast.timeToEmpty },
    };
  return { ...frame, target, forecast };
}

function usageFromUsed(
  used: number | null,
): Pick<
  UsageWindowInput,
  "remainingPercent" | "measuredRemaining" | "isExhausted"
> {
  if (used === null)
    return {
      remainingPercent: null,
      measuredRemaining: null,
      isExhausted: false,
    };
  return {
    remainingPercent:
      100 - Math.min(used < 100 ? 99 : 100, usedWholePercentage(used)),
    measuredRemaining: 100 - used,
    isExhausted: used >= 100,
  };
}

type UsageDetails = Omit<
  PicaMobileUsageAccount,
  "connectionId" | "provider" | "name" | "executionLocation"
>;

function codexDetails(account: CodexQuotaAccount, now: Date): UsageDetails {
  const windows = withVisibleWindows(account.windows, account.status, () =>
    visibleCodexQuotaWindows(account.windows, now),
  );
  const status = statusWithWindows(account.status, windows.length > 0);
  const isLimited =
    windows.length > 0 &&
    hasCurrentLimit(status) &&
    (account.isLimitReached || windows.some(isCodexWindowExhausted));
  return {
    plan: account.plan,
    status,
    limit: isLimited
      ? { resetsAt: codexLimitResetsAt(windows), group: null }
      : null,
    groups: [
      {
        name: null,
        windows: windows.map((window) =>
          windowProjection(
            {
              ...window,
              key: window.kind,
              ...usageFromUsed(window.usedPercent),
            },
            now,
            isStale(status),
          ),
        ),
      },
    ],
  };
}

function antigravityDetails(
  account: AntigravityQuotaAccount,
  now: Date,
): UsageDetails {
  const groups = withVisibleWindows(account.groups, account.status, () =>
    visibleAntigravityQuotaGroups(account.groups, now),
  );
  const status = statusWithWindows(account.status, groups.length > 0);
  const limit = hasCurrentLimit(status)
    ? firstAntigravityQuotaLimit(groups)
    : null;
  return {
    plan: null,
    status,
    limit:
      limit === null
        ? null
        : { resetsAt: limit.window.resetsAt, group: limit.groupName },
    groups: groups
      .slice(0, ANTIGRAVITY_QUOTA_GROUP_LIMIT)
      .map(({ name, windows }) => ({
        name,
        windows: windows.map((window) =>
          windowProjection(
            {
              ...window,
              key: window.kind,
              durationMinutes: FIXED_QUOTA_MINUTES[window.kind],
              remainingPercent: remainingQuotaPercentage(
                window.remainingFraction,
              ),
              measuredRemaining: window.remainingFraction * 100,
              isExhausted: isAntigravityWindowExhausted(window),
            },
            now,
            isStale(status),
          ),
        ),
      })),
  };
}

function zaiDetails(
  account: ZaiCodingPlanQuotaAccount,
  now: Date,
): UsageDetails {
  const visible = withVisibleWindows(
    account.windows,
    account.status,
    (answeredAt) =>
      visibleZaiQuotaWindows(account.windows, { now, answeredAt }),
  );
  const status = statusWithWindows(account.status, visible.length > 0);
  const isLimited =
    hasCurrentLimit(status) && visible.some(isZaiWindowExhausted);
  const windows = status.kind === "signed_out" ? [] : account.windows;
  return {
    plan: account.plan,
    status,
    limit: isLimited
      ? { resetsAt: zaiLimitResetsAt(visible), group: null }
      : null,
    unreadableCount: account.unreadableCount,
    groups: [
      {
        name: null,
        windows: windows.map((window) => ({
          ...windowProjection(
            {
              ...window,
              kind: window.measure,
              durationMinutes: zaiWindowMinutes(window.length),
              ...usageFromUsed(window.usedPercent),
            },
            now,
            isStale(status),
          ),
          used: window.used,
          limit: window.limit,
          remaining: window.remaining,
          measure: window.measure,
          length: window.length,
        })),
      },
    ],
  };
}

function openRouterDetails(account: OpenRouterQuotaAccount): UsageDetails {
  const { key, credits } = account;
  const reading =
    key.reading === null
      ? null
      : {
          usage: key.reading.usage,
          limit: key.reading.limit ?? null,
          remaining: key.reading.remaining,
          reset: key.reading.reset,
          at: key.reading.at,
        };
  return {
    plan: null,
    limit: null,
    groups: [],
    openRouter: {
      key: { status: key.status, reading },
      credits: mobileCredits(credits),
    },
  };
}

function mobileCredits(
  credits: OpenRouterQuotaAccount["credits"],
): NonNullable<PicaMobileUsageAccount["openRouter"]>["credits"] {
  if (credits === undefined) return undefined;
  const { mode, status, reading } = credits;
  if (mode === "manual") return { mode, status, reading };
  return {
    mode,
    status,
    reading:
      reading === null
        ? null
        : {
            purchased: reading.purchased,
            used: reading.used,
            remaining: reading.remaining,
            at: reading.at,
          },
  };
}

function usageDetails(account: QuotaAccount, now: Date): UsageDetails {
  switch (account.provider) {
    case "claude_code": {
      const windows = withVisibleWindows(account.windows, account.status, () =>
        visibleClaudeQuotaWindows(account.windows, now),
      );
      const status = statusWithWindows(account.status, windows.length > 0);
      return {
        plan: account.plan,
        status,
        limit: null,
        groups: [
          {
            name: null,
            windows: windows.map((window) =>
              windowProjection(
                {
                  ...window,
                  key: window.kind,
                  durationMinutes: FIXED_QUOTA_MINUTES[window.kind],
                  ...usageFromUsed(window.usedPercentage),
                },
                now,
                isStale(status),
              ),
            ),
          },
        ],
      };
    }
    case "codex_cli":
      return codexDetails(account, now);
    case "antigravity":
      return antigravityDetails(account, now);
    case "zai_coding_plan":
      return zaiDetails(account, now);
    case "openrouter":
      return openRouterDetails(account);
  }
}

/**
 * Maps the visible service card to the mobile format without the measurement pace.
 * @param account - The card returned for the signed-in user.
 * @param now - The server time of the response.
 * @returns The normalized card and its forecast at that time.
 */
export function toPicaMobileUsageAccount(
  account: QuotaAccount,
  now: Date,
): PicaMobileUsageAccount {
  const { connectionId, name, provider } = account;
  const executionLocation =
    provider === "openrouter"
      ? openRouterExecutionLocation(account)
      : account.executionLocation;
  return {
    connectionId,
    provider,
    name,
    ...(executionLocation == null ? {} : { executionLocation }),
    ...usageDetails(account, now),
  };
}
