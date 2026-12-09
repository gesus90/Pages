import {
  mcpPlanQueryRequest,
  mcpPlanResponse,
  runMcpPlanRoute,
} from "@/app/lib/mcp-plan-route.server";

import type { McpPlanHandlers } from "@/app/lib/mcp-plan-route.server";
import type { Route } from "./+types/api-mcp-v1-plan-capabilities";

/** The methods of this resource. */
function handlers(): McpPlanHandlers {
  return {
    GET: async ({ api, identity, request }) =>
      mcpPlanResponse(
        await api.readCapabilities(identity, mcpPlanQueryRequest(request)),
      ),
  };
}

/**
 * Reads the plan contract and its operations (`GET /api/mcp/v1/plans/capabilities`).
 * @remarks
 * Only the device token of a paired machine admits a request. The contract
 * version and the operations are answered at the top level as well as in
 * `capabilities`, because the MCP program decides on them from the top level.
 */
export async function loader({ request }: Route.LoaderArgs): Promise<Response> {
  return runMcpPlanRoute(request, handlers());
}
