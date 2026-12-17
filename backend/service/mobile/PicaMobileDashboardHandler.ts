import { logCaughtError } from "@/backend/logging/Logger";
import { PICA_MOBILE_MAXIMUM_DASHBOARD_FRAME_LENGTH } from "@/definition/PicaMobileDashboard";
import { PICA_MOBILE_ERROR_CODE } from "@/definition/PicaMobileProtocol";

import {
  encodePicaMobileAvatar,
  encodePicaMobileDashboard,
} from "./PicaMobileMessages";

import type { PicaMobileDashboardPayload } from "@/definition/PicaMobileProtocol";
import type {
  PicaMobileDashboardProvider,
  PicaMobileSessionIdentity,
} from "./PicaMobileDashboardProvider";
import type { PicaMobileClientMessage } from "./PicaMobileMessages";
import type { PicaMobilePlansHost } from "./plans/PicaMobilePlansHandler";

/** A request of `dashboard.v1`. */
export type PicaMobileDashboardMessage = Extract<
  PicaMobileClientMessage,
  { readonly type: "dashboard_get" | "avatar_get" }
>;

const COMPONENT = "PicaMobileConnection";

/** The projects without the ticket counts of their statuses. */
function withoutStatuses(
  dashboard: PicaMobileDashboardPayload,
): PicaMobileDashboardPayload {
  if (dashboard.projects.status !== "ready") {
    return dashboard;
  }

  return {
    ...dashboard,
    projects: {
      status: "ready",
      items: dashboard.projects.items.map((project) => ({
        id: project.id,
        name: project.name,
        icon: project.icon,
        assigned: project.assigned,
        progress: project.progress,
      })),
    },
  };
}

/** The shorter forms of a dashboard, the mildest first. */
function* shorterDashboards(
  dashboard: PicaMobileDashboardPayload,
): Generator<PicaMobileDashboardPayload> {
  yield dashboard;

  const plain = withoutStatuses(dashboard);

  if (plain.projects.status !== "ready") {
    return;
  }

  yield plain;

  const { items } = plain.projects;
  let count = items.length;

  while (count > 0) {
    count = Math.floor(count / 2);

    yield {
      ...plain,
      projects: { status: "ready", items: items.slice(0, count) },
    };
  }
}

/**
 * Builds the `dashboard` frame within the limit of the app.
 * @param requestId - Identifier of the `dashboard_get` that is answered.
 * @param dashboard - The answer.
 * @returns The frame. One that is too long first loses the ticket counts of
 * the statuses and then the last projects, half of them at a time; every
 * other section is limited to a few short items.
 */
function encodeDashboardWithinLimit(
  requestId: string,
  dashboard: PicaMobileDashboardPayload,
): string {
  let frame = "";

  for (const candidate of shorterDashboards(dashboard)) {
    frame = encodePicaMobileDashboard(requestId, candidate);

    if (frame.length <= PICA_MOBILE_MAXIMUM_DASHBOARD_FRAME_LENGTH) {
      break;
    }
  }

  return frame;
}

/**
 * Answers `dashboard_get` and `avatar_get` for one connection.
 * @remarks
 * Without a provider both requests are unknown. They need an authenticated
 * connection; the provider decides from the current rights of the account.
 */
export class PicaMobileDashboardHandler {
  private readonly provider: PicaMobileDashboardProvider | undefined;
  private readonly host: PicaMobilePlansHost;

  /**
   * Creates the handler.
   * @param provider - The business answers; none: the requests are unknown.
   * @param host - The connection the handler answers on.
   */
  public constructor(
    provider: PicaMobileDashboardProvider | undefined,
    host: PicaMobilePlansHost,
  ) {
    this.provider = provider;
    this.host = host;
  }

  /**
   * Handles one request of `dashboard.v1`.
   * @param message - A request that passed every check of its payload.
   */
  public async handle(message: PicaMobileDashboardMessage): Promise<void> {
    const { provider, host } = this;

    // A read queued behind a message that ended the connection would only be thrown away.
    if (!host.isOpen()) return;

    if (provider === undefined) {
      host.reject({
        code: PICA_MOBILE_ERROR_CODE.UNKNOWN_TYPE,
        message: "The message type is not known.",
        requestId: message.requestId,
      });
      return;
    }

    const session = host.session();

    if (session === null) {
      host.rejectUnauthenticated(message.requestId);
      return;
    }

    try {
      await (message.type === "dashboard_get"
        ? this.answerDashboard(message.requestId, provider, session)
        : this.answerAvatar(message, provider, session));
    } catch (error: unknown) {
      logCaughtError(COMPONENT, error);

      host.reportFailure(message.requestId, error);
    }
  }

  private async answerDashboard(
    requestId: string,
    provider: PicaMobileDashboardProvider,
    session: PicaMobileSessionIdentity,
  ): Promise<void> {
    const outcome = await provider.readDashboard(session);

    if (!this.host.isOpen()) return;

    if (outcome.kind === "sessionEnded") {
      this.host.endSession(requestId);
      return;
    }

    this.host.acknowledge();
    this.host.send(encodeDashboardWithinLimit(requestId, outcome.dashboard));
  }

  private async answerAvatar(
    message: Extract<
      PicaMobileDashboardMessage,
      { readonly type: "avatar_get" }
    >,
    provider: PicaMobileDashboardProvider,
    session: PicaMobileSessionIdentity,
  ): Promise<void> {
    const outcome = await provider.readAvatar(session, message.payload.version);

    if (!this.host.isOpen()) return;

    if (outcome.kind === "sessionEnded") {
      this.host.endSession(message.requestId);
    } else if (outcome.kind === "notFound") {
      this.host.reject({
        code: PICA_MOBILE_ERROR_CODE.INVALID_MESSAGE,
        message: "The requested avatar version is not available.",
        requestId: message.requestId,
      });
    } else {
      this.host.acknowledge();
      this.host.send(encodePicaMobileAvatar(message.requestId, outcome.avatar));
    }
  }
}
