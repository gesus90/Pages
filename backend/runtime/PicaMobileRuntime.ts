import { getApplicationServices } from "@/app/lib/services.server";
import { logDiagnostic } from "@/backend/logging/Logger";
import { PagesPicaMobileAuthenticator } from "@/backend/service/mobile/PicaMobileAuthenticator";
import { PagesPicaMobileDashboard } from "@/backend/service/mobile/PicaMobileDashboardService";
import { PicaMobileGateway } from "@/backend/service/mobile/PicaMobileGateway";
import { PicaMobileRelay } from "@/backend/service/mobile/PicaMobileRelay";
import { sharedConversationAnswerStream } from "@/backend/service/conversation/ConversationAnswerStream";
import { sharedConversationEvents } from "@/backend/service/conversation/ConversationEvents";
import { PagesPicaMobileCalendar } from "@/backend/service/mobile/calendar/PagesPicaMobileCalendar";
import { PagesPicaMobileChat } from "@/backend/service/mobile/chat/PagesPicaMobileChat";
import { PagesPicaMobileConversations } from "@/backend/service/mobile/conversations/PagesPicaMobileConversations";
import { PagesPicaMobileNotifications } from "@/backend/service/mobile/notifications/PagesPicaMobileNotifications";
import { PagesPicaMobilePicaSettings } from "@/backend/service/mobile/pica/PicaMobilePicaSettingsProvider";
import { PagesPicaMobilePlans } from "@/backend/service/mobile/plans/PagesPicaMobilePlans";
import { PagesPicaMobilePlanControl } from "@/backend/service/mobile/plans/PagesPicaMobilePlanControl";
import { PagesPicaMobilePlanEdit } from "@/backend/service/mobile/plans/PagesPicaMobilePlanEdit";
import { PagesPicaMobileSpeech } from "@/backend/service/mobile/speech/PagesPicaMobileSpeech";
import { PicaMobilePlanRunObserver } from "@/backend/service/mobile/plans/PicaMobilePlanRunObserver";
import { PagesPicaMobileTickets } from "@/backend/service/mobile/tickets/PicaMobileTicketsProvider";
import { PagesPicaMobileUsage } from "@/backend/service/mobile/usage/PicaMobileUsageProvider";
import { sharedAgentPlanRunObservers } from "@/backend/service/agents/AgentPlanRunObservers";
import { PAGES_VERSION } from "@/definition/Version";

import { registerShutdownTask } from "./ProcessLifecycle";

import type { PagesConfig } from "@/backend/config/PagesConfig";
import type { PagesRuntime } from "./PagesRuntime";

declare global {
  var pagesPicaMobileGateway: PicaMobileGateway | undefined;
}

/** The relay side while `pages-core` holds the app's port. */
function createRelay(config: PagesConfig): PicaMobileRelay | undefined {
  const { pagesCoreSecret, picaMobileRelayPort } = config;

  return pagesCoreSecret === undefined || picaMobileRelayPort === undefined
    ? undefined
    : new PicaMobileRelay({
        secret: pagesCoreSecret,
        port: picaMobileRelayPort,
      });
}

function createMobileCalendar(): PagesPicaMobileCalendar {
  return new PagesPicaMobileCalendar(async () => {
    const services = await getApplicationServices();

    return {
      authService: services.authService,
      calendarService: services.calendarService,
      liveChangeAudience: services.liveChangeAudience,
      pagesEventPublisher: services.pagesEventPublisher,
    };
  });
}

function createMobileUsage(): PagesPicaMobileUsage {
  return new PagesPicaMobileUsage(async () => {
    const services = await getApplicationServices();
    return {
      authService: services.authService,
      quotaService: services.quotaService,
      quotaConnectionAccess: services.quotaConnectionAccess,
      quotaCardOrderService: services.quotaCardOrderService,
    };
  });
}

/** Reads tickets for `tickets.v1` through the ticket service of the web view. */
function createMobileTickets(): PagesPicaMobileTickets {
  return new PagesPicaMobileTickets(async () => {
    const services = await getApplicationServices();

    return {
      authService: services.authService,
      taskService: services.taskService,
    };
  });
}

/**
 * Reads and saves the Pica settings for `pica.settings.v1` through the
 * service of the web settings, which also stops running Pica sessions.
 */
function createMobilePicaSettings(): PagesPicaMobilePicaSettings {
  return new PagesPicaMobilePicaSettings(async () => {
    const services = await getApplicationServices();

    return {
      authService: services.authService,
      picaSettingsService: services.picaSettingsService,
    };
  });
}

/**
 * The answers of `conversations.v1` from the stored conversations of Pages,
 * for the endpoint of Pica Mobile and the channel of the browser.
 * @returns A provider that resolves the services on its first request.
 */
export function createMobileConversations(): PagesPicaMobileConversations {
  return new PagesPicaMobileConversations({
    resolveServices: async () => {
      const services = await getApplicationServices();

      return {
        authService: services.authService,
        conversationReader: services.conversationReader,
        conversationService: services.conversationService,
        userService: services.userService,
        agentReplies: services.conversationAgentReplies,
        agentQuestions: services.agentChatQuestions,
        agentDirectory: services.conversationDirectory,
        agentSessions: services.agentChatSessionService,
      };
    },
    events: sharedConversationEvents(),
  });
}

