import { UserPolicyService } from "@/backend/auth/UserPolicyService";
import {
  AgentAccessDeniedError,
  AgentError,
} from "@/backend/error/AgentErrors";

import { QuotaConnectionAccess } from "./QuotaConnectionAccess";

import type { AgentCliRuntime } from "@/backend/agents/cli/AgentCliRuntime";
import type { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import type { AuthorizationRepository } from "@/backend/database/repositories/AuthorizationRepository";
import type { UserGroupRepository } from "@/backend/database/repositories/UserGroupRepository";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { CodexResetOutcome } from "@/definition/CodexResetCredit";
import type { CodexQuotaProbe } from "./CodexQuotaProbe";

/** Upper bound of one redemption, beyond the CLI's own stage timeout. */
const REDEEM_TIMEOUT_MILLISECONDS = 30_000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

interface CodexResetCreditDependencies {
  readonly connections: AgentConnectionRepository;
  readonly authorization: Pick<AuthorizationRepository, "snapshot">;
  readonly groups: Pick<UserGroupRepository, "findIdsByMember">;
  /** Performs the one call to the Codex app server of a connection. */
  readonly reader: Pick<AgentCliRuntime, "redeemCodexResetCredit">;
  /** Asks Codex anew for the quota once a credit was redeemed. */
  readonly probe: Pick<CodexQuotaProbe, "refreshAnew">;
}

/** A redemption that is running for a connection. */
interface RunningRedemption {
  readonly idempotencyKey: string;
  readonly outcome: Promise<CodexResetOutcome>;
}

/**
 * Redeems the reset credit of a Codex account for an administrator.
 * @remarks
 * A reset credit is used up by redeeming it, so nothing here ever redeems on
 * its own: one call of {@link CodexResetCreditService.redeem} makes exactly
 * one call to Codex. The right is read anew with every call: an active
 * administrator who may use the connection, never a fact the caller sends.
 * The attempt carries a UUID that Codex uses to recognize a repeated attempt,
 * so a retry of the same attempt never consumes a second credit. Pages also
 * allows one redemption per connection at a time: a second call with the
 * same attempt shares the running one, a call with another attempt is
 * refused until it ends.
 */
export class CodexResetCreditService {
  private readonly dependencies: CodexResetCreditDependencies;
  private readonly access: QuotaConnectionAccess;
  private readonly policy = new UserPolicyService();
  private readonly running = new Map<string, RunningRedemption>();

  public constructor(dependencies: CodexResetCreditDependencies) {
    this.dependencies = dependencies;
    this.access = new QuotaConnectionAccess(dependencies);
  }

  /**
   * Redeems one reset credit of a Codex connection.
   * @param userId - The person who redeems.
   * @param connectionId - The Codex connection of the card.
   * @param idempotencyKey - The UUID of this attempt; a retry of the same
   * attempt, such as after a failed call, passes the same one.
   * @returns What Codex answered. The stored quota of the connection is read
   * anew before this returns, so the next query of its card shows the state
   * after the reset.
   * @throws {AgentError} `codex_reset_key_invalid` for a key that is no UUID,
   * `check_in_progress` while another attempt runs for the connection, or the
   * CLI failure code of the call.
   * @throws {AgentAccessDeniedError} When the person is not an administrator
   * who may use the connection, or the connection does not exist.
   */
  public async redeem(
    userId: string,
    connectionId: string,
    idempotencyKey: string,
  ): Promise<CodexResetOutcome> {
    if (!UUID_PATTERN.test(idempotencyKey))
      throw new AgentError("codex_reset_key_invalid");
    const connection = await this.requireRedeemer(userId, connectionId);
    const outcome = await this.redeemOnce(connection, idempotencyKey);
    // Whatever Codex answered, the quota may have changed. The probe would
    // answer the card from a query that ended before the call, so it asks anew.
    await this.dependencies.probe.refreshAnew(connection);
    return outcome;
  }

  private async requireRedeemer(
    userId: string,
    connectionId: string,
  ): Promise<AgentConnectionRecord> {
    const view = await this.access.viewFor(userId, "codex_cli", connectionId);
    const connection = view?.connections[0];
    if (!view || !connection || !this.policy.isAdministrator(view.viewer.actor))
      throw new AgentAccessDeniedError();
    return connection;
  }

  /**
   * Starts the call for a connection, or joins the running one of the same attempt.
   * @remarks
   * Nothing between the lookup and the registration waits, so two requests of
   * one double click never both reach Codex.
   */
  private redeemOnce(
    connection: AgentConnectionRecord,
    idempotencyKey: string,
  ): Promise<CodexResetOutcome> {
    const running = this.running.get(connection.id);
    if (running) {
      if (running.idempotencyKey !== idempotencyKey)
        throw new AgentError("check_in_progress");
      return running.outcome;
    }
    const outcome = this.dependencies.reader
      .redeemCodexResetCredit(
        connection,
        idempotencyKey,
        AbortSignal.timeout(REDEEM_TIMEOUT_MILLISECONDS),
      )
      .finally(() => {
        this.running.delete(connection.id);
      });
    this.running.set(connection.id, { idempotencyKey, outcome });
    return outcome;
  }
}
