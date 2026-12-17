import { logCaughtError } from "@/backend/logging/Logger";
import { PICA_MOBILE_ERROR_CODE } from "@/definition/PicaMobileProtocol";

import { encodePicaMobileUsage } from "./PicaMobileUsageMessages";

import type { PicaMobilePlansHost } from "../plans/PicaMobilePlansHandler";
import type { PicaMobileUsageClientMessage } from "./PicaMobileUsageMessages";
import type { PicaMobileUsageProvider } from "./PicaMobileUsageProvider";

/** Answers usage requests on one Mobile connection. */
export class PicaMobileUsageHandler {
  private readonly provider: PicaMobileUsageProvider | undefined;
  private readonly host: PicaMobilePlansHost;
  private isAvailable = false;

  /**
   * Creates the handler.
   * @param provider - The usage provider, when the gateway offers the extension.
   * @param host - The connection the handler answers on.
   */
  public constructor(
    provider: PicaMobileUsageProvider | undefined,
    host: PicaMobilePlansHost,
  ) {
    this.provider = provider;
    this.host = host;
  }

  /** Enables requests after the connection advertised `usage.v1`. */
  public enable(): void {
    this.isAvailable = true;
  }

  /**
   * Handles one usage request.
   * @param message - The validated request and its identifier.
   */
  public async handle(message: PicaMobileUsageClientMessage): Promise<void> {
    const { host, provider } = this;
    const { requestId } = message;
    if (!host.isOpen()) return;
    if (provider === undefined) {
      this.rejectUnknown(requestId);
      return;
    }
    const session = host.session();
    if (session === null) {
      host.rejectUnauthenticated(requestId);
      return;
    }
    if (!this.isAvailable) {
      this.rejectUnknown(requestId);
      return;
    }

    try {
      const outcome = await provider.answer(session, message);
      if (!host.isOpen()) return;
      if (outcome.kind === "ready") {
        const frame = encodePicaMobileUsage(requestId, outcome.payload);
        if (frame === null) {
          host.reportFailure(
            requestId,
            new Error("The usage reply exceeds its frame limit."),
          );
          return;
        }
        host.acknowledge();
        host.send(frame);
      } else if (outcome.kind === "sessionEnded") {
        host.endSession(requestId);
      } else {
        this.rejectUnknown(requestId);
      }
    } catch (error: unknown) {
      logCaughtError("PicaMobileUsageHandler", error);
      host.reportFailure(requestId, error);
    }
  }

  private rejectUnknown(requestId: string): void {
    this.host.reject({
      code: PICA_MOBILE_ERROR_CODE.UNKNOWN_TYPE,
      message: "The message type is not known.",
      requestId,
    });
  }
}
