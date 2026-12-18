import { z } from "zod";

import type { WorkItemType } from "./Task";

/** Longest ticket description a `ticket` carries, in UTF-16 code units. */
export const PICA_MOBILE_MAXIMUM_TICKET_DESCRIPTION_LENGTH = 8_000;

/** Most children of a ticket a `ticket` lists; its counters still count every visible child. */
export const PICA_MOBILE_MAXIMUM_TICKET_CHILDREN = 20;

/** Longest ticket key `ticket_get` accepts, in UTF-16 code units. */
const MAXIMUM_TICKET_KEY_LENGTH = 200;

/**
 * Validates the request of `tickets.v1`: `ticket_get` names a ticket by its
 * key, such as `TICKET-12`.
 * @remarks
 * Unknown payload fields are ignored, as everywhere in version 1. Whether the
 * key names a ticket the account may read, the ticket service decides.
 */
export const picaMobileTicketRequestSchema = z.object({
  type: z.literal("ticket_get"),
  payload: z.object({
    key: z.string().min(1).max(MAXIMUM_TICKET_KEY_LENGTH),
  }),
});

/** The request of `tickets.v1` with its checked payload, without the envelope. */
export type PicaMobileTicketRequest = z.infer<
  typeof picaMobileTicketRequestSchema
>;

/** The workflow status of a ticket or of one of its children. */
export interface PicaMobileTicketStatus {
  /** Key of the workflow status, such as `in_progress`. */
  readonly key: string;
  /** Display name of the status. */
  readonly name: string;
  /** Whether the status counts as done. */
  readonly isDone: boolean;
}

/** A visible child of a ticket. */
export interface PicaMobileTicketChild {
  readonly key: string;
  readonly title: string;
  readonly status: PicaMobileTicketStatus;
}

/**
 * The visible children of a ticket.
 * @remarks
 * Archived children and children the account may not read are left out of
 * the list and of both counters.
 */
export interface PicaMobileTicketChildren {
  /** The first visible children in board order, at most {@link PICA_MOBILE_MAXIMUM_TICKET_CHILDREN}. */
  readonly items: readonly PicaMobileTicketChild[];
  /** Every visible child, also those beyond the list. */
  readonly total: number;
  /** The visible children in a done status, also those beyond the list. */
  readonly done: number;
}

/** A ticket the account may read, as `ticket` describes it. */
export interface PicaMobileTicket {
  readonly key: string;
  readonly title: string;
  readonly type: WorkItemType;
  readonly status: PicaMobileTicketStatus;
  readonly project: { readonly id: string; readonly name: string };
  /** The person the ticket is assigned to; `null` without one and for a ticket assigned to a group. */
  readonly assignee: { readonly id: string; readonly name: string } | null;
  /** Whether the ticket is archived; the account reads it with its usual read right. */
  readonly archived: boolean;
  /**
   * The stored description as text, at most
   * {@link PICA_MOBILE_MAXIMUM_TICKET_DESCRIPTION_LENGTH} code units and never
   * ending in half a character; `truncated` tells whether it was shortened.
   */
  readonly description: { readonly text: string; readonly truncated: boolean };
  readonly children: PicaMobileTicketChildren;
}

/**
 * The answer to `ticket_get`.
 * @remarks
 * `gone` is the same for a ticket that does not exist, was deleted or is not
 * visible to the account, and carries nothing about it.
 */
export type PicaMobileTicketPayload =
  | { readonly access: "ok"; readonly ticket: PicaMobileTicket }
  | { readonly access: "gone" };
