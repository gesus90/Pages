import { z } from "zod";

import { authenticatedUserContext } from "@/app/lib/auth.server";
import {
  assessRequestOrigin,
  requestEntryContext,
} from "@/app/lib/request-origin.server";
import { getApplicationServices } from "@/app/lib/services.server";
import {
  agentFailureResponse,
  AGENT_NO_STORE,
} from "@/app/lib/settings-actions/settings-agents-response.server";
import {
  AgentAccessDeniedError,
  AgentError,
} from "@/backend/error/AgentErrors";
import { logCaughtError } from "@/backend/logging/Logger";

import type { Route } from "./+types/agent-quota-reset-credit";

const resetCreditRequestSchema = z.object({
  idempotencyKey: z.string().min(1).max(100),
});

async function readIdempotencyKey(request: Request): Promise<string> {
  const mediaType = request.headers.get("Content-Type")?.split(";")[0]?.trim();
  if (request.method !== "POST" || mediaType !== "application/json")
    throw new AgentError("codex_reset_key_invalid");
  const body: unknown = await request.json().catch(() => null);
  const parsed = resetCreditRequestSchema.safeParse(body);
  if (!parsed.success) throw new AgentError("codex_reset_key_invalid");
  return parsed.data.idempotencyKey;
}

/**
 * Redeems one reset credit of the Codex connection of a card.
 * @remarks
 * Only `POST` with the UUID of the attempt redeems, and a person who is no
 * administrator of this connection is refused by the service on every call,
 * whatever the page showed. The answer names what Codex answered; the page
 * reads the card anew afterwards.
 */
export async function action({
  context,
  params,
  request,
}: Route.ActionArgs): Promise<Response> {
  try {
    const user = context.get(authenticatedUserContext);
    if (!user || assessRequestOrigin(request, context.get(requestEntryContext)))
      throw new AgentAccessDeniedError();
    const idempotencyKey = await readIdempotencyKey(request);
    const { codexResetCreditService } = await getApplicationServices();
    const outcome = await codexResetCreditService.redeem(
      user.id,
      params.connectionId,
      idempotencyKey,
    );
    return Response.json({ outcome }, { headers: AGENT_NO_STORE });
  } catch (error: unknown) {
    logCaughtError("agent_quota_reset_credit", error);
    return agentFailureResponse(error, "codex-reset-credit");
  }
}
