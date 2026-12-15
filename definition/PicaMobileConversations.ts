import { z } from "zod";

import { picaMobileAvatarVersionSchema } from "./PicaMobileProtocol";

import type { AgentQuestionView } from "./AgentChatQuestion";
import type { PicaMobileAvatarPayload } from "./PicaMobileProtocol";
import type {
  LiveAnswerEventPayload,
  LiveAnswerSyncComplete,
} from "./ConversationLiveAnswer";
import type {
  ConversationMentionAlias,
  ConversationMentionMember,
} from "./ConversationMention";
import type {
  ConversationContacts,
  ConversationErrorCode,
  ConversationHistoryPage,
  ConversationListPage,
  ConversationMessage,
  ConversationReadState,
  ConversationSummary,
} from "./Conversation";

/** Most decoded bytes one `voice_chunk` carries. */
export const PICA_MOBILE_MAXIMUM_VOICE_CHUNK_BYTES = 65_536;

/** Longest Base64 text of one `voice_chunk`: 65,536 bytes encoded. */
export const PICA_MOBILE_MAXIMUM_VOICE_CHUNK_LENGTH = 87_384;

/** Most chunks one voice message may have: 25 MB in chunks of 64 KB, rounded up. */
export const PICA_MOBILE_MAXIMUM_VOICE_CHUNKS = 400;

/** Message and conversation IDs are short, printable and never a path. */
const conversationIdSchema = z.string().regex(/^[a-zA-Z0-9-]{1,100}$/u);

/** Upload IDs are chosen by the app; short, printable and safe to echo. */
const voiceUploadIdSchema = z.string().regex(/^[\w.:-]{1,64}$/u);

/**
 * The free answer to one question in UTF-16 code units; Pages counts its
 * characters against the 2,000 of the card of the web.
 */
const QUESTION_FREE_TEXT_UNITS = 4_000;

/** The answer to one question of a card: its chosen buttons and a free text. */
const questionAnswerSchema = z.object({
  questionId: conversationIdSchema,
  optionIds: z.array(conversationIdSchema).max(8),
  freeText: z.string().max(QUESTION_FREE_TEXT_UNITS).nullable().optional(),
});

/**
 * The requests of `conversations.v1`, each with its payload.
 * @remarks
 * `text` is bounded here by UTF-16 code units only; Pages counts its
 * characters and answers a longer text with `conversation_error`
 * `too_long`, as the web does.
 */
