import type {
  PicaMobileAuthenticator,
  PicaMobileClientOrigin,
} from "./PicaMobileAuthenticator";
import type { PicaMobileDashboardProvider } from "./PicaMobileDashboardProvider";
import type { PicaMobileCalendarProvider } from "./calendar/PicaMobileCalendarProvider";
import type { PicaMobileSpeechProvider } from "./speech/PicaMobileSpeechProvider";
import type { PicaMobileChatProvider } from "./chat/PicaMobileChatProvider";
import type { PicaMobileConversationPresence } from "./conversations/PicaMobileConversationPresence";
import type { PicaMobileConversationsProvider } from "./conversations/PicaMobileConversationsProvider";
import type { ConversationAnswerStream } from "@/backend/service/conversation/ConversationAnswerStream";
import type { PicaMobileNotificationProvider } from "./notifications/PicaMobileNotificationProvider";
import type { PicaMobilePicaSettingsProvider } from "./pica/PicaMobilePicaSettingsProvider";
import type { PicaMobilePlansProvider } from "./plans/PicaMobilePlansProvider";
import type { PicaMobileTicketsProvider } from "./tickets/PicaMobileTicketsProvider";
import type { PicaMobileUsageProvider } from "./usage/PicaMobileUsageProvider";

/** The operations a connection needs on its WebSocket; `ws` provides them. */
export interface PicaMobileChannel {
  send(text: string): void;
  close(code: number, reason: string): void;
  terminate(): void;
  ping(): void;
}

/** What a connection is created with. */
export interface PicaMobileConnectionOptions {
  readonly connectionId: string;
  readonly origin: PicaMobileClientOrigin;
  readonly authenticator: PicaMobileAuthenticator;
  /** Version of this Pages build, reported to a connected client. */
  readonly serverVersion: string;
  /**
   * Answers `dashboard_get` and `avatar_get`; without it the connection does
   * not announce `dashboard.v1` and treats both messages as unknown.
   */
  readonly dashboard?: PicaMobileDashboardProvider;
  /**
   * Answers the notification messages; without it the connection announces
   * neither `notifications.v1`, `notifications.push.fcm` nor `notifications.team.v1` and treats the
   * messages as unknown.
   */
  readonly notifications?: PicaMobileNotificationProvider;
  /**
   * Answers `plans_sync` and `plan_get`, `plan_run_control` when it offers
   * run control and the requests of `plans.edit.v1` when it offers plan
   * editing; without it the connection announces none of `plans.v1`,
   * `plans.control.v1` and `plans.edit.v1` and treats the messages as unknown.
   */
  readonly plans?: PicaMobilePlansProvider;
  /**
   * Answers the `chat_*` requests; without it the connection announces
   * neither `chat.v1` nor `chat.delete` and treats the requests as unknown.
   */
  readonly chat?: PicaMobileChatProvider;
  /**
   * Answers the requests of `conversations.v1` and sends the changes of the
   * account's conversations; without it the connection does not announce
   * `conversations.v1` and treats the requests as unknown.
   */
  readonly conversations?: PicaMobileConversationsProvider;
  /**
   * Answers the requests of `speech.v1`; without it the connection does not
   * announce `speech.v1` and treats the requests as unknown.
   */
  readonly speech?: PicaMobileSpeechProvider;
  /** Answers `calendar.v1` and sends `calendar_changed`; without it `calendar.v1` is unknown. */
  readonly calendar?: PicaMobileCalendarProvider;
  /** Answers `usage.v1` when the shared quota service is available. */
  readonly usage?: PicaMobileUsageProvider;
  /** Answers `ticket_get` of `tickets.v1`; without it `tickets.v1` is unknown. */
  readonly tickets?: PicaMobileTicketsProvider;
  /**
   * Answers the requests of `pica.settings.v1`; without it the connection
   * does not announce `pica.settings.v1` and treats the requests as unknown.
   */
  readonly picaSettings?: PicaMobilePicaSettingsProvider;
  /** Where the connection notes the conversation it shows; the process's own by default. */
  readonly presence?: Pick<PicaMobileConversationPresence, "set">;
  /**
   * The answers agents are writing: a connection that has them announces
   * `conversations.stream.v1` and can receive their parts, as `streamMode`
   * says.
   */
  readonly answers?: Pick<ConversationAnswerStream, "snapshots">;
  /**
   * `automatic`, the default of the signed-in browser, sends the parts of
   * the answers right after the authentication; `on_request`, the endpoint of
   * Pica Mobile, only after `conversation_stream_start`, and without thoughts
   * and the input and result of tool calls.
   */
  readonly streamMode?: "automatic" | "on_request";
  /**
   * `http://<Host>` of the handshake; `chat_send` protects it as the web
   * route protects its origin. Absent for a missing or invalid host.
   */
  readonly handshakeOrigin?: string;
  /** Clock in milliseconds; tests replace it. */
  readonly now?: () => number;
}
