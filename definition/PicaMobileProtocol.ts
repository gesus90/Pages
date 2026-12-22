import { z } from "zod";

import type { AgentPlanBlockerClass } from "./AgentPlanRetry";
import type { AgentPlanRunReleaseBlock } from "./AgentPlanRunRelease";
import type { AgentPlanRunWait } from "./AgentPlanRunWait";
import type { PicaMobileChatAnswer } from "./PicaMobileChat";
import type { PicaMobileCalendarAnswer } from "./PicaMobileCalendar";
import type { PicaMobileConversationAnswer } from "./PicaMobileConversations";
import type {
  PicaMobileAvatarPayload,
  PicaMobileDashboardPayload,
} from "./PicaMobileDashboard";
import type { PicaMobilePicaSettingsPayload } from "./PicaMobilePicaSettings";
import type { PicaMobileSpeechAnswer } from "./PicaMobileSpeech";
import type { PicaMobileTicketPayload } from "./PicaMobileTickets";
import type { PicaMobileUsagePayload } from "./PicaMobileUsage";
import type {
  PicaMobileNotificationEventPayload,
  PicaMobileNotificationRegisteredPayload,
  PicaMobileNotificationSettingsPayload,
  PicaMobileNotificationUnregisteredPayload,
} from "./PicaMobileNotifications";

export type {
  PicaMobileChatSession,
  PicaMobileChatAttachment,
  PicaMobileChatMessage,
  PicaMobileChatJobState,
  PicaMobileChatSteerStatus,
  PicaMobileChatJobSummary,
  PicaMobileChatViewPayload,
  PicaMobileChatSessionsPayload,
  PicaMobileChatStatePayload,
  PicaMobileChatSentPayload,
  PicaMobileChatJobEvent,
  PicaMobileChatJobPayload,
  PicaMobileChatAnswer,
} from "./PicaMobileChat";
export type { PicaMobileAvatarPayload, PicaMobileDashboardPayload };
export {
  picaMobileUsagePayloadSchema,
  picaMobileUsageRequestSchema,
} from "./PicaMobileUsage";
export type {
  PicaMobileUsageAccount,
  PicaMobileUsagePayload,
  PicaMobileUsageRequest,
  PicaMobileUsageWindow,
} from "./PicaMobileUsage";

/** Version of the JSON message format spoken on the Pica Mobile WebSocket. */
export const PICA_MOBILE_PROTOCOL_VERSION = 1;

/** Versions the server accepts in the `version` field of a message. */
export const PICA_MOBILE_SUPPORTED_VERSIONS: readonly number[] = [
  PICA_MOBILE_PROTOCOL_VERSION,
];

/**
 * Largest text frame the server accepts, in UTF-8 bytes.
 * @remarks
 * Before authentication a larger frame closes the connection with 1009; after
 * it a larger frame is refused with `invalid_message`, except `chat_send`,
 * `conversation_send`, `voice_chunk`, `speech_chunk` and `calendar_event_save`.
 */
export const PICA_MOBILE_MAXIMUM_MESSAGE_BYTES = 16_384;

/**
 * Largest `chat_send`, `conversation_send`, `voice_chunk`, `speech_chunk` or
 * `calendar_event_save` frame the server accepts, in UTF-8 bytes; a larger
 * frame closes the connection.
 */
export const PICA_MOBILE_MAXIMUM_CHAT_SEND_BYTES = 131_072;

/** Longest `chat_*` frame the server sends, in UTF-16 code units. */
export const PICA_MOBILE_MAXIMUM_CHAT_FRAME_LENGTH = 524_288;

/** How often the server probes a connection with a WebSocket ping. */
export const PICA_MOBILE_HEARTBEAT_INTERVAL_MILLISECONDS = 20_000;

/** Silence after which the server drops a connection as orphaned. */
export const PICA_MOBILE_HEARTBEAT_TIMEOUT_MILLISECONDS = 45_000;

/** Time a new connection has to authenticate before the server closes it. */
export const PICA_MOBILE_AUTHENTICATION_TIMEOUT_MILLISECONDS = 10_000;

/** Largest decoded avatar image the server delivers in an `avatar` message. */
export const PICA_MOBILE_MAXIMUM_AVATAR_BYTES = 131_072;

/** Most plan rows one connection holds; `plans` never lists more. */
export const PICA_MOBILE_MAXIMUM_PLAN_ROWS = 200;

/** Longest `plans` or `plan` frame the server sends, in UTF-16 code units. */
export const PICA_MOBILE_MAXIMUM_PLANS_FRAME_LENGTH = 262_144;

/** Longest text of a plan row field such as a name or a step, in UTF-16 code units. */
export const PICA_MOBILE_MAXIMUM_PLAN_TEXT_LENGTH = 200;

/** Most iterations of one loop a `plan` lists in `flow`; older ones are only counted. */
export const PICA_MOBILE_MAXIMUM_FLOW_ITERATIONS = 100;

/** Most reservations `run.flow.release` names; they are the oldest ones, in order. */
export const PICA_MOBILE_MAXIMUM_RELEASE_TARGETS = 10;

/** Longest safe error message of a flow node, in UTF-16 code units. */
export const PICA_MOBILE_MAXIMUM_FLOW_ERROR_LENGTH = 500;