export const picaMobileConversationRequestSchema = z.discriminatedUnion(
  "type",
  [
    z.object({
      type: z.literal("conversations_list"),
      payload: z.object({ cursor: z.string().max(512).nullable().optional() }),
    }),
    z.object({
      type: z.literal("conversation_history"),
      payload: z.object({
        conversationId: conversationIdSchema,
        beforeId: conversationIdSchema.nullable().optional(),
      }),
    }),
    z.object({
      type: z.literal("conversation_participants"),
      payload: z.object({}),
    }),
    z.object({
      type: z.literal("conversation_create"),
      payload: z.object({
        kind: z.enum(["direct", "group"]),
        participantIds: z.array(conversationIdSchema).min(1).max(100),
        name: z.string().max(200).nullable().optional(),
      }),
    }),
    z.object({
      type: z.literal("conversation_send"),
      payload: z.object({
        conversationId: conversationIdSchema,
        clientMessageId: z.uuid(),
        text: z.string().max(40_000),
        /** The uploaded attachments of the message in their order. */
        attachmentIds: z.array(conversationIdSchema).max(10).optional(),
      }),
    }),
    z.object({
      type: z.literal("conversation_read"),
      payload: z.object({
        conversationId: conversationIdSchema,
        upToMessageId: conversationIdSchema,
      }),
    }),
    z.object({
      type: z.literal("conversation_mute"),
      payload: z.object({
        conversationId: conversationIdSchema,
        isMuted: z.boolean(),
      }),
    }),
    z.object({
      type: z.literal("conversation_avatar_get"),
      payload: z.object({
        conversationId: conversationIdSchema,
        userId: conversationIdSchema,
        version: picaMobileAvatarVersionSchema,
      }),
    }),
    z.object({
      type: z.literal("conversation_retry"),
      payload: z.object({ messageId: conversationIdSchema }),
    }),
    z.object({
      type: z.literal("conversation_question_answer"),
      payload: z.object({
        questionId: conversationIdSchema,
        answers: z.array(questionAnswerSchema).min(1).max(3),
      }),
    }),
    z.object({
      type: z.literal("conversation_stop"),
      payload: z.object({
        conversationId: conversationIdSchema,
        agentId: conversationIdSchema,
      }),
    }),
    z.object({
      type: z.literal("conversation_stream_start"),
      payload: z.object({}),
    }),
    z.object({
      type: z.literal("conversation_mentions"),
      payload: z.object({ conversationId: conversationIdSchema }),
    }),
    z.object({
      type: z.literal("voice_start"),
      payload: z.object({
        id: voiceUploadIdSchema,
        conversationId: conversationIdSchema,
        clientMessageId: z.uuid(),
        mimeType: z.string().min(1).max(100),
        durationMs: z.number().int().min(1).max(86_400_000),
      }),
    }),
    z.object({
      type: z.literal("voice_chunk"),
      payload: z.object({
        id: voiceUploadIdSchema,
        index: z
          .number()
          .int()
          .min(0)
          .max(PICA_MOBILE_MAXIMUM_VOICE_CHUNKS - 1),
        data: z
          .string()
          .min(1)
          .max(PICA_MOBILE_MAXIMUM_VOICE_CHUNK_LENGTH)
          .regex(/^[A-Za-z0-9+/]+={0,2}$/u),
      }),
    }),
    z.object({
      type: z.literal("voice_finish"),
      payload: z.object({
        id: voiceUploadIdSchema,
        chunkCount: z
          .number()
          .int()
          .min(1)
          .max(PICA_MOBILE_MAXIMUM_VOICE_CHUNKS),
      }),
    }),
    z.object({
      type: z.literal("voice_cancel"),
      payload: z.object({ id: voiceUploadIdSchema }),
    }),
  ],
);

/** A request of `conversations.v1` with its checked payload, without the envelope. */
export type PicaMobileConversationRequest = z.infer<
  typeof picaMobileConversationRequestSchema
>;

/** The type of a request of `conversations.v1`. */
export type PicaMobileConversationRequestType =
  PicaMobileConversationRequest["type"];

/** The answer to `conversations_list`. */
export type PicaMobileConversationsPayload = ConversationListPage;

/** The answer to `conversation_history`. */
export type PicaMobileConversationMessagesPayload = ConversationHistoryPage;

/** The answer to `conversation_participants`. */
export type PicaMobileConversationParticipantListPayload = ConversationContacts;

/**
 * The answer to `conversation_avatar_get`: the shrunken current profile image
 * of a member or sender of a conversation the account reads.
 */
export interface PicaMobileConversationAvatarPayload extends PicaMobileAvatarPayload {
  readonly conversationId: string;
  readonly userId: string;
}

/**
 * The answer to `conversation_retry`: the failed answer of an agent was
 * opened again, or it had started again already.
 */
export interface PicaMobileConversationRetriedPayload {
  /** The hint of the failed answer; it is gone once the answer is opened again. */
  readonly messageId: string;
  /** `false` when nothing was started because the answer already ran again. */
  readonly isStarted: boolean;
}

/**
 * The answer to `conversation_question_answer`: the locked card of the
 * question, as the web shows it after the answer.
 */
export interface PicaMobileConversationQuestionPayload {
  readonly question: AgentQuestionView;
}

/** The answer to `conversation_stop`. */
export interface PicaMobileConversationStoppedPayload {
  readonly conversationId: string;
  readonly agentId: string;
  /** `false` when the agent was not answering, so nothing was stopped. */
  readonly isStopped: boolean;
}

/** The fields of an account of the web mention directory; the image URL of the web stays there. */
type MentionMemberFields = Omit<ConversationMentionMember, "avatarImageUrl">;

/**
 * An account of the mention directory of `conversations.mentions.v1`, with
 * the fields of the directory of the web chat page.
 */
export interface PicaMobileMentionMember extends MentionMemberFields {
  /**
   * Whether the account is a member of the conversation; an account outside
   * it is listed under "Nicht in dieser Gruppe", cannot answer there and
   * cannot be chosen.
   */
  readonly isInConversation: boolean;
}

