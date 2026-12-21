import {
  PICA_MOBILE_ERROR_CODE,
  PICA_MOBILE_PROTOCOL_VERSION,
} from "@/definition/PicaMobileProtocol";
import { picaMobilePlanEditRequestSchema } from "@/definition/PicaMobilePlanEdit";

import type {
  PicaMobilePlanEditAnswer,
  PicaMobilePlanEditRequest,
  PicaMobilePlanEditRequestType,
} from "@/definition/PicaMobilePlanEdit";
import type { PicaMobileRejection } from "../PicaMobileMessages";

/** A request of `plans.edit.v1` that passed every check of its payload. */
export type PicaMobilePlanEditClientMessage = PicaMobilePlanEditRequest & {
  readonly requestId: string;
};

/** The outcome of reading the payload of a request of `plans.edit.v1`. */
export type PicaMobilePlanEditParseResult =
  | { readonly ok: true; readonly message: PicaMobilePlanEditClientMessage }
  | { readonly ok: false; readonly rejection: PicaMobileRejection };

// The type table of the protocol definition is at its file limit, so these
// requests are named by their schema alone, like the newer conversation ones.
const PLAN_EDIT_REQUEST_TYPES: ReadonlySet<string> =
  new Set<PicaMobilePlanEditRequestType>([
    "plan_edit_get",
    "plan_models_get",
    "plan_node_save",
    "plan_ticket_search",
    "plan_stack_save",
    "plan_start",
  ]);

/** Whether the request uses the optional model editing extension. */
export function requestsPlanModels(
  request: PicaMobilePlanEditRequest,
): boolean {
  return (
    request.type === "plan_models_get" ||
    request.type === "plan_node_save" ||
    ("models" in request.payload && request.payload.models === true)
  );
}

/**
 * Tells whether a checked message is a request of `plans.edit.v1`.
 * @param message - A message that passed every check of its payload.
 * @returns `true` for requests of the plan editor and its extensions.
 */
export function isPicaMobilePlanEditMessage(message: {
  readonly type: string;
}): message is PicaMobilePlanEditClientMessage {
  return PLAN_EDIT_REQUEST_TYPES.has(message.type);
}

/**
 * Reads a request of `plans.edit.v1`.
 * @param type - The type of the envelope.
 * @param requestId - The checked request identifier.
 * @param payload - The payload object of the envelope.
 * @returns The message or its rejection; `null` when the type belongs to no
 * request of the plan editing.
 * @remarks
 * A payload that breaks the contract is refused with `invalid_message`, as
 * the other requests of the plans are.
 */
export function parsePicaMobilePlanEditPayload(
  type: string,
  requestId: string,
  payload: Readonly<Record<string, unknown>>,
): PicaMobilePlanEditParseResult | null {
  if (!PLAN_EDIT_REQUEST_TYPES.has(type)) return null;

  const parsed = picaMobilePlanEditRequestSchema.safeParse({ type, payload });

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
 * Builds the text frame of an answer of `plans.edit.v1`.
 * @param requestId - Identifier of the request that is answered.
 * @param answer - Type and payload of the answer.
 * @returns The frame content.
 */
export function encodePicaMobilePlanEdit(
  requestId: string,
  answer: PicaMobilePlanEditAnswer,
): string {
  return JSON.stringify({
    version: PICA_MOBILE_PROTOCOL_VERSION,
    requestId,
    ...answer,
  });
}