function createGateway(
  runtime: PagesRuntime,
  webPort: number | undefined,
  runs: PicaMobilePlanRunObserver,
): PicaMobileGateway {
  return new PicaMobileGateway({
    authenticator: new PagesPicaMobileAuthenticator(
      async () => (await getApplicationServices()).authService,
    ),
    dashboard: new PagesPicaMobileDashboard(async () => {
      const services = await getApplicationServices();

      return {
        authService: services.authService,
        agentPlanActiveRunService: services.agentPlanActiveRunService,
        agentPlanDashboardRunService: services.agentPlanDashboardRunService,
        permissionService: services.permissionService,
        projectService: services.projectService,
        taskService: services.taskService,
        userService: services.userService,
      };
    }),
    notifications: new PagesPicaMobileNotifications(async () => {
      const services = await getApplicationServices();

      return {
        authService: services.authService,
        sessionService: services.sessionService,
        picaMobileNotifications: services.picaMobileNotifications,
      };
    }),
    plans: new PagesPicaMobilePlans({
      resolveServices: async () => {
        const services = await getApplicationServices();

        return {
          authService: services.authService,
          agentPlanOverviewService: services.agentPlanOverviewService,
        };
      },
      observer: runs,
      control: new PagesPicaMobilePlanControl(async () => {
        const services = await getApplicationServices();

        return {
          authService: services.authService,
          agentPlanOverviewService: services.agentPlanOverviewService,
          agentPlanService: services.agentPlanService,
          agentPlanCommands: services.agentPlanCommands,
        };
      }),
      edit: new PagesPicaMobilePlanEdit(async () => {
        const services = await getApplicationServices();

        return {
          authService: services.authService,
          agentPlanService: services.agentPlanService,
          agentPlanCommands: services.agentPlanCommands,
        };
      }),
    }),
    chat: new PagesPicaMobileChat(async () => {
      const services = await getApplicationServices();

      return {
        authService: services.authService,
        chatSessionService: services.chatSessionService,
        chatService: services.chatService,
        picaAcpService: services.picaAcpService,
        chatAttachmentService: services.chatAttachmentService,
        picaAdminService: services.picaAdminService,
      };
    }),
    conversations: createMobileConversations(),
    answers: sharedConversationAnswerStream(),
    attachments: async () => {
      const services = await getApplicationServices();

      return {
        authService: services.authService,
        conversationAttachments: services.conversationAttachments,
      };
    },
    speech: new PagesPicaMobileSpeech(async () => {
      const services = await getApplicationServices();

      return {
        authService: services.authService,
        speechRecognitionService: services.speechRecognitionService,
      };
    }),
    calendar: createMobileCalendar(),
    usage: createMobileUsage(),
    tickets: createMobileTickets(),
    picaSettings: createMobilePicaSettings(),
    serverVersion: PAGES_VERSION,
    listenAddress: runtime.getConfig().listenAddress,
    relay: createRelay(runtime.getConfig()),
    reservedPort: webPort,
  });
}

/**
 * Returns the Pica Mobile endpoint of the process, creating it on first use.
 * @param runtime - Runtime of the process.
 * @param webPort - Port of the Pages web server, when it is known; the
 * endpoint refuses to take it.
 * @returns The one gateway of the process; it listens nowhere until it is told to.
 */
export function obtainPicaMobileGateway(
  runtime: PagesRuntime,
  webPort?: number,
): PicaMobileGateway {
  if (globalThis.pagesPicaMobileGateway === undefined) {
    const runs = new PicaMobilePlanRunObserver();
    const gateway = createGateway(runtime, webPort, runs);

    const stopObserving = sharedAgentPlanRunObservers().add(runs);

    globalThis.pagesPicaMobileGateway = gateway;
    registerShutdownTask(
      async () => {
        stopObserving();
        await gateway.close();
      },
      {
        step: "pica_mobile_gateway",
      },
    );
  }

  return globalThis.pagesPicaMobileGateway;
}

/**
 * Starts the Pica Mobile endpoint on the stored port, when there is one.
 * @param runtime - Runtime of the process.
 * @param webPort - Port the Pages web server listens on.
 * @remarks
 * A port that cannot be bound is logged and reported to the operator; the web
 * server keeps running, and an administrator can store another port. While
 * `pages-core` holds the app's port, the endpoint listens on the loopback
 * relay port instead.
 */
export async function startPicaMobile(
  runtime: PagesRuntime,
  webPort: number,
): Promise<void> {
  const gateway = obtainPicaMobileGateway(runtime, webPort);
  const port = gateway.relay?.port ?? runtime.getConfig().picaMobilePort;

  if (port === undefined) {
    return;
  }

  try {
    await gateway.switchTo(port, () => Promise.resolve());
  } catch (error: unknown) {
    logDiagnostic(
      "PicaMobileRuntime",
      "warn",
      `[pages] Pica Mobile cannot listen on port ${port}. Store another port in Settings > Connections.`,
      error,
    );
  }
}