/** Types of the messages a client sends. */
export const PICA_MOBILE_CLIENT_MESSAGE_TYPE = {
  AUTH: "auth",
  PING: "ping",
  DASHBOARD_GET: "dashboard_get",
  AVATAR_GET: "avatar_get",
  NOTIFICATION_REGISTER: "notification_register",
  NOTIFICATION_UNREGISTER: "notification_unregister",
  NOTIFICATION_EVENT_GET: "notification_event_get",
  NOTIFICATION_SETTINGS_GET: "notification_settings_get",
  NOTIFICATION_SETTINGS_SET: "notification_settings_set",
  PLANS_SYNC: "plans_sync",
  PLAN_GET: "plan_get",
  PLAN_RUN_CONTROL: "plan_run_control",
  CHAT_OPEN: "chat_open",
  CHAT_NEW: "chat_new",
  CHAT_SESSIONS: "chat_sessions",
  CHAT_SESSION_GET: "chat_session_get",
  CHAT_STATE: "chat_state",
  CHAT_SEND: "chat_send",
  CHAT_JOB_GET: "chat_job_get",
  CHAT_STOP: "chat_stop",
  CHAT_DELETE: "chat_delete",
  CONVERSATIONS_LIST: "conversations_list",
  CONVERSATION_HISTORY: "conversation_history",
  CONVERSATION_PARTICIPANTS: "conversation_participants",
  CONVERSATION_CREATE: "conversation_create",
  CONVERSATION_SEND: "conversation_send",
  CONVERSATION_READ: "conversation_read",
  CONVERSATION_MUTE: "conversation_mute",
  CONVERSATION_AVATAR_GET: "conversation_avatar_get",
  VOICE_START: "voice_start",
  VOICE_CHUNK: "voice_chunk",
  VOICE_FINISH: "voice_finish",
  VOICE_CANCEL: "voice_cancel",
  SPEECH_CONFIG_GET: "speech_config_get",
  SPEECH_START: "speech_start",
  SPEECH_CHUNK: "speech_chunk",
  SPEECH_FINISH: "speech_finish",
  SPEECH_CANCEL: "speech_cancel",
  CALENDAR_RANGE: "calendar_range",
  CALENDAR_EVENT_SAVE: "calendar_event_save",
  CALENDAR_EVENT_DELETE: "calendar_event_delete",
  CALENDAR_EVENT_RESPOND: "calendar_event_respond",
  CALENDAR_INVITEES: "calendar_invitees",
  CALENDAR_TARGETS: "calendar_targets",
  USAGE_GET: "usage_get",
  USAGE_REFRESH: "usage_refresh",
  PICA_SETTINGS_GET: "pica_settings_get",
  PICA_SETTINGS_SAVE: "pica_settings_save",
} as const;

/** Types of the messages the server sends. */
export const PICA_MOBILE_SERVER_MESSAGE_TYPE = {
  CONNECTED: "connected",
  PONG: "pong",
  ERROR: "error",
  DASHBOARD: "dashboard",
  AVATAR: "avatar",
  NOTIFICATION_REGISTERED: "notification_registered",
  NOTIFICATION_UNREGISTERED: "notification_unregistered",
  NOTIFICATION_EVENT: "notification_event",
  NOTIFICATION_SETTINGS: "notification_settings",
  PLANS: "plans",
  PLAN: "plan",
  PLAN_RUN_CONTROLLED: "plan_run_controlled",
  CHAT_VIEW: "chat_view",
  CHAT_SESSIONS: "chat_sessions",
  CHAT_STATE: "chat_state",
  CHAT_SENT: "chat_sent",
  CHAT_JOB: "chat_job",
  CHAT_STOPPED: "chat_stopped",
  CHAT_DELETED: "chat_deleted",
  CHAT_FAILED: "chat_failed",
  CONVERSATIONS: "conversations",
  CONVERSATION_MESSAGES: "conversation_messages",
  CONVERSATION_PARTICIPANT_LIST: "conversation_participant_list",
  CONVERSATION_EVENT: "conversation_event",
  CONVERSATION_ERROR: "conversation_error",
  CONVERSATION_AVATAR: "conversation_avatar",
  SPEECH_CONFIG: "speech_config",
  SPEECH_RESULT: "speech_result",
  SPEECH_ERROR: "speech_error",
  CALENDAR: "calendar",
  CALENDAR_EVENT: "calendar_event",
  CALENDAR_EVENT_DELETED: "calendar_event_deleted",
  CALENDAR_INVITEE_OPTIONS: "calendar_invitee_options",
  CALENDAR_TARGET_OPTIONS: "calendar_target_options",
  CALENDAR_CHANGED: "calendar_changed",
  USAGE: "usage",
  PICA_SETTINGS: "pica_settings",
} as const;

