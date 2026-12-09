import {
  mcpPlanBodyRequest,
  mcpPlanResponse,
  requireMcpPlanParameter,
  runMcpPlanRoute,
} from "@/app/lib/mcp-plan-route.server";

import type { McpPlanHandlers } from "@/app/lib/mcp-plan-route.server";
import type { Route } from "./+types/api-mcp-v1-plan-workspace-lock-force-release";

function handlers(params: Route.LoaderArgs["params"]): McpPlanHandlers {
  return {
    POST: async ({ api, identity, request }) =>
      mcpPlanResponse(
        await api.run(
          identity,
          "plans.workspace_locks.force_release",
          await mcpPlanBodyRequest(request, {
            planId: requireMcpPlanParameter(params.planId),
            runId: requireMcpPlanParameter(params.runId),
          }),
        ),
      ),
  };
}

/** Admits only paired-device POST requests; never interprets browser cookies as administrator permission. */
export async function loader({
  params,
  request,
}: Route.LoaderArgs): Promise<Response> {
  return runMcpPlanRoute(request, handlers(params));
}

/**
 * Reads or force-releases the reservations of an ended run (`POST .../force-release-workspace-locks`).
 * @remarks
 * Without `confirmed: true` the answer is the preview and nothing changes.
 * With it, `operationId`, `reason` and the `previewDigest` of the preview
 * are required, and only a current administrator is admitted.
 */
export async function action({
  params,
  request,
}: Route.ActionArgs): Promise<Response> {
  return runMcpPlanRoute(request, handlers(params));
}
