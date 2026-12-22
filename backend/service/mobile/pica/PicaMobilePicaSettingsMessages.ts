import { picaMobilePicaSettingsRequestSchema } from "@/definition/PicaMobilePicaSettings";
import {
  PICA_MOBILE_CLIENT_MESSAGE_TYPE,
  PICA_MOBILE_ERROR_CODE,
  PICA_MOBILE_PROTOCOL_VERSION,
  PICA_MOBILE_SERVER_MESSAGE_TYPE,
} from "@/definition/PicaMobileProtocol";

import type {
  PicaMobilePicaSettingsPayload,
  PicaMobilePicaSettingsRequest,
} from "@/definition/PicaMobilePicaSettings";
import type { PicaMobileServerMessage } from "@/definition/PicaMobileProtocol";
import type { PicaMobileParseResult } from "../PicaMobileMessages";

/** A request of `pica.settings.v1` that passed every check, with its correlation identifier. */
export type PicaMobilePicaSettingsClientMessage =
  PicaMobilePicaSettingsRequest & {
    readonly requestId: string;
  };

const PICA_SETTINGS_TYPES: ReadonlySet<string> = new Set<
  PicaMobilePicaSettingsRequest["type"]
>([
  PICA_MOBILE_CLIENT_MESSAGE_TYPE.PICA_SETTINGS_GET,
  PICA_MOBILE_CLIENT_MESSAGE_TYPE.PICA_SETTINGS_SAVE,
]);

/**
 * Tells whether a validated message belongs to `pica.settings.v1`.
 * @param message - The validated message.
 * @returns Whether it is `pica_settings_get` or `pica_settings_save`.
 */
export function isPicaMobilePicaSettingsMessage(message: {
  readonly type: string;
}): message is PicaMobilePicaSettingsClientMessage {
  return PICA_SETTINGS_TYPES.has(message.type);
}

/**
 * Reads a request of `pica.settings.v1`.
 * @param type - The type of the envelope.
 * @param requestId - The validated request identifier.
 * @param payload - The payload object of the envelope.
 * @returns The request or its rejection, or `null` for another extension.
 * @remarks
 * Both payloads are strict: an unknown field is refused like a missing one.
 */
export function parsePicaMobilePicaSettingsPayload(
  type: string,
  requestId: string,
  payload: Readonly<Record<string, unknown>>,
): PicaMobileParseResult | null {
  if (!PICA_SETTINGS_TYPES.has(type)) return null;
  const parsed = picaMobilePicaSettingsRequestSchema.safeParse({
    type,
    payload,
  });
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

/**
 * Builds the text frame that answers `pica_settings_get` and `pica_settings_save`.
 * @param requestId - Identifier of the request that is answered.
 * @param payload - The Pica settings as they are now.
 * @returns The frame content.
 */
export function encodePicaMobilePicaSettings(
  requestId: string,
  payload: PicaMobilePicaSettingsPayload,
): string {
  const message: PicaMobileServerMessage = {
    version: PICA_MOBILE_PROTOCOL_VERSION,
    type: PICA_MOBILE_SERVER_MESSAGE_TYPE.PICA_SETTINGS,
    requestId,
    payload,
  };
  return JSON.stringify(message);
}