/**
 * Extensions of version 1 that a server announces in `connected`.
 * @remarks
 * `dashboard.v1` stands for the whole dashboard contract: `dashboard_get`,
 * `dashboard`, `avatar_get` and `avatar`. A server names it only for a
 * connection that answers all of them. `notifications.v1` stands for
 * `notification_register`, `notification_unregister` and
 * `notification_event_get` with their answers. `notifications.push.fcm` is
 * named only while the server has a usable FCM sender; without it a
 * registration is refused. There is no `notifications.push.apns`.
 * `notifications.team.v1` stands for `notification_settings_get` and
 * `notification_settings_set` with their answer `notification_settings`,
 * the account's notification choices and pushes about team runs; a server names it only
 * together with `notifications.v1`.
 * `plans.v1` stands for `plans_sync` and `plan_get` with their answers and
 * for the `plans` messages the server sends on its own; the row of a run
 * carries `startedAt`, the ISO-8601 start of the run in UTC next to `at`, and
 * an `idle` row has none. `chat.v1` stands for
 * the eight `chat_*` requests with their answers and for the attachment
 * endpoints on the same port; the server sends nothing of the chat on its own.
 * `chat.delete` stands for the one request `chat_delete` with its answer
 * `chat_deleted`; a server names it only together with `chat.v1`.
 * `conversations.v1` stands for the stored conversations with people, agents
 * and groups: the requests `conversations_list`,
 * `conversation_history`, `conversation_participants`, `conversation_create`,
 * `conversation_send`, `conversation_read`, `conversation_mute`,
 * `conversation_avatar_get` and the
 * chunked voice upload `voice_start`, `voice_chunk`, `voice_finish`,
 * `voice_cancel`, with their answers, the `conversation_event` messages the
 * server sends on its own, and the voice endpoint on the same port.
 * `conversations.stream.v1` adds the `answer_*` events of
 * `conversation_event` to `conversations.v1`: the text, thoughts, tool calls,
 * steered messages and end of the answer an agent is writing, and a snapshot
 * of every such answer after the authentication. Only the connection of the
 * signed-in browser on the Pages port names it; the endpoint of Pica Mobile
 * never does and never sends these events.
 * `conversations.mentions.v1` adds `conversation_mentions` with its answer
 * `conversation_mention_directory` to `conversations.v1`: the mention
 * directory of the web chat page for one conversation. Independently of it,
 * members and senders carry the optional `username` and, for agents with a
 * job title, `role`.
 * `plans.flow.v1` stands for the opt-in `flow` of `plans_sync` and
 * `plan_get`: the frozen structure of a run with every node, its
 * states, loop iterations, progress and revision in `plan`, and the `state`
 * key in the plan rows; a server names it only together with `plans.v1`.
 * `plans.flow.details.v1` adds per-attempt details and tracks their changes
 * when the client requests both `flow: true` and `details: true`. The same
 * request adds `startedAt` and `endedAt` to every `loop` and to each of its
 * `iterations`, the stored times as ISO-8601 instants in UTC. A time that is
 * unknown or invalid is absent, never estimated, and `endedAt` is absent while
 * the loop or iteration has not ended. A resumed run lists the iterations it
 * took over from its predecessor with their old times, and `flow.state` also
 * changes when only such a time is stored.
 * `plans.team.v1` stands for the `runId` of `plan_get`: reading a run of a
 * plan the account may read whoever started it, read-only. A server names it
 * only together with `plans.v1`; a client sends `runId` only then.
 * `plans.control.v1` stands for `plan_run_control` with its answer
 * `plan_run_controlled`: pausing, resuming and stopping an own run through
 * the same service as the plan page; starting a plan is no part of it. A
 * refused request is answered with `error` and `forbidden`, `not_found`,
 * `conflict` or `invalid_request`. A server names it only together with
 * `plans.v1` and only while the run control is available.
 * `plans.control.release.v1` adds the action `release` to `plan_run_control`
 * and `release` to the `run.flow` of `plan_get` with `details`: the
 * reservations of ended runs that block a workspace and that the account may
 * release with the regular release of the plan page, never the forced
 * release of an administrator. A server names it only together with
 * `plans.control.v1` and `plans.flow.details.v1`.
 * `plans.edit.v1` stands for `plan_edit_get`, `plan_ticket_search`,
 * `plan_stack_save` and `plan_start` with their answers `plan_edit`,
 * `plan_tickets`, `plan_stack_saved` and `plan_started`: reading a plan
 * without an own run, choosing, ordering and saving the tickets of its
 * stacks and starting it through the same services as the plan page.
 * Changing the structure of a plan and controlling runs are no part of it.
 * A refused request is answered with `error` and `forbidden`, `not_found`,
 * `conflict`, `invalid_request` or `plan_locked`. A server names it only
 * together with `plans.v1` and only while the plan editing is available.
 * `plans.edit.models.v1` adds `plan_models_get` and `plan_node_save` to
 * `plans.edit.v1`. Its clients request agent fields with `models: true`.
 * `speech.v1` stands for the speech recognition of the instance:
 * `speech_config_get` with its answer `speech_config`, and the chunked
 * recording `speech_start`, `speech_chunk`, `speech_finish`, `speech_cancel`
 * with the answers `speech_result` and `speech_error`. A server names it only
 * while a speech model is set up and the account may use Pica.
 * `calendar.v1` stands for the calendar of Pages: `calendar_range`
 * with its answer `calendar`, `calendar_event_save` and
 * `calendar_event_respond` with the answer `calendar_event`,
 * `calendar_event_delete` with `calendar_event_deleted`, `calendar_invitees`
 * with `calendar_invitee_options` and `calendar_targets` with
 * `calendar_target_options`, and the `calendar_changed` messages the server
 * sends on its own whenever an entry the account sees is created, changed,
 * answered or deleted. Times carry the offset of the account's Pages time
 * zone; all-day entries carry dates only. A refused request is answered with
 * `error` and `forbidden`, `not_found` or `invalid_request`. With
 * `notifications.push.fcm` new invitations also arrive as push on the
 * channel `pica-calendar-invitations`.
 * `usage.v1` offers `usage_get` and `usage_refresh` with the reply
 * `usage` while the quota service is available.
 * `tickets.v1` offers `ticket_get` with the reply `ticket`: one ticket the
 * account may read, named by its key, with its visible children, read-only.
 * A missing, deleted and hidden ticket are all answered with the same
 * `access: "gone"`.
 * `pica.settings.v1` offers `pica_settings_get` and `pica_settings_save`
 * with the reply `pica_settings`: the system-wide Pica switch, model and
 * reasoning through the same service as the web settings. A server names it
 * only while that service is available and the account is an agent
 * administrator; every request checks the right again and is refused with
 * `forbidden`, `conflict` or `invalid_request`.
 */
