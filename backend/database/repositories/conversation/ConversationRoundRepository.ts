import { conversationRoundLimits } from "@/definition/ConversationObserver";
import {
  readCountColumn,
  readNullableTextColumn,
  readTextColumn,
} from "@/backend/database/RowValue";

import { ConversationDeliveryRepository } from "./ConversationDeliveryRepository";
import { ConversationFollowUpRepository } from "./ConversationFollowUpRepository";
import {
  ConversationHandoffRepository,
  takeHandoff,
} from "./ConversationHandoffRepository";
import { storeConversationMessage } from "./ConversationMessageRepository";

import type {
  Database,
  DatabaseTransaction,
} from "@/backend/database/Database";
import type { ConversationNotice } from "@/definition/Conversation";
import type { ConversationDeliveryIntent } from "@/definition/ConversationRecipientDelivery";
import type {
  ConversationRoundLimits,
  ConversationReplyTrigger,
} from "@/definition/ConversationObserver";
import type { ConversationDeliveryTarget } from "./ConversationDeliveryRepository";
import type { NewConversationMessage } from "./ConversationMessageRepository";

/** The message of a person a round of answers belongs to. */
export interface ConversationRoundOrigin {
  readonly originMessageId: string;
  readonly conversationId: string;
  /** The person who wrote it; automatic answers keep this origin. */
  readonly personId: string;
  readonly createdAt: string;
}

/** One agent asked to answer a round. */
export interface ConversationReplyClaim extends ConversationRoundOrigin {
  readonly agentId: string;
  readonly trigger: ConversationReplyTrigger;
  readonly triggerMessageId: string;
  /** The agent that handed the round over; `null` otherwise. */
  readonly requestedBy: string | null;
  readonly reason: string;
  /**
   * Whether the answer was chosen without @, by the observer or the decision
   * model, and counts against the limit of such contributions.
   */
  readonly isAutomatic: boolean;
  /** The continuation of a ready batch of the agent's own question; consumes it. */
  readonly isFollowUp?: boolean;
  /**
   * The stored @ hand-over this answer takes: `pending` right
   * after it was stored, `paused` when a person's message resumes it.
   */
  readonly handoff?: "pending" | "paused";
  /** Effective group settings, clamped again before persistence. */
  readonly limits?: ConversationRoundLimits;
  /** How a message of a person should reach the agent; absent keeps its delivery untracked. */
  readonly deliveryIntent?: ConversationDeliveryIntent;
}

/**
 * What became of a claim: the agent may answer, it was started for this
 * message already (or it is the sender itself), or the limit of contributions
 * without @ is reached.
 */
export type ConversationClaimOutcome = "claimed" | "duplicate" | "limit";

/** Where an answer of an agent stands. */
export type ConversationTargetState =
  "queued" | "running" | "answered" | "failed" | "interrupted";

/** How a routing decision of the observer ended. */
export type ConversationRoutingState =
  "running" | "routed" | "silent" | "skipped" | "failed";

/** The round a stored answer of an agent belongs to. */
export interface ConversationReplyOrigin {
  readonly originMessageId: string;
  readonly personId: string;
  readonly agentId: string;
  readonly trigger: ConversationReplyTrigger;
}

/** A failed answer that was opened again, with what its new start needs. */
export interface ConversationReopenedAnswer extends ConversationReplyOrigin {
  readonly triggerMessageId: string;
  readonly reason: string;
}

/** A round as the next hand-over needs it. */
export interface ConversationRoundState {
  readonly personId: string;
  /** Contributions without @ so far; @ hand-overs are not counted. */
  readonly automaticCount: number;
  /** One entry per claimed answer, including repeated agents and unfinished answers. */
  readonly agentIds: readonly string[];
}

/** Identifies the original answer when recording an interruption. */
export type InterruptedReply = ConversationDeliveryTarget &
  Omit<ConversationRoundOrigin, "personId">;

type RoundDatabase = Pick<Database, "query" | "execute" | "transaction">;

function exceedsAutomaticLimit(
  claim: ConversationReplyClaim,
  automaticCount: number,
): boolean {
  const limits = conversationRoundLimits(claim.limits ?? {});
  return (
    claim.isAutomatic && automaticCount >= limits.automaticRepliesPerOrigin
  );
}

const TRIGGERS: readonly ConversationReplyTrigger[] = [
  "direct",
  "mention",
  "context",
  "handoff",
  "fallback",
];

function readTrigger(value: string): ConversationReplyTrigger {
  return TRIGGERS.find((trigger) => trigger === value) ?? "mention";
}

