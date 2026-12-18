import { UserPolicyService } from "@/backend/auth/UserPolicyService";
import { ZAI_CODING_PLAN_PROVIDER } from "@/definition/AgentConnection";
import { PICA_MOBILE_MAXIMUM_USAGE_ACCOUNTS } from "@/definition/PicaMobileUsage";

import { readCurrentSessionUser } from "../PicaMobileSessionUser";
import { toPicaMobileUsageAccount } from "./PicaMobileUsageMapping";

import type { AuthService } from "@/backend/auth/AuthService";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { AgentQuotaCardOrderService } from "@/backend/service/agents/AgentQuotaCardOrderService";
import type { AgentQuotaService } from "@/backend/service/agents/AgentQuotaService";
import type { QuotaConnectionAccess } from "@/backend/service/agents/QuotaConnectionAccess";
import type { QuotaAccount, QuotaSnapshot } from "@/definition/AgentQuota";
import type { ClaudeQuotaStatus } from "@/definition/ClaudeQuota";
import type {
  PicaMobileUsageAccount,
  PicaMobileUsagePayload,
  PicaMobileUsageRequest,
} from "@/definition/PicaMobileUsage";
import type { User } from "@/definition/User";
import type { PicaMobileSessionIdentity } from "../PicaMobileDashboardProvider";

const REFRESH_COOLDOWN_MILLISECONDS = 15_000;
/** Distinct provider queries the Mobile refresh path runs at once in one Pages process. */
const MAXIMUM_PARALLEL_REFRESHES = 4;

/** Services shared with the quota cards on the Agents page. */
export interface PicaMobileUsageServices {
  readonly authService: Pick<AuthService, "getAuthenticatedUser">;
  readonly quotaService: Pick<
    AgentQuotaService,
    "listStoredForUser" | "refreshForUser"
  >;
  readonly quotaConnectionAccess: Pick<QuotaConnectionAccess, "viewFor">;
  readonly quotaCardOrderService: Pick<AgentQuotaCardOrderService, "read">;
}

/** The result of answering an authenticated usage request. */
export type PicaMobileUsageOutcome =
  | { readonly kind: "ready"; readonly payload: PicaMobileUsagePayload }
  | { readonly kind: "sessionEnded" | "unavailable" };

/** Supplies stored usage and on-demand readings to Mobile connections. */
export interface PicaMobileUsageProvider {
  isAvailable(): Promise<boolean>;
  answer(
    session: PicaMobileSessionIdentity,
    request: PicaMobileUsageRequest,
  ): Promise<PicaMobileUsageOutcome>;
}

interface UsageReadings {
  readonly accounts: readonly QuotaAccount[];
  readonly isCoolingDown: boolean;
}

/**
 * Runs at most a fixed number of provider queries at once; later queries
 * wait in the order they arrived.
 * @remarks
 * Equal refreshes join the running or waiting query before they ask for a
 * slot, so the waiting line holds at most one query per connection.
 */
class RefreshSlots {
  private readonly capacity: number;
  private readonly waiting: (() => void)[] = [];
  private running = 0;

  public constructor(capacity: number) {
    this.capacity = capacity;
  }

  /** Runs a task when a refresh slot becomes available and releases it afterwards. */
  public async run<Result>(task: () => Promise<Result>): Promise<Result> {
    await this.acquire();
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.running < this.capacity) {
      this.running += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.waiting.push(resolve);
    });
  }

  private release(): void {
    const next = this.waiting.shift();
    // The slot passes straight to the next query, so `running` stays unchanged.
    if (next !== undefined) {
      next();
      return;
    }
    this.running -= 1;
  }
}

// One line for the whole process: single refreshes and "refresh all" share it.
const refreshSlots = new RefreshSlots(MAXIMUM_PARALLEL_REFRESHES);

function orderedAccounts(
  accounts: readonly QuotaAccount[],
  order: readonly string[],
): QuotaAccount[] {
  const positions = new Map(order.map((id, index) => [id, index]));
  return [...accounts].sort((first, second) => {
    const firstPosition = positions.get(first.connectionId) ?? Infinity;
    const secondPosition = positions.get(second.connectionId) ?? Infinity;
    return firstPosition === secondPosition
      ? first.name.localeCompare(second.name)
      : firstPosition - secondPosition;
  });
}

function isSameProvider(
  account: QuotaAccount,
  connection: AgentConnectionRecord | undefined,
): boolean {
  if (account.provider === "zai_coding_plan")
    return (
      connection?.provider === "opencode" &&
      connection.cliAccountLabel === ZAI_CODING_PLAN_PROVIDER
    );
  return connection?.provider === account.provider;
}

function lastAnswerAt(status: ClaudeQuotaStatus): string | null {
  if ("at" in status) return status.at;
  if ("lastSuccessAt" in status) return status.lastSuccessAt;
  return null;
}

function asStored(account: PicaMobileUsageAccount): PicaMobileUsageAccount {
  if (account.status !== undefined)
    return {
      ...account,
      status: { kind: "stored", at: lastAnswerAt(account.status) },
    };
  const { openRouter } = account;
  if (openRouter === undefined || openRouter.key.status === "invalid_key")
    return account;
  return {
    ...account,
    openRouter: { ...openRouter, key: { ...openRouter.key, status: "stored" } },
  };
}

function visibleAccount(
  account: QuotaAccount,
  canReadCredits: boolean,
): QuotaAccount {
  if (account.provider !== "openrouter" || canReadCredits) return account;
  const { provider, connectionId, name, key } = account;
  return { provider, connectionId, name, key };
}