export const PICA_MOBILE_CAPABILITY = {
  DASHBOARD_V1: "dashboard.v1",
  PLANS_V1: "plans.v1",
  PLANS_FLOW_V1: "plans.flow.v1",
  PLANS_FLOW_DETAILS_V1: "plans.flow.details.v1",
  PLANS_TEAM_V1: "plans.team.v1",
  PLANS_CONTROL_V1: "plans.control.v1",
  PLANS_CONTROL_RELEASE_V1: "plans.control.release.v1",
  PLANS_EDIT_V1: "plans.edit.v1",
  PLANS_EDIT_MODELS_V1: "plans.edit.models.v1",
  CHAT_V1: "chat.v1",
  CHAT_DELETE: "chat.delete",
  CONVERSATIONS_V1: "conversations.v1",
  CONVERSATIONS_STREAM_V1: "conversations.stream.v1",
  CONVERSATIONS_MENTIONS_V1: "conversations.mentions.v1",
  NOTIFICATIONS_V1: "notifications.v1",
  NOTIFICATIONS_PUSH_FCM: "notifications.push.fcm",
  NOTIFICATIONS_TEAM_V1: "notifications.team.v1",
  SPEECH_V1: "speech.v1",
  CALENDAR_V1: "calendar.v1",
  USAGE_V1: "usage.v1",
  TICKETS_V1: "tickets.v1",
  PICA_SETTINGS_V1: "pica.settings.v1",
} as const;

/** One extension of {@link PICA_MOBILE_CAPABILITY}. */
export type PicaMobileCapability =
  (typeof PICA_MOBILE_CAPABILITY)[keyof typeof PICA_MOBILE_CAPABILITY];

/** Machine-readable reasons the server rejects a message or a connection. */
export const PICA_MOBILE_ERROR_CODE = {
  INVALID_MESSAGE: "invalid_message",
  UNSUPPORTED_VERSION: "unsupported_version",
  UNKNOWN_TYPE: "unknown_type",
  AUTHENTICATION_REQUIRED: "authentication_required",
  AUTHENTICATION_FAILED: "authentication_failed",
  PASSWORD_CHANGE_REQUIRED: "password_change_required",
  TOO_MANY_ATTEMPTS: "too_many_attempts",
  ALREADY_AUTHENTICATED: "already_authenticated",
  RATE_LIMITED: "rate_limited",
  /**
   * Too many earlier messages of the connection are still unanswered: the
   * message was not handled and may be sent again unchanged with the same
   * `requestId` once an answer arrived. The connection stays open.
   */
  BUSY: "busy",
  SERVER_UNAVAILABLE: "server_unavailable",
  /**
   * `calendar.v1`, `plans.control.v1` and `plans.edit.v1`: the account may
   * not do this with the entry, run or plan; `pica.settings.v1`: the account
   * is no agent administrator.
   */
  FORBIDDEN: "forbidden",
  /**
   * `calendar.v1`, `plans.control.v1` and `plans.edit.v1`: the entry, run or
   * plan is missing or not visible to the account.
   */
  NOT_FOUND: "not_found",
  /**
   * `calendar.v1`: the request breaks a rule, such as an end before its start;
   * `plans.control.v1`: the action does not fit the state of the run;
   * `plans.edit.v1`: the stack or start breaks a rule of the plan page, with
   * its Pages code in `reason`; `pica.settings.v1`: the selection is not
   * offered or Pica cannot run it, with the reason in `reason`.
   */
  INVALID_REQUEST: "invalid_request",
  /**
   * `plans.control.v1`: the run changed since the revision the client named;
   * `plans.edit.v1`: the plan did, and `plan` carries it as it is now;
   * `pica.settings.v1`: the Pica settings did.
   */
  CONFLICT: "conflict",
  /**
   * `plans.edit.v1`: a run of the plan is running, pausing, paused or
   * stopping, so its stack cannot be saved; `plan` carries the plan.
   */
  PLAN_LOCKED: "plan_locked",
} as const;

/** One reason of {@link PICA_MOBILE_ERROR_CODE}. */
export type PicaMobileErrorCode =
  (typeof PICA_MOBILE_ERROR_CODE)[keyof typeof PICA_MOBILE_ERROR_CODE];

/** Request identifiers are short, printable and safe to echo and to log. */
export const picaMobileRequestIdSchema = z.string().regex(/^[\w.:-]{1,64}$/u);

/**
 * The credentials of an `auth` message.
 * @remarks
 * `session` resumes with a session token the server issued before; `password`
 * signs in with the Pages account and receives such a token in the answer.
 */
export const picaMobileAuthPayloadSchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("session"), token: z.string().min(1).max(256) }),
  z.object({
    method: z.literal("password"),
    username: z.string().min(1).max(200),
    password: z.string().min(1).max(1000),
  }),
]);

/** Credentials a client presents to authenticate. */
export type PicaMobileAuthPayload = z.infer<typeof picaMobileAuthPayloadSchema>;

/** A `ping` message carries nothing. */
export const picaMobilePingPayloadSchema = z.object({});

/** A `dashboard_get` message carries nothing; the answer belongs to the signed-in account. */
export const picaMobileDashboardGetPayloadSchema = z.object({});