async function ensureRoundRow(
  transaction: Pick<DatabaseTransaction, "execute">,
  origin: ConversationRoundOrigin,
): Promise<void> {
  await transaction.execute(
    `
      INSERT INTO conversation_reply_rounds (
          origin_message_id,
          conversation_id,
          person_id,
          created_at
      )
      VALUES (
          $origin_message_id,
          $conversation_id,
          $person_id,
          $created_at
      )
      ON CONFLICT (origin_message_id) DO NOTHING;
    `,
    {
      origin_message_id: origin.originMessageId,
      conversation_id: origin.conversationId,
      person_id: origin.personId,
      created_at: origin.createdAt,
    },
  );
}

async function insertTarget(
  transaction: Pick<DatabaseTransaction, "query">,
  claim: ConversationReplyClaim,
): Promise<boolean> {
  const rows = await transaction.query(
    `
      INSERT INTO conversation_reply_targets (
          origin_message_id,
          agent_id,
          conversation_id,
          trigger,
          trigger_message_id,
          requested_by,
          reason,
          is_automatic,
          delivery_intent,
          created_at,
          updated_at
      )
      VALUES (
          $origin_message_id,
          $agent_id,
          $conversation_id,
          $trigger,
          $trigger_message_id,
          $requested_by,
          $reason,
          $is_automatic,
          $delivery_intent,
          $created_at,
          $created_at
      )
      ON CONFLICT DO NOTHING
      RETURNING agent_id;
    `,
    {
      origin_message_id: claim.originMessageId,
      agent_id: claim.agentId,
      conversation_id: claim.conversationId,
      trigger: claim.trigger,
      trigger_message_id: claim.triggerMessageId,
      requested_by: claim.requestedBy,
      reason: claim.reason,
      is_automatic: claim.isAutomatic,
      delivery_intent: claim.deliveryIntent ?? null,
      created_at: claim.createdAt,
    },
  );
  return rows.length > 0;
}

/** Starts an interrupted answer of a resumed hand-over again, once. */
async function reviveTarget(
  transaction: Pick<DatabaseTransaction, "query">,
  claim: ConversationReplyClaim,
): Promise<boolean> {
  const rows = await transaction.query(
    `
      UPDATE conversation_reply_targets
      SET state = 'queued', updated_at = $now
      WHERE trigger_message_id = $trigger_message_id
          AND agent_id = $agent_id
          AND state = 'interrupted'
      RETURNING agent_id;
    `,
    {
      trigger_message_id: claim.triggerMessageId,
      agent_id: claim.agentId,
      now: claim.createdAt,
    },
  );
  return rows.length > 0;
}

/** Whether the message is a reply bundled into a question of the agent; the batch answers it. */
async function isBundled(
  transaction: Pick<DatabaseTransaction, "query">,
  claim: ConversationReplyClaim,
): Promise<boolean> {
  const rows = await transaction.query(
    `
      SELECT 1
      FROM conversation_follow_up_answers AS answers
      INNER JOIN conversation_follow_up_questions AS questions
          ON questions.question_message_id = answers.question_message_id
      WHERE answers.reply_message_id = $trigger_message_id
          AND questions.agent_id = $agent_id
      LIMIT 1;
    `,
    { trigger_message_id: claim.triggerMessageId, agent_id: claim.agentId },
  );
  return rows.length > 0;
}

async function claimTarget(
  transaction: DatabaseTransaction,
  claim: ConversationReplyClaim,
): Promise<boolean> {
  if (await insertTarget(transaction, claim)) return true;
  return claim.handoff === "paused" && (await reviveTarget(transaction, claim));
}

async function hasTarget(
  transaction: Pick<DatabaseTransaction, "query">,
  claim: ConversationReplyClaim,
): Promise<boolean> {
  const rows = await transaction.query(
    `
      SELECT agent_id
      FROM conversation_reply_targets
      WHERE trigger_message_id = $trigger_message_id
          AND agent_id = $agent_id;
    `,
    { trigger_message_id: claim.triggerMessageId, agent_id: claim.agentId },
  );
  return rows.length > 0;
}

/**
 * The rounds of answers in conversations, their asked agents and the routing
 * decisions of the observer.
 * @remarks
 * Everything a loop guard needs is stored, never only held in memory. An
 * agent starts at most once per message that asks it: the unique key
 * `(trigger_message_id, agent_id)` holds it against repeated events,
 * concurrent jobs and a restart. Explicit @ hand-overs have no limit per round
 * or per agent; only contributions without @ are counted, under the lock of
 * their round.
 */
