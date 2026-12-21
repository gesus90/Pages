/**
 * Contracts of the stored conversations between people and agents,
 * shared by the web chat page and Pica Mobile.
 * @remarks
 * A direct conversation exists once per pair of participants; a group has a
 * name and members who all see the same history. Muting, the read state and
 * the unread count belong to one member. A voice message is a message with
 * audio in the file store of Pages; its text arrives after the sending.
 */

import type { AgentQuestionView } from "./AgentChatQuestion";
import type { AgentChatSessionState } from "./AgentChatSession";
import type {
  ConversationAttachment,
  ConversationAttachmentReference,
  ConversationLink,
} from "./ConversationContent";
import type { ConversationDecisionView } from "./ConversationDecision";
import type { StoredAgentAnswer } from "./ConversationLiveAnswer";
import type { ConversationRecipientDelivery } from "./ConversationRecipientDelivery";

/** Longest text of a message, in characters. */
export const CONVERSATION_TEXT_MAXIMUM_LENGTH = 16_000;

/** Longest group name, in characters. */
export const CONVERSATION_NAME_MAXIMUM_LENGTH = 80;

/** Most members a group may have, its creator included. */
export const CONVERSATION_GROUP_MAXIMUM_MEMBERS = 50;

/**
 * Most messages an answering agent reads as context: the newest
 * ones of the conversation, the message it answers included.
 */
export const CONVERSATION_AGENT_CONTEXT_MESSAGES = 20;

/**
 * Most characters of message text an answering agent reads as context; older
 * messages drop out first, and the message it answers always stays.
 */
export const CONVERSATION_AGENT_CONTEXT_CHARACTERS = 12_000;

/**
 * Most messages in a row that agents may write in a conversation without a
 * person writing in between; after them the conversation is
 * paused until a person allows it to go on.
 */
export const CONVERSATION_AGENT_CHAIN_MAXIMUM = 10;

/** Prefix of the `clientMessageId` of a message an agent chose to send. */
export const CONVERSATION_AGENT_SEND_PREFIX = "agent-send-";

/**
 * Prefix of the `clientMessageId` of a message a person sent from a preview
 * of the chat with `pages.chat.send`. Such a message is an
 * ordinary message of the person; the chat marks it "aus der Vorschau
 * gesendet", and it never runs as a chat command.
 */
export const CONVERSATION_PREVIEW_SEND_PREFIX = "preview-";

/** Prefix of the `clientMessageId` of the answer to a message. */
export const CONVERSATION_AGENT_REPLY_PREFIX = "reply-";

/** Messages one agent may send per hour while the instance sets no other limit. */
export const AGENT_CHAT_HOURLY_LIMIT_DEFAULT = 30;

/** The range an administrator may set the hourly limit of an agent in. */
export const AGENT_CHAT_HOURLY_LIMIT_RANGE = {
  minimum: 1,
  maximum: 1000,
} as const;

/** The longest wait of a sending agent for the reply, in seconds: ten minutes. */
export const AGENT_CHAT_WAIT_MAXIMUM_SECONDS = 600;

/** Most messages one page of the history holds. */
export const CONVERSATION_HISTORY_PAGE_SIZE = 50;

/** Largest audio file of a voice message, in bytes. */
export const CONVERSATION_VOICE_MAXIMUM_BYTES = 25 * 1024 * 1024;

/**
 * Longest voice message in seconds while `config.toml` sets none;
 * `speechRecognition.maximumRecordingSeconds` sets the longest recording.
 */
export const CONVERSATION_VOICE_DEFAULT_DURATION_SECONDS = 5 * 60;

/** The longest recording an operator may set, in seconds. */
export const CONVERSATION_VOICE_DURATION_RANGE_SECONDS = {
  minimum: 1,
  maximum: 60 * 60,
} as const;

/** The audio formats of a voice message and the types that name them. */
export const CONVERSATION_VOICE_MIME_TYPES = {
  wav: ["audio/wav", "audio/wave", "audio/x-wav", "audio/vnd.wave"],
  mp3: ["audio/mpeg", "audio/mp3"],
} as const;

/** One audio format of a voice message. */
export type ConversationVoiceFormat =
  keyof typeof CONVERSATION_VOICE_MIME_TYPES;

/** Whether a conversation is between two participants or a named group. */
export type ConversationKind = "direct" | "group";

/** Whether a participant is a person or an agent. */
export type ConversationParticipantKind = "human" | "agent";

/**
 * Why an agent did not answer: it was deactivated, its cost limit
 * was reached, no model could run it, its answer failed, or a member stopped
 * it. A message with a notice is a hint from Pages in the agent's
 * name, never an answer.
 */
export type ConversationNotice =
  | "agent_inactive"
  | "agent_cost_limit"
  | "agent_unavailable"
  | "agent_failed"
  | "agent_interrupted"
  | "agent_stopped"
  /** Stored only for round-limit notices; the chat never shows it. */
  | "round_limit"
  /**
   * A system line of the chat: a person changed the model of an
   * agent, restarted or compacted its session, or removed a member. Its text
   * is the line; it never asks an agent for an answer.
   */
  | "session_event";

/** Where the text of a voice message stands. */
export type ConversationTranscriptionState = "pending" | "done" | "failed";

/**
 * Whether an agent is available, answering in the conversation, or switched
 * off, as the chat list shows it.
 */
export type ConversationAgentStatus = "active" | "working" | "off";