/** Avatar versions are short, printable and safe to echo; the server chooses them. */
export const picaMobileAvatarVersionSchema = z
  .string()
  .regex(/^[\w.:-]{1,64}$/u);

/** An `avatar_get` message names the avatar version the dashboard announced. */
export const picaMobileAvatarGetPayloadSchema = z.object({
  version: picaMobileAvatarVersionSchema,
});

/**
 * A `plans_sync` message names the `seq` of the last `plans` message the
 * client applied; `null` asks for the full list.
 * @remarks
 * `flow: true` (`plans.flow.v1`) asks for the `state` key in every row from
 * this answer on; a client without it gets the rows of `plans.v1` unchanged.
 * With `details: true` the key also follows changes of the step details.
 */
export const picaMobilePlansSyncPayloadSchema = z.object({
  since: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).nullable(),
  flow: z.boolean().optional(),
  details: z.boolean().optional(),
});

/**
 * A `plan_get` message names the plan whose latest own run the client wants.
 * @remarks
 * `flow: true` (`plans.flow.v1`) asks for the whole structure of the run in
 * `run.flow`; without it the run has the form of `plans.v1`. `runId`
 * (`plans.team.v1`) names one run of the plan instead of the latest own one,
 * whoever started it. With `flow: true`, `details: true` requests the
 * attempt of each agent and script, including inside loop iterations.
 */
export const picaMobilePlanGetPayloadSchema = z.object({
  planId: z.string().min(1).max(PICA_MOBILE_MAXIMUM_PLAN_TEXT_LENGTH),
  flow: z.boolean().optional(),
  details: z.boolean().optional(),
  runId: z.string().min(1).max(PICA_MOBILE_MAXIMUM_PLAN_TEXT_LENGTH).optional(),
});

/** Chat session IDs are five lowercase words joined by hyphens. */
const picaMobileChatSessionIdSchema = z
  .string()
  .regex(/^[a-z]{2,12}(?:-[a-z]{2,12}){4}$/u);

/** Message and attachment IDs are short, printable and never a path. */
const picaMobileChatItemIdSchema = z.string().regex(/^[a-zA-Z0-9-]{1,100}$/u);

/**
 * The eight requests of `chat.v1` and `chat_delete` of `chat.delete`, each
 * with its payload.
 * @remarks
 * `text` is bounded here by UTF-16 code units only; the chat counts its
 * characters and answers a longer message with `chat_failed`
 * `messageTooLong`, as it does in the web.
 */
export const picaMobileChatRequestSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("chat_open"), payload: z.object({}) }),
  z.object({ type: z.literal("chat_new"), payload: z.object({}) }),
  z.object({ type: z.literal("chat_sessions"), payload: z.object({}) }),
  z.object({
    type: z.literal("chat_session_get"),
    payload: z.object({
      sessionId: picaMobileChatSessionIdSchema,
      before: picaMobileChatItemIdSchema.optional(),
    }),
  }),
  z.object({
    type: z.literal("chat_state"),
    payload: z.object({ sessionId: picaMobileChatSessionIdSchema }),
  }),
  z.object({
    type: z.literal("chat_send"),
    payload: z.object({
      sessionId: picaMobileChatSessionIdSchema,
      clientMessageId: z.uuid(),
      resumeJobId: z.uuid().optional(),
      text: z.string().max(40_000),
      attachmentIds: z.array(picaMobileChatItemIdSchema).max(10),
    }),
  }),
  z.object({
    type: z.literal("chat_job_get"),
    payload: z.object({
      sessionId: picaMobileChatSessionIdSchema,
      jobId: z.string().regex(/^[a-f0-9-]{36}$/u),
      after: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    }),
  }),
  z.object({
    type: z.literal("chat_stop"),
    payload: z.object({ sessionId: picaMobileChatSessionIdSchema }),
  }),
  z.object({
    type: z.literal("chat_delete"),
    payload: z.strictObject({ sessionId: picaMobileChatSessionIdSchema }),
  }),
]);

/** A chat request with its checked payload, without the envelope. */
export type PicaMobileChatRequest = z.infer<typeof picaMobileChatRequestSchema>;

/** The type of a chat request. */
export type PicaMobileChatRequestType = PicaMobileChatRequest["type"];

/** A message of the Pica Mobile protocol, sent in either direction as JSON text. */
export interface PicaMobileEnvelope<Type extends string, Payload> {
  readonly version: typeof PICA_MOBILE_PROTOCOL_VERSION;
  readonly type: Type;
  /** Identifier a client chose; the answer repeats it, `null` when none is known. */
  readonly requestId: string | null;
  readonly payload: Payload;
}

/** The account a connection belongs to. */
export interface PicaMobileUserPayload {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
}

/** The answer to a successful `auth` message. */
export interface PicaMobileConnectedPayload {
  readonly connectionId: string;
  readonly user: PicaMobileUserPayload;
  /** The session token issued for a `password` sign-in; `null` for `session`. */
  readonly sessionToken: string | null;
  readonly heartbeat: {
    readonly intervalMilliseconds: number;
    readonly timeoutMilliseconds: number;
  };
  readonly server: {
    readonly version: string;
    readonly protocolVersions: readonly number[];
    /** Extensions this connection answers; empty for a server without any. */
    readonly capabilities: readonly PicaMobileCapability[];
  };
}

/** The answer to a `ping` message. */
export interface PicaMobilePongPayload {
  readonly serverTime: string;
}