/**
 * Reads provider cards on behalf of the current Mobile session.
 * @remarks
 * The gateway shares the refresh operation across sockets. Each caller's
 * current scope decides which readings can be sent in its response. At most
 * four different connections are queried at once in the process; further
 * refreshes wait for a free slot, and a failed query frees its slot as well.
 */
export class PagesPicaMobileUsage implements PicaMobileUsageProvider {
  private readonly resolveServices: () => Promise<
    PicaMobileUsageServices | undefined
  >;
  private readonly now: () => number;
  private readonly policy = new UserPolicyService();
  private readonly pending = new Map<string, Promise<QuotaSnapshot>>();
  private readonly coolingDownUntil = new Map<string, number>();

  /**
   * Creates the provider without starting any quota reads.
   * @param resolveServices - Resolves the running application's quota services.
   * @param now - The server clock in milliseconds.
   */
  public constructor(
    resolveServices: () => Promise<PicaMobileUsageServices | undefined>,
    now: () => number = Date.now,
  ) {
    this.resolveServices = resolveServices;
    this.now = now;
  }

  /** Reports whether the connection can offer the quota extension. */
  public async isAvailable(): Promise<boolean> {
    return (await this.resolveServices()) !== undefined;
  }

  /**
   * Answers a usage request in the scope of its signed-in account.
   * @param session - The authenticated account and session token.
   * @param request - The validated stored read or single-connection refresh.
   * @returns The visible cards, or why the extension cannot answer.
   */
  public async answer(
    session: PicaMobileSessionIdentity,
    request: PicaMobileUsageRequest,
  ): Promise<PicaMobileUsageOutcome> {
    const services = await this.resolveServices();
    if (services === undefined) return { kind: "unavailable" };
    const user = await readCurrentSessionUser(services.authService, session);
    if (user === null) return { kind: "sessionEnded" };

    const connectionId =
      request.type === "usage_refresh"
        ? request.payload.connectionId
        : undefined;
    const readings =
      connectionId === undefined
        ? await this.readStored(services, user)
        : await this.refresh(services, user.id, connectionId);
    const [currentUser, scope] = await Promise.all([
      readCurrentSessionUser(services.authService, session),
      services.quotaConnectionAccess.viewFor(user.id, undefined, connectionId),
    ]);
    if (currentUser === null || scope === null) return { kind: "sessionEnded" };

    const connections = new Map(
      scope.connections.map((connection) => [connection.id, connection]),
    );
    const canReadCredits = this.policy.isAdministrator(scope.viewer.actor);
    const now = new Date(this.now());
    const accounts = readings.accounts
      .filter((account) =>
        isSameProvider(account, connections.get(account.connectionId)),
      )
      .slice(0, PICA_MOBILE_MAXIMUM_USAGE_ACCOUNTS)
      .map((account) => {
        const card = toPicaMobileUsageAccount(
          visibleAccount(account, canReadCredits),
          now,
        );
        return readings.isCoolingDown ? asStored(card) : card;
      });
    return {
      kind: "ready",
      payload: {
        readAt: now.toISOString(),
        ...(connectionId === undefined ? {} : { connectionId }),
        accounts,
      },
    };
  }

  private async readStored(
    services: PicaMobileUsageServices,
    user: User,
  ): Promise<UsageReadings> {
    const [snapshot, order] = await Promise.all([
      services.quotaService.listStoredForUser(user.id),
      services.quotaCardOrderService.read(user),
    ]);
    return {
      accounts: orderedAccounts(snapshot.accounts, order.order),
      isCoolingDown: false,
    };
  }

  private async refresh(
    services: PicaMobileUsageServices,
    userId: string,
    connectionId: string,
  ): Promise<UsageReadings> {
    const scope = await services.quotaConnectionAccess.viewFor(
      userId,
      undefined,
      connectionId,
    );
    if (
      !scope?.connections.some((connection) => connection.id === connectionId)
    )
      return { accounts: [], isCoolingDown: false };

    const now = this.now();
    for (const [id, until] of this.coolingDownUntil)
      if (until <= now) this.coolingDownUntil.delete(id);

    const isCoolingDown = this.coolingDownUntil.has(connectionId);
    if (!isCoolingDown) {
      const snapshot = await this.refreshOnce(
        services.quotaService,
        userId,
        connectionId,
      );
      const account = snapshot.accounts.find(
        (entry) => entry.connectionId === connectionId,
      );
      if (account !== undefined && account.provider !== "openrouter")
        return { accounts: [account], isCoolingDown };
    }

    // OpenRouter credits depend on this caller, including when someone else started the probe.
    const snapshot = await services.quotaService.listStoredForUser(
      userId,
      connectionId,
    );
    return {
      accounts: snapshot.accounts
        .filter((account) => account.connectionId === connectionId)
        .slice(0, 1),
      isCoolingDown,
    };
  }

  private refreshOnce(
    quotas: PicaMobileUsageServices["quotaService"],
    userId: string,
    connectionId: string,
  ): Promise<QuotaSnapshot> {
    const pending = this.pending.get(connectionId);
    if (pending !== undefined) return pending;
    const refresh = refreshSlots
      .run(() => quotas.refreshForUser(userId, connectionId))
      .finally(() => {
        this.coolingDownUntil.set(
          connectionId,
          this.now() + REFRESH_COOLDOWN_MILLISECONDS,
        );
        this.pending.delete(connectionId);
      });
    this.pending.set(connectionId, refresh);
    return refresh;
  }
}
