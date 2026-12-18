import { logCaughtError } from "@/backend/logging/Logger";
import { PICA_MOBILE_ERROR_CODE } from "@/definition/PicaMobileProtocol";

import { encodePicaMobileUsage } from "./PicaMobileUsageMessages";

import type { PicaMobileUsagePayload } from "@/definition/PicaMobileUsage";
import type { PicaMobileSessionIdentity } from "../PicaMobileDashboardProvider";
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
   * @remarks
   * `usage_refresh` waits for a provider and, after the checks of session and
   * extension, runs outside the queue of the connection: its other messages
   * stay answerable, and each card is sent as soon as its reading is ready.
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
    if (message.type === "usage_refresh") {
      void this.answer(provider, session, message);
      return;
    }
    await this.answer(provider, session, message);
  }

  /** Asks the provider and sends its answer; handles every error itself. */
  private async answer(
    provider: PicaMobileUsageProvider,
    session: PicaMobileSessionIdentity,
    message: PicaMobileUsageClientMessage,
  ): Promise<void> {
    const { host } = this;
    const { requestId } = message;
    try {
      const outcome = await provider.answer(session, message);
      if (!host.isOpen()) return;
      if (outcome.kind === "ready") {
        this.sendUsage(requestId, outcome.payload);
      } else if (outcome.kind === "sessionEnded") {
        host.endSession(requestId);
      } else {
        this.rejectUnknown(requestId);
      }
    } catch (error: unknown) {
      logCaughtError("PicaMobileUsageHandler", error);
      if (host.isOpen()) host.reportFailure(requestId, error);
    }
  }

  private sendUsage(requestId: string, payload: PicaMobileUsagePayload): void {
    const frame = encodePicaMobileUsage(requestId, payload);
    if (frame === null) {
      this.host.reportFailure(
        requestId,
        new Error("The usage reply exceeds its frame limit."),
      );
      return;
    }
    this.host.acknowledge();
    this.host.send(frame);
  }

  private rejectUnknown(requestId: string): void {
    this.host.reject({
      code: PICA_MOBILE_ERROR_CODE.UNKNOWN_TYPE,
      message: "The message type is not known.",
      requestId,
    });
  }
}
