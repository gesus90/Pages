import {
  PICA_MOBILE_CLIENT_MESSAGE_TYPE,
  PICA_MOBILE_ERROR_CODE,
  PICA_MOBILE_PROTOCOL_VERSION,
  PICA_MOBILE_SERVER_MESSAGE_TYPE,
} from "@/definition/PicaMobileProtocol";
import {
  PICA_MOBILE_MAXIMUM_USAGE_ACCOUNTS,
  PICA_MOBILE_MAXIMUM_USAGE_FRAME_LENGTH,
  picaMobileUsageRequestSchema,
} from "@/definition/PicaMobileUsage";

import type { PicaMobileServerMessage } from "@/definition/PicaMobileProtocol";
import type {
  PicaMobileUsagePayload,
  PicaMobileUsageRequest,
} from "@/definition/PicaMobileUsage";
import type { PicaMobileParseResult } from "../PicaMobileMessages";

/** A validated usage request with its correlation identifier. */
export type PicaMobileUsageClientMessage = PicaMobileUsageRequest & {
  readonly requestId: string;
};

function isUsageType(type: string): boolean {
  return (
    type === PICA_MOBILE_CLIENT_MESSAGE_TYPE.USAGE_GET ||
    type === PICA_MOBILE_CLIENT_MESSAGE_TYPE.USAGE_REFRESH
  );
}

/**
 * Tells whether a validated message belongs to `usage.v1`.
 * @param message - The validated message.
 * @returns Whether its type is a usage request.
 */
export function isPicaMobileUsageMessage(message: {
  readonly type: string;
}): message is PicaMobileUsageClientMessage {
  return isUsageType(message.type);
}

/**
 * Reads a request of `usage.v1`.
 * @param type - The type of the envelope.
 * @param requestId - The validated request identifier.
 * @param payload - The payload object of the envelope.
 * @returns The request or its rejection, or `null` for another extension.
 */
export function parsePicaMobileUsagePayload(
  type: string,
  requestId: string,
  payload: Readonly<Record<string, unknown>>,
): PicaMobileParseResult | null {
  if (!isUsageType(type)) return null;
  const parsed = picaMobileUsageRequestSchema.safeParse({ type, payload });
  return parsed.success
    ? { ok: true, message: { ...parsed.data, requestId } }
    : {
        ok: false,
        rejection: {
          code: PICA_MOBILE_ERROR_CODE.INVALID_MESSAGE,
          message: `The payload of "${type}" is invalid.`,
          requestId,
        },
      };
}

function encode(requestId: string, payload: PicaMobileUsagePayload): string {
  const message: PicaMobileServerMessage = {
    version: PICA_MOBILE_PROTOCOL_VERSION,
    type: PICA_MOBILE_SERVER_MESSAGE_TYPE.USAGE,
    requestId,
    payload,
  };
  return JSON.stringify(message);
}

/**
 * Encodes a usage frame within the account and character limits.
 * @param requestId - The request being answered.
 * @param payload - The response in card order.
 * @returns The fitting frame, or `null` for an oversized single-card reply.
 */
export function encodePicaMobileUsage(
  requestId: string,
  payload: PicaMobileUsagePayload,
): string | null {
  const accounts = payload.accounts.slice(
    0,
    PICA_MOBILE_MAXIMUM_USAGE_ACCOUNTS,
  );
  const frame = encode(requestId, { ...payload, accounts });
  if (frame.length <= PICA_MOBILE_MAXIMUM_USAGE_FRAME_LENGTH) return frame;
  if (payload.connectionId !== undefined) return null;

  let low = 0;
  let high = accounts.length - 1;
  let fitting = encode(requestId, { ...payload, accounts: [] });
  while (low <= high) {
    const count = Math.floor((low + high) / 2);
    const candidate = encode(requestId, {
      ...payload,
      accounts: accounts.slice(0, count),
    });
    if (candidate.length <= PICA_MOBILE_MAXIMUM_USAGE_FRAME_LENGTH) {
      fitting = candidate;
      low = count + 1;
    } else {
      high = count - 1;
    }
  }
  return fitting;
}
