import {
  PICA_MOBILE_ERROR_CODE,
  PICA_MOBILE_PROTOCOL_VERSION,
} from "@/definition/PicaMobileProtocol";
import { picaMobileTicketRequestSchema } from "@/definition/PicaMobileTickets";

import type { PicaMobileServerMessage } from "@/definition/PicaMobileProtocol";
import type {
  PicaMobileTicketPayload,
  PicaMobileTicketRequest,
} from "@/definition/PicaMobileTickets";
import type { PicaMobileParseResult } from "../PicaMobileMessages";

/** The request of `tickets.v1` that passed every check, with its correlation identifier. */
export type PicaMobileTicketClientMessage = PicaMobileTicketRequest & {
  readonly requestId: string;
};

const TICKET_GET_TYPE: PicaMobileTicketRequest["type"] = "ticket_get";

/**
 * Tells whether a validated message belongs to `tickets.v1`.
 * @param message - The validated message.
 * @returns Whether it is `ticket_get`.
 */
export function isPicaMobileTicketMessage(message: {
  readonly type: string;
}): message is PicaMobileTicketClientMessage {
  return message.type === TICKET_GET_TYPE;
}

/**
 * Reads the request of `tickets.v1`.
 * @param type - The type of the envelope.
 * @param requestId - The validated request identifier.
 * @param payload - The payload object of the envelope.
 * @returns The request or its rejection, or `null` for another extension.
 */
export function parsePicaMobileTicketPayload(
  type: string,
  requestId: string,
  payload: Readonly<Record<string, unknown>>,
): PicaMobileParseResult | null {
  if (type !== TICKET_GET_TYPE) return null;
  const parsed = picaMobileTicketRequestSchema.safeParse({ type, payload });
  return parsed.success
    ? { ok: true, message: { ...parsed.data, requestId } }
    : {
        ok: false,
        rejection: {
          code: PICA_MOBILE_ERROR_CODE.INVALID_MESSAGE,
          message:
            'The payload of "ticket_get" needs a "key" of 1 to 200 characters.',
          requestId,
        },
      };
}

/**
 * Builds the text frame that answers `ticket_get`.
 * @param requestId - Identifier of the `ticket_get` message that is answered.
 * @param payload - The ticket, or `gone` for a missing or hidden one.
 * @returns The frame content.
 */
export function encodePicaMobileTicket(
  requestId: string,
  payload: PicaMobileTicketPayload,
): string {
  const message: PicaMobileServerMessage = {
    version: PICA_MOBILE_PROTOCOL_VERSION,
    type: "ticket",
    requestId,
    payload,
  };
  return JSON.stringify(message);
}
