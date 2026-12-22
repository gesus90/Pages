import { SerialQueue } from "@/backend/concurrency/SerialQueue";

import type { PicaMobileClientMessage } from "./PicaMobileMessages";

/**
 * The requests that only read for the account and keep nothing on the
 * connection, so none of them waits for another one and none changes what
 * another one answers.
 */
const PARALLEL_READ_TYPES: ReadonlySet<string> = new Set([
  "dashboard_get",
  "avatar_get",
  "usage_get",
  "ticket_get",
  "pica_settings_get",
  "calendar_range",
  "chat_sessions",
  "conversation_participants",
  "conversation_avatar_get",
  "conversation_mentions",
]);

/**
 * Tells whether a request may be answered next to other requests.
 * @param message - The validated message.
 * @returns `true` for a request that only reads and keeps no state on the connection.
 */
export function isPicaMobileParallelRead(
  message: PicaMobileClientMessage,
): boolean {
  return PARALLEL_READ_TYPES.has(message.type);
}

/**
 * Orders the work of one connection: messages that change something or keep
 * state run one after another, reads run next to each other.
 * @remarks
 * A read starts once every message that arrived before it ended, so it still
 * sees the effect of an earlier write and of the authentication. It does not
 * hold back any later message, and a slow read does not hold back another
 * read, so one slow request cannot make the rest wait for their turn.
 */
export class PicaMobileMessageLanes {
  private readonly ordered = new SerialQueue();

  /**
   * Runs a task after every earlier ordered task, and before the next one.
   * @param task - Work that handles its own errors.
   */
  public runOrdered(task: () => Promise<void>): void {
    void this.ordered.run(task);
  }

  /**
   * Runs a task once every earlier ordered task ended, next to other reads.
   * @param task - Work that handles its own errors.
   */
  public runRead(task: () => Promise<void>): void {
    void this.ordered.idle().then(task);
  }
}
