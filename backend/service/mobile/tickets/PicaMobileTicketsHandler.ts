import { logCaughtError } from "@/backend/logging/Logger";
import { PICA_MOBILE_ERROR_CODE } from "@/definition/PicaMobileProtocol";

import { encodePicaMobileTicket } from "./PicaMobileTicketMessages";

import type { PicaMobilePlansHost } from "../plans/PicaMobilePlansHandler";
import type { PicaMobileTicketClientMessage } from "./PicaMobileTicketMessages";
import type { PicaMobileTicketsProvider } from "./PicaMobileTicketsProvider";

const COMPONENT = "PicaMobileTicketsHandler";

/**
 * Answers `tickets.v1` for one connection.
 * @remarks
 * Every request is answered once under its `requestId`: with `ticket`, also
 * `access: "gone"` for a ticket the account cannot read, with
 * `authentication_failed` and the end of the connection when the session
 * ended, or with `server_unavailable` when Pages cannot answer right now.
 */
export class PicaMobileTicketsHandler {
  private readonly provider: PicaMobileTicketsProvider | undefined;
  private readonly host: PicaMobilePlansHost;

  /**
   * Creates the handler.
   * @param provider - The ticket reader; none: `ticket_get` is unknown.
   * @param host - The connection the handler answers on.
   */
  public constructor(
    provider: PicaMobileTicketsProvider | undefined,
    host: PicaMobilePlansHost,
  ) {
    this.provider = provider;
    this.host = host;
  }

  /**
   * Handles one `ticket_get`.
   * @param message - A request that passed every check of its payload.
   */
  public async handle(message: PicaMobileTicketClientMessage): Promise<void> {
    const { host, provider } = this;
    const { requestId } = message;
    if (!host.isOpen()) return;
    if (provider === undefined) {
      host.reject({
        code: PICA_MOBILE_ERROR_CODE.UNKNOWN_TYPE,
        message: "The message type is not known.",
        requestId,
      });
      return;
    }
    const session = host.session();
    if (session === null) {
      host.rejectUnauthenticated(requestId);
      return;
    }

    try {
      const outcome = await provider.readTicket(session, message.payload.key);
      if (!host.isOpen()) return;
      if (outcome.kind === "sessionEnded") {
        host.endSession(requestId);
        return;
      }
      host.acknowledge();
      host.send(encodePicaMobileTicket(requestId, outcome.payload));
    } catch (error: unknown) {
      logCaughtError(COMPONENT, error);

      host.reportFailure(requestId, error);
    }
  }
}