export class ConversationRoundRepository {
  private readonly database: RoundDatabase;
  /** Durable batches of questions and their addressed replies. */
  public readonly followUps: ConversationFollowUpRepository;
  /** Stored explicit @ hand-overs, pending or paused. */
  public readonly handoffs: ConversationHandoffRepository;
  /** The confirmed delivery of messages of people to each asked agent. */
  public readonly deliveries: ConversationDeliveryRepository;

  public constructor(database: RoundDatabase) {
    this.database = database;
    this.followUps = new ConversationFollowUpRepository(database);
    this.handoffs = new ConversationHandoffRepository(database);
    this.deliveries = new ConversationDeliveryRepository(database);
  }

  /** Stores the round of a message of a person once. */
  public async ensureRound(origin: ConversationRoundOrigin): Promise<void> {
    await ensureRoundRow(this.database, origin);
  }

  /**
   * Claims the answer of one agent to one asking message, atomically.
   * @remarks
   * The answer target, the end of a stored hand-over, the consumption of a
   * question batch and the count of contributions without @ commit together,
   * so a failed claim leaves everything available again.
   * @returns `claimed` when the agent may answer now.
   */
  public async claim(
    claim: ConversationReplyClaim,
  ): Promise<ConversationClaimOutcome> {
    return this.database.transaction(async (transaction) => {
      await ensureRoundRow(transaction, claim);
      // The lock orders concurrent claims of one round, so the limit holds.
      const [round] = await transaction.query(
        `
          SELECT automatic_count
          FROM conversation_reply_rounds
          WHERE origin_message_id = $origin_message_id
          FOR UPDATE;
        `,
        { origin_message_id: claim.originMessageId },
      );
      // An agent never answers its own mention.
      if (claim.requestedBy === claim.agentId) return "duplicate";
      const automaticCount = round
        ? readCountColumn(round, 0, "automatic_count")
        : 0;
      if (exceedsAutomaticLimit(claim, automaticCount))
        return (await hasTarget(transaction, claim)) ? "duplicate" : "limit";
      const handoff = claim.handoff;
      if (
        handoff &&
        !(await takeHandoff(transaction, {
          triggerMessageId: claim.triggerMessageId,
          agentId: claim.agentId,
          expected: handoff,
          now: claim.createdAt,
        }))
      )
        return "duplicate";
      if (
        !claim.isFollowUp &&
        claim.trigger === "handoff" &&
        (await isBundled(transaction, claim))
      )
        return "duplicate";
      if (claim.isFollowUp && !(await this.consumeFollowUp(transaction, claim)))
        return "duplicate";
      if (!(await claimTarget(transaction, claim))) return "duplicate";
      if (claim.isAutomatic)
        await transaction.execute(
          `
            UPDATE conversation_reply_rounds
            SET automatic_count = automatic_count + 1
            WHERE origin_message_id = $origin_message_id;
          `,
          { origin_message_id: claim.originMessageId },
        );
      return "claimed";
    });
  }

  /** Records where the answer of an asked agent stands. */
  public async setTargetState(
    target: {
      readonly originMessageId: string;
      readonly agentId: string;
      readonly triggerMessageId?: string;
    },
    change: {
      readonly state: ConversationTargetState;
      readonly replyMessageId?: string | null;
      readonly notice?: ConversationNotice | null;
      readonly updatedAt: string;
    },
  ): Promise<void> {
    await this.database.execute(
      `
        UPDATE conversation_reply_targets
        SET
            state = $state,
            reply_message_id = COALESCE($reply_message_id, reply_message_id),
            notice = COALESCE($notice, notice),
            updated_at = $updated_at
        WHERE origin_message_id = $origin_message_id
            AND agent_id = $agent_id
            AND trigger_message_id = $trigger_message_id;
      `,
      {
        origin_message_id: target.originMessageId,
        agent_id: target.agentId,
        trigger_message_id: target.triggerMessageId ?? target.originMessageId,
        state: change.state,
        reply_message_id: change.replyMessageId ?? null,
        notice: change.notice ?? null,
        updated_at: change.updatedAt,
      },
    );
  }