/** A visible group or department alias with the agents of the conversation it reaches. */
export interface PicaMobileMentionAlias extends ConversationMentionAlias {
  /** The agents of the conversation the alias reaches; it can be chosen only above zero. */
  readonly agentCount: number;
}

/**
 * The answer to `conversation_mentions`: the mention directory of the
 * signed-in account for one conversation, filtered by its rights as for the
 * web chat page.
 * @remarks
 * `members` holds every active account the account may name, the own one
 * (`selfId`) included, as the web directory does. `collective` names the
 * reserved spellings that reach every agent of the conversation.
 */
export interface PicaMobileConversationMentionsPayload {
  readonly conversationId: string;
  readonly selfId: string;
  readonly collective: {
    /** `alle`, `all` and `team`; the web picker shows them as one row `@alle`. */
    readonly names: readonly string[];
    readonly agentCount: number;
  };
  readonly aliases: readonly PicaMobileMentionAlias[];
  readonly members: readonly PicaMobileMentionMember[];
}

/** An agent that starts (`isTyping: true`) or ends an answer in a conversation. */
export interface PicaMobileConversationTyping {
  readonly conversationId: string;
  readonly participantId: string;
  readonly isTyping: boolean;
}

/**
 * The payload of `conversation_event`: what happened and its data.
 * @remarks
 * `message` is a new message, `message_updated` a changed one, such as the
 * text of a voice message, `conversation` a new or changed conversation as
 * the member sees it, `read` the member's own read state after a change.
 * The answers to `conversation_create`, `conversation_send`,
 * `conversation_read`, `conversation_mute` and `voice_finish` are events
 * with the request's identifier; Pages sends every other event on its own.
 * The `answer_*` events carry the parts of an answer an agent is writing;
 * only a connection that announced `conversations.stream.v1` and asked for
 * them receives them: the web chat page at once, Pica Mobile with
 * `conversation_stream_start`. Pica Mobile gets no thoughts and no input or
 * result of a tool call in them. With the request it also gets
 * `conversation` events that carry the changed `status` and `sessionState`
 * of agents and `message_updated` events for a changed question card.
 */
export type PicaMobileConversationEventPayload =
  | {
      readonly type: "message" | "message_updated";
      readonly data: ConversationMessage;
    }
  | { readonly type: "conversation"; readonly data: ConversationSummary }
  | { readonly type: "read"; readonly data: ConversationReadState }
  | { readonly type: "typing"; readonly data: PicaMobileConversationTyping }
  | LiveAnswerEventPayload
  | LiveAnswerSyncComplete;

/** The payload of `conversation_error`. */
export interface PicaMobileConversationErrorPayload {
  /** The upload of a `voice_*` request, else the conversation it named; `null` when it named none. */
  readonly id: string | null;
  readonly code: ConversationErrorCode;
}

/** An answer of `conversations.v1` without its envelope. */
export type PicaMobileConversationAnswer =
  | {
      readonly type: "conversations";
      readonly payload: PicaMobileConversationsPayload;
    }
  | {
      readonly type: "conversation_messages";
      readonly payload: PicaMobileConversationMessagesPayload;
    }
  | {
      readonly type: "conversation_participant_list";
      readonly payload: PicaMobileConversationParticipantListPayload;
    }
  | {
      readonly type: "conversation_event";
      readonly payload: PicaMobileConversationEventPayload;
    }
  | {
      readonly type: "conversation_avatar";
      readonly payload: PicaMobileConversationAvatarPayload;
    }
  | {
      readonly type: "conversation_retried";
      readonly payload: PicaMobileConversationRetriedPayload;
    }
  | {
      readonly type: "conversation_question";
      readonly payload: PicaMobileConversationQuestionPayload;
    }
  | {
      readonly type: "conversation_stopped";
      readonly payload: PicaMobileConversationStoppedPayload;
    }
  | {
      readonly type: "conversation_mention_directory";
      readonly payload: PicaMobileConversationMentionsPayload;
    }
  | {
      readonly type: "conversation_error";
      readonly payload: PicaMobileConversationErrorPayload;
    };