/** The structured answer to a message or connection the server rejects. */
export interface PicaMobileErrorPayload {
  readonly code: PicaMobileErrorCode;
  /** English diagnostic text for developers; apps show their own wording. */
  readonly message: string;
  /** Set for `unsupported_version`. */
  readonly supportedVersions?: readonly number[];
  /** Set for `too_many_attempts`. */
  readonly retryAfterSeconds?: number;
  /**
   * Set for `conflict`: the revision the run or the Pica settings have now;
   * absent when Pages cannot name it.
   */
  readonly currentRevision?: number;
  /**
   * Set for `invalid_request` and `conflict` of `plan_run_control` with `release`:
   * the Pages code of the refusal, such as `plan_recovery_cleanup_unconfirmed`;
   * for `invalid_request` of `pica_settings_save`: `model_not_offered`,
   * `reasoning_not_offered` or a safe Pica code such as `roleMissing`.
   */
  readonly reason?: string;
}

/** State of a plan run; `dashboard` delivers only the active ones, `plan` every one. */
export type PicaMobileRunStatus =
  | "running"
  | "pausing"
  | "paused"
  | "stopping"
  | "blocked"
  | "completed"
  | "cancelled"
  | "failed";

/** State of one step of a run. */
export type PicaMobileStepStatus =
  | "waiting"
  | "running"
  | "paused"
  | "blocked"
  | "completed"
  | "cancelled"
  | "failed";

/** One step of a run, numbered the way the server numbers the flow. */
export interface PicaMobileDashboardStep {
  readonly id: string;
  readonly number: number;
  readonly name: string;
  readonly status: PicaMobileStepStatus;
}

/** Steps that belong together: one step, steps side by side, or a loop. */
export interface PicaMobileDashboardStage {
  readonly id: string;
  readonly kind: "step" | "parallel" | "loop";
  readonly steps: readonly PicaMobileDashboardStep[];
}

/** A plan run the signed-in account started; active in `dashboard`, any in `plan`. */
export interface PicaMobileDashboardRun {
  /** Identifier of the run. */
  readonly id: string;
  readonly planId: string;
  readonly name: string;
  /** Key of the one ticket the run works on; absent when it has none or several. */
  readonly ticket?: string;
  readonly startedByAccountId: string;
  readonly status: PicaMobileRunStatus;
  readonly canResume: boolean;
  readonly stages: readonly PicaMobileDashboardStage[];
}

/** Kind of a node of a run's flow in `plans.flow.v1`; a client shows an unknown kind as a plain node. */
export type PicaMobileFlowNodeKind =
  | "start"
  | "end"
  | "agent"
  | "script"
  | "closeout"
  | "decision"
  | "stack"
  | "loop"
  | "swarm"
  | "jump"
  | "signal";

/** State of a node in `plans.flow.v1`; `skipped` lies on a branch a decision did not take. */
export type PicaMobileFlowStatus = PicaMobileStepStatus | "skipped";

/** The recorded attempt of an agent or script in `plans.flow.details.v1`. */
export interface PicaMobileFlowDetail {
  /** Zero attempts for a skipped node. */
  readonly attempt: { readonly number: number; readonly max: number };
  readonly model: {
    readonly connectionName: string;
    readonly provider: string;
    readonly model: string;
    readonly reasoningEffort: string | null;
  } | null;
  readonly startedAt?: string;
  readonly endedAt?: string;
  /** Only while Pages has scheduled another attempt. */
  readonly nextAttemptAt?: string;
  /** Only the class is sent when no safe message is available. */
  readonly error: {
    readonly class: AgentPlanBlockerClass;
    readonly message?: string;
    readonly truncated?: boolean;
  } | null;
}

/** A node of a loop iteration with the state it has in that iteration. */
export interface PicaMobileFlowIterationNode {
  readonly id: string;
  readonly status: PicaMobileFlowStatus;
  readonly detail?: PicaMobileFlowDetail;
}

/** One iteration a loop actually started, with its own identity `loopId#number`. */
export interface PicaMobileFlowIteration {
  readonly id: string;
  /** Counts from 1. */
  readonly number: number;
  readonly status: PicaMobileFlowStatus;
  /** ISO time in UTC; only with `details`, absent when Pages stored no valid time. */
  readonly startedAt?: string;
  /** ISO time in UTC; only with `details`, absent while the iteration has not ended. */
  readonly endedAt?: string;
  /** The nodes the iteration recorded, in the order of the loop's stages. */
  readonly nodes: readonly PicaMobileFlowIterationNode[];
}

/** What a loop resolved and ran; never an iteration that did not start. */
export interface PicaMobileFlowLoop {
  /** The number of iterations resolved once at the loop's start; absent before. */
  readonly count?: {
    readonly limit: number;
    readonly mode: "max" | "expected" | "while";
  };
  /** Why the loop ended regularly; absent while it runs or when it failed. */
  readonly completion?: "count_reached" | "condition_met" | "while_false";
  /** ISO time in UTC; only with `details`, absent before the loop started. */
  readonly startedAt?: string;
  /** ISO time in UTC; only with `details`, absent while the loop has not ended. */
  readonly endedAt?: string;
  /** The nodes of one iteration grouped by their step; they carry no state of their own. */
  readonly stages: readonly PicaMobileFlowStage[];
  /** Every iteration the loop started so far. */
  readonly iterationCount: number;
  /** The newest of them, oldest first, at most {@link PICA_MOBILE_MAXIMUM_FLOW_ITERATIONS}. */
  readonly iterations: readonly PicaMobileFlowIteration[];
}

