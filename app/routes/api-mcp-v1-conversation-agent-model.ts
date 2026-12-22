import {
  mcpConversationResponse,
  readMcpConversationBody,
  runMcpConversationRoute,
} from "@/app/lib/mcp-conversation-route.server";

import type { McpConversationHandlers } from "@/app/lib/mcp-conversation-route.server";
import type { Route } from "./+types/api-mcp-v1-conversation-agent-model";

/** The methods of this resource for the parameters of the request. */
function handlers(params: Route.LoaderArgs["params"]): McpConversationHandlers {
  const chat = {
    conversationId: params.conversationId,
    agentId: params.agentId,
  };
  return {
    GET: async ({ agentModels, account }) =>
      mcpConversationResponse(await agentModels.read(account, chat)),
    PUT: async ({ agentModels, account, request }) =>
      mcpConversationResponse(
        await agentModels.set(
          account,
          chat,
          await readMcpConversationBody(request),
        ),
      ),
    DELETE: async ({ agentModels, account }) =>
      mcpConversationResponse(await agentModels.reset(account, chat)),
  };
}

/**
 * Reads the model of an agent in a group chat
 * (`GET /api/mcp/v1/conversations/{conversationId}/agents/{agentId}/model`).
 * @remarks
 * Only the device token of a paired machine admits a request. The account
 * reads the overview of the chat menu: the agent's own model, the choice of
 * the group and the models it offers, for a group it belongs to.
 */
export async function loader({
  params,
  request,
}: Route.LoaderArgs): Promise<Response> {
  return runMcpConversationRoute(request, handlers(params));
}

/**
 * Chooses a model for the agent in this group (`PUT` with `connectionId`,
 * `model` and `reasoningEffort`) or resets the group to the agent's own model
 * (`DELETE`), with the rights of the chat menu, so only an account that may
 * steer the agents of the group changes it. The agent's own model stays as it
 * is, and the choice lasts until it is reset.
 */
export async function action({
  params,
  request,
}: Route.ActionArgs): Promise<Response> {
  return runMcpConversationRoute(request, handlers(params));
}