  /** Returns a round with every agent asked in it, or `null`. */
  public async round(
    originMessageId: string,
  ): Promise<ConversationRoundState | null> {
    const rows = await this.database.query(
      `
        SELECT
            conversation_reply_rounds.person_id,
            conversation_reply_rounds.automatic_count,
            conversation_reply_targets.agent_id
        FROM conversation_reply_rounds
        LEFT JOIN conversation_reply_targets
            ON conversation_reply_targets.origin_message_id = conversation_reply_rounds.origin_message_id
        WHERE conversation_reply_rounds.origin_message_id = $origin_message_id;
      `,
      { origin_message_id: originMessageId },
    );
    const [first] = rows;
    if (!first) return null;
    return {
      personId: readTextColumn(first, 0, "person_id"),
      automaticCount: readCountColumn(first, 1, "automatic_count"),
      agentIds: rows
        .map((row) => readNullableTextColumn(row, 2, "agent_id"))
        .filter((id): id is string => id !== null),
    };
  }

  /** Returns the round a stored answer of an agent belongs to, or `null`. */
  public async findByReply(
    replyMessageId: string,
  ): Promise<ConversationReplyOrigin | null> {
    const rows = await this.database.query(
      `
        SELECT
            conversation_reply_targets.origin_message_id,
            conversation_reply_rounds.person_id,
            conversation_reply_targets.agent_id,
            conversation_reply_targets.trigger
        FROM conversation_reply_targets
        INNER JOIN conversation_reply_rounds
            ON conversation_reply_rounds.origin_message_id = conversation_reply_targets.origin_message_id
        WHERE conversation_reply_targets.reply_message_id = $reply_message_id;
      `,
      { reply_message_id: replyMessageId },
    );
    const [row] = rows;
    if (!row) return null;
    return {
      originMessageId: readTextColumn(row, 0, "origin_message_id"),
      personId: readTextColumn(row, 1, "person_id"),
      agentId: readTextColumn(row, 2, "agent_id"),
      trigger: readTrigger(readTextColumn(row, 3, "trigger")),
    };
  }

  /**
   * Opens the failed answer of an agent again, once, for a person who asks
   * for it: the target is queued and forgets its hint.
   * @returns The asked answer, or `null` when it is no failed answer or
   * already started again.
   */
  public async reopenFailed(target: {
    readonly replyMessageId: string;
    readonly agentId: string;
    readonly now: string;
  }): Promise<ConversationReopenedAnswer | null> {
    const rows = await this.database.query(
      `
        UPDATE conversation_reply_targets
        SET
            state = 'queued',
            reply_message_id = NULL,
            notice = NULL,
            updated_at = $now
        FROM conversation_reply_rounds
        WHERE conversation_reply_rounds.origin_message_id = conversation_reply_targets.origin_message_id
            AND conversation_reply_targets.reply_message_id = $reply_message_id
            AND conversation_reply_targets.agent_id = $agent_id
            AND conversation_reply_targets.state IN ('failed', 'interrupted')
        RETURNING
            conversation_reply_targets.origin_message_id,
            conversation_reply_rounds.person_id,
            conversation_reply_targets.trigger,
            conversation_reply_targets.trigger_message_id,
            conversation_reply_targets.reason;
      `,
      {
        reply_message_id: target.replyMessageId,
        agent_id: target.agentId,
        now: target.now,
      },
    );
    const [row] = rows;
    if (!row) return null;
    return {
      originMessageId: readTextColumn(row, 0, "origin_message_id"),
      personId: readTextColumn(row, 1, "person_id"),
      agentId: target.agentId,
      trigger: readTrigger(readTextColumn(row, 2, "trigger")),
      triggerMessageId: readTextColumn(row, 3, "trigger_message_id"),
      reason: readTextColumn(row, 4, "reason"),
    };
  }

  /**
   * Takes the one routing decision of a message.
   * @returns `false` when it was taken before, by this or an earlier process.
   */
  public async claimRouting(routing: {
    readonly triggerMessageId: string;
    readonly origin: ConversationRoundOrigin;
  }): Promise<boolean> {
    return this.database.transaction(async (transaction) => {
      await ensureRoundRow(transaction, routing.origin);
      const rows = await transaction.query(
        `
          INSERT INTO conversation_observer_routings (
              trigger_message_id,
              origin_message_id,
              conversation_id,
              created_at
          )
          VALUES (
              $trigger_message_id,
              $origin_message_id,
              $conversation_id,
              $created_at
          )
          ON CONFLICT (trigger_message_id) DO NOTHING
          RETURNING trigger_message_id;
        `,
        {
          trigger_message_id: routing.triggerMessageId,
          origin_message_id: routing.origin.originMessageId,
          conversation_id: routing.origin.conversationId,
          created_at: routing.origin.createdAt,
        },
      );
      return rows.length > 0;
    });
  }