/** A node of the frozen plan revision a run executes. */
export interface PicaMobileFlowNode {
  readonly id: string;
  readonly kind: PicaMobileFlowNodeKind;
  /** Number in the flow as on the plan page; absent for a node inside a loop. */
  readonly number?: number;
  /** Absent for Start, End and a decision without a name. */
  readonly name?: string;
  /** Absent inside the stages of a loop and when the run recorded nothing for the node. */
  readonly status?: PicaMobileFlowStatus;
  /** Only when requested, for an agent or script past the waiting state. */
  readonly detail?: PicaMobileFlowDetail;
  /** Whether `progress` counts the node. */
  readonly counted: boolean;
  /** Which start of the node `status` belongs to; present only once it started again. */
  readonly pass?: number;
  /** The output a decision took in its current start. */
  readonly branch?: "true" | "false";
  readonly loop?: PicaMobileFlowLoop;
}

/** Nodes on the same step of the flow; several run side by side. */
export interface PicaMobileFlowStage {
  /** `stage-` and the identifier of the first node. */
  readonly id: string;
  readonly nodes: readonly PicaMobileFlowNode[];
}

/**
 * What a waiting run waits for, in `plans.flow.details.v1`.
 * @remarks
 * `workspace` is the wait for the workspace write resource, `admission` the
 * wait for the scheduler to start the next step. `reason` is one of
 * `reserved_for_resume`, `writer_reserved`, `release_pending`, `capacity` and
 * `memory`; every other recorded reason is left out. `since` is the ISO time
 * the wait for the workspace began.
 */
export type PicaMobileRunWait = AgentPlanRunWait;

/**
 * Why a run offers no reservation to release, in `plans.control.release.v1`.
 * @remarks
 * `own_run_active` is the run itself executing or paused on its workspace,
 * `holder_active` another run that still holds the workspace, `no_right` an
 * ended holder the account may not release and `none` that no reservation
 * concerns the plan.
 */
export type PicaMobileRunReleaseBlock = AgentPlanRunReleaseBlock;

/**
 * One reservation of an ended run that the account may release.
 * @remarks
 * `planId` and `runId` name the holding run and are the `target` of the
 * action; `planName` and `since` let the person recognize it.
 */
export interface PicaMobileReleaseTarget {
  readonly planId: string;
  readonly planName: string;
  readonly runId: string;
  readonly status: PicaMobileRunStatus;
  /** ISO time in UTC since which the run holds the reservation. */
  readonly since: string;
}

/**
 * The reservations the account may release for a run, in `plans.control.release.v1`.
 * @remarks
 * Without `targets` the release is off and `block` names why. A holder the
 * account may not read never appears, and no forced release is offered.
 */
export interface PicaMobileRunRelease {
  readonly targets: readonly PicaMobileReleaseTarget[];
  readonly block?: PicaMobileRunReleaseBlock;
}

/** The complete structure and state of a run in `plans.flow.v1`. */
export interface PicaMobileRunFlow {
  /** Rises with every committed write of the run; a client never replaces a newer one. */
  readonly revision?: number;
  /** Changes exactly when something of the flow changes; the same key as the plan row's `state`. */
  readonly state: string;
  readonly startedAt: string;
  readonly endedAt?: string;
  /** Succeeded and all counted nodes, the same numbers as `done` and `total` of the plan row. */
  readonly progress: { readonly done: number; readonly total: number };
  readonly error?: PicaMobilePlanError;
  /**
   * What the run waits for before its next step; only with `details` and
   * only as far as the reader's rights allow, absent once the run no longer waits.
   */
  readonly wait?: PicaMobileRunWait;
  /**
   * The reservations the account may release; only with `details` and
   * `plans.control.release.v1`, and only for the latest own run.
   */
  readonly release?: PicaMobileRunRelease;
  readonly stages: readonly PicaMobileFlowStage[];
}

/** A run in `plan`: a run of `plans.v1` and, when asked for, its `flow`. */
export interface PicaMobilePlanRun extends PicaMobileDashboardRun {
  readonly flow?: PicaMobileRunFlow;
}

/**
 * State of a plan in `plans`.
 * @remarks
 * `idle` means the account has no own run of the plan it may read; Pages has
 * no run state `blocked`, so a plan never has it.
 */
export type PicaMobilePlanStatus =
  "idle" | Exclude<PicaMobileRunStatus, "blocked">;

/** The failure of a run as `plans` reports it; neither field ever carries free text. */
export interface PicaMobilePlanError {
  /** A machine code such as `plan_step_failed`; `null` for any other failure content. */
  readonly code: string | null;
  /** Name of the first failed step; `null` when only the run failed. */
  readonly step: string | null;
}

/**
 * Why an ended own run waits for the person who started it.
 * @remarks
 * The reasons the plan page continues with "Fortsetzen" for: a failed step, a
 * lost process, a step that reported a block and an open closeout. A run the
 * person stopped waits for nobody.
 */
export type PicaMobilePlanAttention =
  "failed" | "interrupted" | "blocked" | "closeout_open";

/**
 * A plan with its latest own run, complete.
 * @remarks
 * Every field without a value is absent. Texts are at most
 * {@link PICA_MOBILE_MAXIMUM_PLAN_TEXT_LENGTH} code units long.
 */
