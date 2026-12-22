import { logCaughtError } from "@/backend/logging/Logger";
import { PICA_MOBILE_ERROR_CODE } from "@/definition/PicaMobileProtocol";

import { encodePicaMobilePicaSettings } from "./PicaMobilePicaSettingsMessages";

import type { PicaMobilePlansHost } from "../plans/PicaMobilePlansHandler";
import type { PicaMobilePicaSettingsClientMessage } from "./PicaMobilePicaSettingsMessages";
import type {
  PicaMobilePicaSettingsOutcome,
  PicaMobilePicaSettingsProvider,
} from "./PicaMobilePicaSettingsProvider";

const COMPONENT = "PicaMobilePicaSettingsHandler";

/**
 * Answers `pica.settings.v1` for one connection.
 * @remarks
 * Every request is answered once under its `requestId`: with
 * `pica_settings`, with `error` and `forbidden`, `conflict` or
 * `invalid_request` when Pages refuses it, with `authentication_failed` and
 * the end of the connection when the session ended, or with
 * `server_unavailable` when Pages cannot answer right now.
 */
export class PicaMobilePicaSettingsHandler {
  private readonly provider: PicaMobilePicaSettingsProvider | undefined;
  private readonly host: PicaMobilePlansHost;

  /**
   * Creates the handler.
   * @param provider - The Pica settings; none: both requests are unknown.
   * @param host - The connection the handler answers on.
   */
  public constructor(
    provider: PicaMobilePicaSettingsProvider | undefined,
    host: PicaMobilePlansHost,
  ) {
    this.provider = provider;
    this.host = host;
  }

  /**
   * Handles one `pica_settings_get` or `pica_settings_save`.
   * @param message - A request that passed every check of its payload.
   */
  public async handle(
    message: PicaMobilePicaSettingsClientMessage,
  ): Promise<void> {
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
      const outcome =
        message.type === "pica_settings_get"
          ? await provider.read(session)
          : await provider.save(session, message.payload);
      if (host.isOpen()) this.answer(requestId, outcome);
    } catch (error: unknown) {
      logCaughtError(COMPONENT, error);

      host.reportFailure(requestId, error);
    }
  }

  private answer(
    requestId: string,
    outcome: PicaMobilePicaSettingsOutcome,
  ): void {
    const { host } = this;
    if (outcome.kind === "sessionEnded") {
      host.endSession(requestId);
      return;
    }
    if (outcome.kind === "refused") {
      host.reject({
        code: outcome.code,
        message: outcome.message,
        requestId,
        ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
        ...(outcome.currentRevision === undefined
          ? {}
          : { currentRevision: outcome.currentRevision }),
      });
      return;
    }
    host.acknowledge();
    host.send(encodePicaMobilePicaSettings(requestId, outcome.payload));
  }
}
