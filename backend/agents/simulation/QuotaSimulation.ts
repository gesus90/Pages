import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

import { z } from "zod";

import { AgentError } from "@/backend/error/AgentErrors";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import type { ClaudeUsageReading } from "@/backend/agents/cli/ClaudeUsageResult";
import type { ProviderReadOutcome } from "@/backend/agents/providers/ProviderHttpClient";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type {
  OpenRouterCredits,
  OpenRouterUsage,
} from "@/definition/OpenRouterQuota";

/** The plain OpenRouter key of a simulated connection: this prefix and its identifier. */
export const QUOTA_SIMULATION_KEY_PREFIX = "pages-simulation:";
/** The plain OpenRouter management key of a simulated connection. */
export const QUOTA_SIMULATION_MANAGEMENT_KEY_PREFIX =
  "pages-simulation-management:";

const HOUR_MS = 3_600_000;
const FIVE_HOUR_RESET_MS = 1.5 * HOUR_MS;
const SEVEN_DAY_RESET_MS = 72 * HOUR_MS;
const CLAUDE_REMAINING_PERCENT = 51.5;
const CLAUDE_SEVEN_DAY_USED_PERCENT = 21;
const OPENROUTER_LIMIT_USD = 100;
const OPENROUTER_REMAINING_PERCENT = 62.5;
const OPENROUTER_PURCHASED_USD = 50;
const OPENROUTER_USED_USD = 12.5;
const MAXIMUM_DELAY_MS = 600_000;

/**
 * How the simulated provider answers the quota query of one connection:
 * with figures, with a failure, or with figures after a delay.
 */
const ruleSchema = z.object({
  mode: z.enum(["ok", "fail", "slow"]),
  remainingPercent: z.number().finite().min(0).max(100).nullish(),
  delayMs: z.number().int().min(0).max(MAXIMUM_DELAY_MS).nullish(),
});

const steeringSchema = z.object({
  connections: z.record(z.string(), ruleSchema),
});

type QuotaSimulationRule = z.infer<typeof ruleSchema>;

const DEFAULT_RULE: QuotaSimulationRule = { mode: "ok" };

/** Waits, unless the query was given up; resolves whether the time passed. */
async function pause(
  milliseconds: number,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    await sleep(milliseconds, undefined, { signal });
    return true;
  } catch {
    // The probe gave the query up; the caller answers with its timeout.
    return false;
  }
}

function delayOf(rule: QuotaSimulationRule): number {
  return rule.mode === "slow" ? (rule.delayMs ?? 0) : 0;
}

function connectionOfKey(key: string, prefix: string): string | null {
  return key.startsWith(prefix) && key.length > prefix.length
    ? key.slice(prefix.length)
    : null;
}

function percentOf(total: number, percent: number): number {
  return Math.round(total * percent) / 100;
}

/**
 * Quota readings of Claude and OpenRouter that never leave the machine.
 * @remarks
 * It takes the place of the provider in the quota probes, so sharing,
 * timeouts, storage, measurements and the status of the cards stay those of
 * Pages. A steering file names, per connection, whether a query answers,
 * fails or answers late; it is read on every query, so another process can
 * change the answer while the instance runs. Without a rule a query answers
 * with fixed figures. An OpenRouter key names its connection by the prefix
 * {@link QUOTA_SIMULATION_KEY_PREFIX}; any other key is rejected.
 */
export class QuotaSimulation {
  private readonly steeringFile: string | null;

  /**
   * Creates the simulation.
   * @param steeringFile - The steering file, or `null` for fixed figures.
   */
  public constructor(steeringFile: string | null) {
    this.steeringFile = steeringFile;
  }

  /**
   * Answers the usage query of a Claude Code connection.
   * @param connection - The connection; it needs a sign-in like a real one.
   * @param signal - Ends a late answer with `check_timeout`.
   * @returns The plan and the 5-hour and 7-day windows.
   * @throws {AgentError} `cli_not_logged_in` without a sign-in,
   * `provider_unavailable` for a failing rule, `check_timeout` when given up.
   */
  public async readClaudeUsage(
    connection: AgentConnectionRecord,
    signal: AbortSignal,
  ): Promise<ClaudeUsageReading> {
    if (connection.provider !== "claude_code")
      throw new AgentError("provider_invalid");
    if (connection.cliLoggedInAt === null)
      throw new AgentError("cli_not_logged_in");
    const rule = await this.ruleFor(connection.id);
    if (!(await pause(delayOf(rule), signal)))
      throw new AgentError("check_timeout");
    if (rule.mode === "fail") throw new AgentError("provider_unavailable");
    const remaining = rule.remainingPercent ?? CLAUDE_REMAINING_PERCENT;
    const now = Date.now();
    return {
      plan: "max",
      windows: [
        {
          kind: "five_hour",
          usedPercentage: 100 - remaining,
          resetsAt: new Date(now + FIVE_HOUR_RESET_MS).toISOString(),
        },
        {
          kind: "seven_day",
          usedPercentage: CLAUDE_SEVEN_DAY_USED_PERCENT,
          resetsAt: new Date(now + SEVEN_DAY_RESET_MS).toISOString(),
        },
      ],
    };
  }