/** A person or agent as a conversation shows it. */
export interface ConversationParticipant {
  readonly id: string;
  readonly kind: ConversationParticipantKind;
  readonly name: string;
  /** The person color as `#rrggbb`; `null` without a chosen color. */
  readonly color: string | null;
  /**
   * The version of the account's current profile image, which
   * `conversation_avatar_get` of `conversations.v1` names; missing without a
   * deliverable image and in every answer that does not carry it.
   */
  readonly avatarVersion?: string;
  /**
   * The state of an agent in the conversation the participant is listed in;
   * only Pica Mobile's `conversations.v1` sets it, for agents.
   */
  readonly status?: ConversationAgentStatus;
  /**
   * The chat session of an agent in a group it is a member of, as the web
   * head of the chat shows it; only Pica Mobile's `conversations.v1` sets it,
   * for the agents of a group that have a session in it.
   */
  readonly sessionState?: AgentChatSessionState;
  /**
   * The username `@username` names; missing for an account that no longer
   * exists.
   */
  readonly username?: string;
  /** The job title of an agent; missing for a person and an agent without one. */
  readonly role?: string;
}

/** A person or agent a new conversation can include. */
export interface ConversationContact extends ConversationParticipant {
  readonly username: string;
  /** The job title of an agent; empty for a person. */
  readonly role: string;
}

/** The people and agents a new conversation can include; never the own account. */
export interface ConversationContacts {
  readonly people: readonly ConversationContact[];
  readonly agents: readonly ConversationContact[];
}

/** One page of the conversation list of a member. */
export interface ConversationListPage {
  readonly items: readonly ConversationSummary[];
  /** Continues the list; `null` on its last page. */
  readonly nextCursor: string | null;
  /** Every unread message of the member, muted conversations included. */
  readonly totalUnread: number;
}

/** The read state of a member after a change of it. */
export interface ConversationReadState {
  readonly conversationId: string;
  readonly upToMessageId: string;
  readonly unreadCount: number;
  readonly totalUnread: number;
}

/** The audio part of a voice message. */
export interface ConversationVoice {
  readonly durationMs: number;
  readonly transcriptionState: ConversationTranscriptionState;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

/** A stored message of a conversation. */
export interface ConversationMessage {
  readonly id: string;
  readonly conversationId: string;
  readonly clientMessageId: string;
  readonly sender: ConversationParticipant;
  /** The written text, or the recognized text of a voice message; empty until it is known. */
  readonly text: string;
  /** ISO 8601 moment the message was stored. */
  readonly createdAt: string;
  /** IDs of the members the text mentions with `@username`. */
  readonly mentions: readonly string[];
  /** Present only for a voice message. */
  readonly voice?: ConversationVoice;
  /** Present only for a hint why an agent did not answer; `text` then says it in German. */
  readonly notice?: ConversationNotice;
  /**
   * The measurement and tool details supplied to the web chat history. Pica
   * Mobile receives the duration and, per tool call, its name and status
   * only; the input, result, summary and error of a call never leave Pages.
   */
  readonly agentAnswer?: StoredAgentAnswer;
  /**
   * The card of the question an agent asked with this message; Pica Mobile
   * receives it in the history and with the changes of the message.
   */
  readonly question?: AgentQuestionView;
  /**
   * The decision of the decision model; only the chat page reads it.
   * On the message of a person it is the decision that nobody answers, which
   * the chat shows as a quiet line; on the answer of an agent it is the
   * decision that chose the agent, which the chat shows as "Why?".
   */
  readonly decision?: ConversationDecisionView;
  /**
   * What the server confirmed per agent for the message of a person in a
   * group; only the chat page reads it. Empty while nothing is confirmed.
   */
  readonly deliveries?: readonly ConversationRecipientDelivery[];
  /** The files of the message in their order; empty without any. */
  readonly attachments: readonly ConversationAttachment[];
  /** The URLs that stand alone in a line of the text; empty without any. */
  readonly links: readonly ConversationLink[];
  /** Earlier attachments of the chat an agent shows again; missing without any. */
  readonly references?: readonly ConversationAttachmentReference[];
}

/** A conversation as one member sees it. */
export interface ConversationSummary {
  readonly id: string;
  readonly kind: ConversationKind;
  /** The group name, or the name of the other participant of a direct conversation. */
  readonly name: string;
  readonly members: readonly ConversationParticipant[];
  readonly lastMessage: ConversationMessage | null;
  /** ISO 8601 moment of the creation or the newest message. */
  readonly lastActivityAt: string;
  /** Messages of others the member has not read; muting does not change it. */
  readonly unreadCount: number;
  readonly isMuted: boolean;
}

/** One page of a history: oldest first, with whether older messages exist. */
export interface ConversationHistoryPage {
  readonly conversationId: string;
  readonly messages: readonly ConversationMessage[];
  readonly hasMore: boolean;
}

/** Stable reasons a conversation request is refused. */
export type ConversationErrorCode =
  | "forbidden"
  | "not_found"
  | "invalid"
  | "too_large"
  | "too_long"
  | "unsupported_format";

/**
 * Why a message of an agent was not sent: the target is none it
 * may write to, the chat is none it takes part in, the conversation is paused
 * after a chain of agent messages, its hourly limit is reached, the text is
 * empty or too long or holds credentials, or the agent cannot act.
 */
export type AgentChatErrorCode =
  | "forbidden_target"
  | "chat_not_found"
  | "conversation_paused"
  | "rate_limited"
  | "invalid_message"
  | "credentials_in_message"
  | "invalid_request"
  | "agent_unavailable";

/** The settings of the chat of agents. */
export interface AgentChatSettings {
  /** Messages one agent may send per hour. */
  readonly hourlyMessageLimit: number;
  /** Scheduled tasks one chat may hold. */
  readonly scheduledTaskLimit: number;
  readonly revision: number;
}
