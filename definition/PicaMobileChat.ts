/** A chat session as `chat.v1` describes it. */
export interface PicaMobileChatSession {
  readonly id: string;
  readonly createdAt: string;
  readonly lastMessageAt: string;
  readonly preview: string;
}

/** A file of a chat message or one uploaded for the next message. */
export interface PicaMobileChatAttachment {
  readonly id: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly size: number;
  /** `assistant` for a file Pica attached to its answer. */
  readonly origin?: "assistant";
}

/** A stored message of a chat session. */
export interface PicaMobileChatMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly createdAt: string;
  readonly attachments: readonly PicaMobileChatAttachment[];
  /** The person stopped this answer of Pica before it ended. */
  readonly isStopped?: true;
  /** `content` was shortened so the frame stays within its limit. */
  readonly isCut?: true;
}

/** State of a Pica job. */
export type PicaMobileChatJobState =
  "running" | "completed" | "failed" | "stopped" | "interrupted";

/** What became of a message sent while Pica was answering. */
export type PicaMobileChatSteerStatus =
  "pending" | "delivered" | "accepted" | "followUp" | "failed";

/** The newest job of a session, without its journal. */
export interface PicaMobileChatJobSummary {
  readonly id: string;
  readonly canResume?: boolean;
  readonly state: PicaMobileChatJobState;
  readonly errorCode: string | null;
}

/**
 * The answer to `chat_open`, `chat_new` and `chat_session_get`.
 * @remarks
 * `messages` holds the newest page, oldest first: at most 30 messages and
 * 400000 characters, but always at least one message when the session has
 * any. `attachmentLimitBytes` belongs to `chat_open`.
 */
export interface PicaMobileChatViewPayload {
  readonly session: PicaMobileChatSession;
  readonly messages: readonly PicaMobileChatMessage[];
  /** Older messages exist; `chat_session_get` with `before` reads them. */
  readonly hasOlder: boolean;
  /** Attachments uploaded for the next message and not sent yet. */
  readonly pending: readonly PicaMobileChatAttachment[];
  readonly job: PicaMobileChatJobSummary | null;
  readonly steers: readonly {
    readonly messageId: string;
    readonly status: PicaMobileChatSteerStatus;
  }[];
  readonly attachmentLimitBytes?: number;
}

/** The answer to `chat_sessions`: at most 200 sessions, newest first. */
export interface PicaMobileChatSessionsPayload {
  readonly sessions: readonly {
    readonly id: string;
    readonly lastMessageAt: string;
    /** At most 120 characters. */
    readonly preview: string;
  }[];
}

/** The answer to `chat_state`; without a job the last two fields are `null`. */
export interface PicaMobileChatStatePayload {
  readonly sessionId: string;
  readonly lastMessageAt: string;
  readonly jobId: string | null;
  readonly jobState: PicaMobileChatJobState | null;
}

/** The answer to `chat_send`: the job the message started or the steer it joined. */
export type PicaMobileChatSentPayload =
  | { readonly kind: "job"; readonly messageId: string; readonly jobId: string }
  | {
      readonly kind: "steer";
      readonly messageId: string;
      readonly jobId: string;
      readonly status: PicaMobileChatSteerStatus;
    };

/** A journal entry `chat_job` transfers; every other entry stays out. */
export type PicaMobileChatJobEvent =
  | {
      readonly kind: "turn";
      readonly turn: number;
      readonly origin: "message" | "followUp";
      readonly startedAt?: string;
    }
  | {
      readonly kind: "text";
      readonly turn: number;
      readonly isReset: boolean;
      readonly delta: string;
    }
  | {
      readonly kind: "steer";
      readonly messageId: string;
      readonly status: PicaMobileChatSteerStatus;
    }
  | {
      readonly kind: "answer";
      readonly turn: number;
      readonly messageId: string;
    }
  | {
      readonly kind: "end";
      readonly state: Exclude<PicaMobileChatJobState, "running">;
      readonly errorCode: string | null;
    };

/**
 * The answer to `chat_job_get`.
 * @remarks
 * `cursor` counts every journal entry read, also the ones left out; a page
 * holds at most 200 entries and 200000 characters, otherwise `hasMore` is
 * `true`. `{ jobId: null }` means the session has no such job.
 */
export type PicaMobileChatJobPayload =
  | {
      readonly jobId: string;
      readonly state: PicaMobileChatJobState;
      readonly after?: number;
      /** UTC timestamp including activity omitted from the mobile journal. */
      readonly lastActivityAt?: string;
      readonly errorCode: string | null;
      readonly cursor: number;
      readonly hasMore: boolean;
      readonly events: readonly {
        readonly sequence: number;
        readonly event: PicaMobileChatJobEvent;
      }[];
    }
  | { readonly jobId: null };

/**
 * An answer of `chat.v1` or `chat.delete` without its envelope.
 * @remarks
 * `chat_failed` carries a code of the chat, such as `sessionMissing` or
 * `messageTooLong`, never a text.
 */
export type PicaMobileChatAnswer =
  | { readonly type: "chat_view"; readonly payload: PicaMobileChatViewPayload }
  | {
      readonly type: "chat_sessions";
      readonly payload: PicaMobileChatSessionsPayload;
    }
  | {
      readonly type: "chat_state";
      readonly payload: PicaMobileChatStatePayload;
    }
  | { readonly type: "chat_sent"; readonly payload: PicaMobileChatSentPayload }
  | { readonly type: "chat_job"; readonly payload: PicaMobileChatJobPayload }
  | {
      readonly type: "chat_stopped";
      readonly payload: { readonly sessionId: string };
    }
  | {
      readonly type: "chat_deleted";
      readonly payload: { readonly sessionId: string };
    }
  | {
      readonly type: "chat_failed";
      readonly payload: { readonly code: string };
    };