  /**
   * Answers the key query of an OpenRouter connection.
   * @param apiKey - The plain key; it names the simulated connection.
   * @param signal - Ends a late answer with `check_timeout`.
   * @returns The spending of the key under its monthly limit.
   */
  public async readUsage(
    apiKey: string,
    signal: AbortSignal,
  ): Promise<ProviderReadOutcome<OpenRouterUsage>> {
    const connectionId = connectionOfKey(apiKey, QUOTA_SIMULATION_KEY_PREFIX);
    if (connectionId === null)
      return { ok: false, errorCode: "provider_auth_failed" };
    const rule = await this.ruleFor(connectionId);
    if (!(await pause(delayOf(rule), signal)))
      return { ok: false, errorCode: "check_timeout" };
    if (rule.mode === "fail")
      return { ok: false, errorCode: "provider_unavailable" };
    const remaining = percentOf(
      OPENROUTER_LIMIT_USD,
      rule.remainingPercent ?? OPENROUTER_REMAINING_PERCENT,
    );
    return {
      ok: true,
      value: {
        usage: OPENROUTER_LIMIT_USD - remaining,
        limit: OPENROUTER_LIMIT_USD,
        remaining,
        reset: "monthly",
      },
    };
  }

  /**
   * Answers the credit query of an OpenRouter management key.
   * @param managementKey - The plain management key; it names the connection.
   * @param signal - Ends a late answer with `check_timeout`.
   * @returns The purchased and the used credit of the account.
   */
  public async readCredits(
    managementKey: string,
    signal: AbortSignal,
  ): Promise<ProviderReadOutcome<OpenRouterCredits>> {
    const connectionId = connectionOfKey(
      managementKey,
      QUOTA_SIMULATION_MANAGEMENT_KEY_PREFIX,
    );
    if (connectionId === null)
      return { ok: false, errorCode: "provider_auth_failed" };
    const rule = await this.ruleFor(connectionId);
    if (!(await pause(delayOf(rule), signal)))
      return { ok: false, errorCode: "check_timeout" };
    if (rule.mode === "fail")
      return { ok: false, errorCode: "provider_unavailable" };
    return {
      ok: true,
      value: { purchased: OPENROUTER_PURCHASED_USD, used: OPENROUTER_USED_USD },
    };
  }

  private async ruleFor(connectionId: string): Promise<QuotaSimulationRule> {
    if (this.steeringFile === null) return DEFAULT_RULE;
    let text: string;
    try {
      text = await readFile(this.steeringFile, "utf8");
    } catch {
      // No steering file yet: every query answers with the fixed figures.
      return DEFAULT_RULE;
    }
    try {
      const steering = steeringSchema.parse(JSON.parse(text));
      return steering.connections[connectionId] ?? DEFAULT_RULE;
    } catch (error: unknown) {
      logCaughtError("QuotaSimulation", error);
      return DEFAULT_RULE;
    }
  }
}

/**
 * Reads the quota simulation switch of the process environment.
 * @param environment - The environment, the process's own by default.
 * @returns The simulation with `PAGES_QUOTA_SIMULATION=1` outside
 * production, steered by `PAGES_QUOTA_SIMULATION_FILE`; otherwise `null`.
 * @remarks
 * With `NODE_ENV=production` the switch is ignored and the ignoring is
 * logged, so a production instance always asks its real providers.
 */
export function readQuotaSimulation(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): QuotaSimulation | null {
  if (environment.PAGES_QUOTA_SIMULATION !== "1") return null;
  if (environment.NODE_ENV === "production") {
    logEvent({
      level: "warn",
      event: "quota.simulation.ignored",
      component: "QuotaSimulation",
      message:
        "PAGES_QUOTA_SIMULATION is ignored because NODE_ENV is production.",
    });
    console.warn(
      "[pages] PAGES_QUOTA_SIMULATION=1 is ignored because NODE_ENV=production.",
    );
    return null;
  }
  const steeringFile = environment.PAGES_QUOTA_SIMULATION_FILE ?? null;
  logEvent({
    level: "info",
    event: "quota.simulation.active",
    component: "QuotaSimulation",
    message:
      "The quota simulation is active; no quota query reaches a provider.",
    metadata: { isSteered: steeringFile !== null },
  });
  console.info(
    "[pages] Quota simulation active; no quota query reaches Claude or OpenRouter.",
  );
  return new QuotaSimulation(steeringFile);
}

let processSimulation: QuotaSimulation | null | undefined;

/**
 * The quota simulation of this process, read and logged once.
 * @returns The same simulation, or `null`, on every call.
 */
export function currentQuotaSimulation(): QuotaSimulation | null {
  if (processSimulation === undefined)
    processSimulation = readQuotaSimulation();
  return processSimulation;
}
