import {
  mcpDeviceFailure,
  mcpDeviceMethodNotAllowed,
  mcpDeviceResponse,
  readMcpDeviceBody,
} from "@/app/lib/mcp-device-response.server";
import { getApplicationServices } from "@/app/lib/services.server";
import {
  McpPicaSettingsApi,
  McpPicaSettingsError,
} from "@/backend/service/mcp/pica/McpPicaSettingsApi";

import type { Route } from "./+types/api-mcp-v1-pica-settings";

/**
 * Answers one request of the resource.
 * @remarks
 * A failure answers `{ "error": "<code>" }` with the stable details of the
 * API beside it, never a message of a service or a part of the request.
 */
async function respond(request: Request): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "PUT")
    return mcpDeviceMethodNotAllowed("GET, PUT");
  try {
    const services = await getApplicationServices();
    const api = new McpPicaSettingsApi(services.picaSettingsService, {
      devices: services.mcpDeviceService,
      accounts: services.userService,
    });
    const actor = await api.authenticate(request.headers.get("Authorization"));
    return mcpDeviceResponse(
      method === "GET"
        ? await api.read(actor.userId)
        : await api.save(actor.userId, await readMcpDeviceBody(request)),
    );
  } catch (error: unknown) {
    if (error instanceof McpPicaSettingsError)
      return mcpDeviceResponse(
        { error: error.code, ...error.details },
        error.status,
      );
    return mcpDeviceFailure(error);
  }
}

/**
 * Reads the system-wide model of Pica (`GET /api/mcp/v1/pica/settings`):
 * `isEnabled`, `selection` (`connectionId`, `model`, `reasoningEffort`),
 * `revision` and the models Pica can run.
 * @remarks
 * Only the device token of a paired machine admits a request, and only for
 * an account with agent administration; anyone else gets `forbidden`.
 */
export async function loader({ request }: Route.LoaderArgs): Promise<Response> {
  return respond(request);
}

/**
 * Saves the switch and the selection (`PUT` with `isEnabled`, `selection` and
 * the `revision` that was read). A stale revision answers `profile_conflict`
 * with `409`; a model or level Pica cannot run answers `model_not_allowed`.
 * Saving a changed selection ends the running Pica sessions.
 */
export async function action({ request }: Route.ActionArgs): Promise<Response> {
  return respond(request);
}