export interface PicaMobilePlanRow {
  readonly id: string;
  readonly name: string;
  /** The project of the plan. */
  readonly projectId?: string;
  readonly projectName?: string;
  readonly status: PicaMobilePlanStatus;
  /** The own run; absent for `idle`. */
  readonly runId?: string;
  /** Names of the steps running now, joined with `, `; absent when none runs. */
  readonly step?: string;
  /** Completed steps of the run, without Start, End, decisions and skipped steps. */
  readonly done?: number;
  /** Every step of the run, counted like `done`. */
  readonly total?: number;
  /** Present only when a step or the run failed. */
  readonly error?: PicaMobilePlanError;
  /** ISO-8601 time: end of the run, otherwise its start; absent for `idle`. */
  readonly at?: string;
  /** ISO-8601 time in UTC when the own run started; absent for `idle`. */
  readonly startedAt?: string;
  /** Key of the visible state of the run (`plans.flow.v1`); absent for `idle` and without `flow`. */
  readonly state?: string;
  /** Display name of the agent of the step that runs now; absent when no agent step runs. */
  readonly agent?: string;
  /**
   * Present while the own run ended, waits for the person and started at most
   * 14 days ago, as on the web dashboard; `status` stays as it is.
   */
  readonly attention?: PicaMobilePlanAttention;
}

/** A field of a plan row besides its identifier. */
export type PicaMobilePlanRowField = Exclude<keyof PicaMobilePlanRow, "id">;

/**
 * A plan row as a change: the identifier and the fields that changed.
 * @remarks
 * `null` means the field no longer has a value.
 */
export type PicaMobilePlanRowChange = { readonly id: string } & {
  readonly [Field in PicaMobilePlanRowField]?: NonNullable<
    PicaMobilePlanRow[Field]
  > | null;
};

/**
 * The payload of `plans`: the answer to `plans_sync` or a change Pages sends on its own.
 * @remarks
 * With `full` the rows replace the list of the client. Without it `plans`
 * holds new rows in full and changed rows as {@link PicaMobilePlanRowChange},
 * and `removed` names the plans that left the list. Only `seq` means nothing
 * changed.
 */
export interface PicaMobilePlansPayload {
  readonly seq: number;
  readonly full?: true;
  readonly plans?: readonly PicaMobilePlanRowChange[];
  readonly removed?: readonly string[];
}

/**
 * The answer to `plan_get`.
 * @remarks
 * `ok` with `run: null` means the plan belongs to the list but has no own run
 * the account may read; `gone` that the plan does not or no longer belong to it.
 */
export type PicaMobilePlanPayload =
  | {
      readonly planId: string;
      readonly access: "ok";
      readonly run: PicaMobilePlanRun | null;
    }
  | { readonly planId: string; readonly access: "gone" };

/** What `plan_run_control` (`plans.control.v1`) does with a run; there is no start. */
export type PicaMobilePlanRunAction = "pause" | "resume" | "stop";

/**
 * The answer to `plan_run_control`: the run as it is after the action.
 * @remarks
 * After `release` it names the run that was looked at, and `released` the
 * reservation Pages freed; the run itself is neither started nor stopped.
 */
export interface PicaMobilePlanRunControlledPayload {
  readonly planId: string;
  readonly runId: string;
  readonly action: PicaMobilePlanRunAction | "release";
  /** Only after `release`: the holding run whose reservation was freed. */
  readonly released?: {
    readonly planId: string;
    readonly runId: string;
  };
  readonly status: PicaMobileRunStatus;
  readonly canResume: boolean;
  /** Write counter of the run after the action; the `expectedRevision` of the next request. */
  readonly revision: number;
}

/** Every message the server sends. */
export type PicaMobileServerMessage =
  | PicaMobileEnvelope<"connected", PicaMobileConnectedPayload>
  | PicaMobileEnvelope<"pong", PicaMobilePongPayload>
  | PicaMobileEnvelope<"error", PicaMobileErrorPayload>
  | PicaMobileEnvelope<"dashboard", PicaMobileDashboardPayload>
  | PicaMobileEnvelope<"avatar", PicaMobileAvatarPayload>
  | PicaMobileEnvelope<"usage", PicaMobileUsagePayload>
  | PicaMobileEnvelope<"ticket", PicaMobileTicketPayload>
  | PicaMobileEnvelope<"pica_settings", PicaMobilePicaSettingsPayload>
  | PicaMobileEnvelope<
      "notification_registered",
      PicaMobileNotificationRegisteredPayload
    >
  | PicaMobileEnvelope<
      "notification_unregistered",
      PicaMobileNotificationUnregisteredPayload
    >
  | PicaMobileEnvelope<"notification_event", PicaMobileNotificationEventPayload>
  | PicaMobileEnvelope<
      "notification_settings",
      PicaMobileNotificationSettingsPayload
    >
  | PicaMobileEnvelope<"plans", PicaMobilePlansPayload>
  | PicaMobileEnvelope<"plan", PicaMobilePlanPayload>
  | PicaMobileEnvelope<
      "plan_run_controlled",
      PicaMobilePlanRunControlledPayload
    >
  | (PicaMobileChatAnswer & {
      readonly version: typeof PICA_MOBILE_PROTOCOL_VERSION;
      readonly requestId: string;
    })
  | (PicaMobileConversationAnswer & {
      readonly version: typeof PICA_MOBILE_PROTOCOL_VERSION;
      /** `null` for an event Pages sends on its own. */
      readonly requestId: string | null;
    })
  | (PicaMobileSpeechAnswer & {
      readonly version: typeof PICA_MOBILE_PROTOCOL_VERSION;
      /** `null` when the server drops a silent recording on its own. */
      readonly requestId: string | null;
    })
  | (PicaMobileCalendarAnswer & {
      readonly version: typeof PICA_MOBILE_PROTOCOL_VERSION;
      /** `null` for `calendar_changed`, which Pages sends on its own. */
      readonly requestId: string | null;
    });