  /** Records how a routing decision ended. */
  public async finishRouting(
    triggerMessageId: string,
    outcome: {
      readonly state: Exclude<ConversationRoutingState, "running">;
      readonly selection: readonly {
        readonly agentId: string;
        readonly reason: string;
      }[];
      readonly errorCode: string | null;
      readonly finishedAt: string;
    },
  ): Promise<void> {
    await this.database.execute(
      `
        UPDATE conversation_observer_routings
        SET
            state = $state,
            selection = $selection,
            error_code = $error_code,
            finished_at = $finished_at
        WHERE trigger_message_id = $trigger_message_id;
      `,
      {
        trigger_message_id: triggerMessageId,
        state: outcome.state,
        selection: JSON.stringify(outcome.selection),
        error_code: outcome.errorCode,
        finished_at: outcome.finishedAt,
      },
    );
  }

  /**
   * Ends the answers and decisions an earlier process left open: none of
   * them is started again, so a restart causes no wave of answers. A message
   * that still waited for its agent is no longer queued, so it shows as not
   * delivered.
   * @param before - Only what was created before this moment.
   * @param notice - Builds a retryable notice for the conversation service.
   * @returns How many answers were marked interrupted.
   */
  public async interruptStale(
    before: string,
    notice?: (target: InterruptedReply) => NewConversationMessage,
  ): Promise<number> {
    const interrupted = await this.database.transaction(async (transaction) => {
      const rows = await transaction.query(
        `
          UPDATE conversation_reply_targets
          SET
              state = 'interrupted',
              delivery = CASE
                  WHEN delivery = 'queued' THEN 'failed'
                  ELSE delivery
              END,
              updated_at = $before
          WHERE state IN ('queued', 'running')
              AND updated_at < $before
          RETURNING
              agent_id,
              conversation_id,
              origin_message_id,
              trigger_message_id;
        `,
        { before },
      );
      if (!notice) return rows.length;
      let count = 0;
      for (const row of rows) {
        const target = {
          agentId: readTextColumn(row, 0, "agent_id"),
          conversationId: readTextColumn(row, 1, "conversation_id"),
          originMessageId: readTextColumn(row, 2, "origin_message_id"),
          triggerMessageId: readTextColumn(row, 3, "trigger_message_id"),
          createdAt: before,
        };
        const { message } = await storeConversationMessage(
          transaction,
          notice(target),
          { type: "conversation.changed", id: target.conversationId },
        );
        const isInterrupted = message.notice === "agent_interrupted";
        const settled = message.notice === null ? "answered" : "failed";
        if (isInterrupted) count += 1;
        await transaction.execute(
          `
            UPDATE conversation_reply_targets
            SET
                reply_message_id = $id,
                notice = $notice,
                state = $state
            WHERE trigger_message_id = $trigger
                AND agent_id = $agent;
          `,
          {
            id: message.id,
            notice: message.notice,
            state: isInterrupted ? "interrupted" : settled,
            trigger: target.triggerMessageId,
            agent: target.agentId,
          },
        );
      }
      return count;
    });
    await this.database.execute(
      `
        UPDATE conversation_observer_routings
        SET
            state = 'failed',
            error_code = 'observer_interrupted',
            finished_at = $before
        WHERE state = 'running'
            AND created_at < $before;
      `,
      { before },
    );
    return interrupted;
  }

  private async consumeFollowUp(
    transaction: Pick<DatabaseTransaction, "query">,
    claim: ConversationReplyClaim,
  ): Promise<boolean> {
    const rows = await transaction.query(
      `
      UPDATE conversation_follow_up_questions AS questions
      SET consumed_at = $now
      WHERE questions.question_message_id = $question
          AND questions.origin_message_id = $origin
          AND questions.agent_id = $agent
          AND questions.consumed_at IS NULL
          AND (questions.deadline_at <= $now OR NOT EXISTS (
              SELECT 1
              FROM conversation_follow_up_answers AS answers
              WHERE answers.question_message_id = questions.question_message_id
                  AND answers.reply_message_id IS NULL
          ))
          AND EXISTS (
              SELECT 1
              FROM conversation_follow_up_answers AS answers
              WHERE answers.question_message_id = questions.question_message_id
                  AND answers.reply_message_id IS NOT NULL
          )
      RETURNING questions.question_message_id;
    `,
      {
        question: claim.triggerMessageId,
        origin: claim.originMessageId,
        agent: claim.agentId,
        now: claim.createdAt,
      },
    );
    return rows.length > 0;
  }
}
