import { ConversationError } from "@/backend/error/ConversationError";
import { logCaughtError } from "@/backend/logging/Logger";

import { PicaMobileAvatars } from "../PicaMobileAvatars";
import { readCurrentSessionUser } from "../PicaMobileSessionUser";
import {
  describeHistoryPage,
  describeMessageChange,
  describeQuestionChange,
  isAgentContentMessage,
} from "./PicaMobileAnswerDetails";
import {
  withAgentStatusInAnswer,
  withAgentStatusInEvent,
} from "./PicaMobileAgentStatus";
import {
  changeAnswerParticipants,
  changeEventParticipants,
  withAvatarVersion,
} from "./PicaMobileParticipantChanges";
import { readPicaMobileMentionDirectory } from "./PicaMobileMentionDirectory";
import { PicaMobileVoiceFeed } from "./PicaMobileVoiceFeed";

import type { AuthService } from "@/backend/auth/AuthService";
import type { AgentChatQuestionService } from "@/backend/service/conversation/AgentChatQuestionService";
import type { ConversationAgentReplies } from "@/backend/service/conversation/ConversationAgentReplies";
import type { ConversationDirectory } from "@/backend/service/conversation/ConversationDirectory";
import type { ConversationEvent } from "@/backend/service/conversation/ConversationEvents";
import type { ConversationEvents } from "@/backend/service/conversation/ConversationEvents";
import type { ConversationReader } from "@/backend/service/conversation/ConversationReader";
import type { AgentChatSessionService } from "@/backend/service/employee/AgentChatSessionService";
import type {
  ConversationService,
  ConversationVoiceTicket,
} from "@/backend/service/conversation/ConversationService";
import type { StoredConversationVoiceFile } from "@/backend/service/conversation/ConversationVoiceStore";
import type {
  PicaMobileConversationAnswer,
  PicaMobileConversationEventPayload,
} from "@/definition/PicaMobileConversations";
import type { User } from "@/definition/User";
import type { PicaMobileMemberAvatarSource } from "../PicaMobileAvatars";
import type { PicaMobileSessionIdentity } from "../PicaMobileDashboardProvider";
import type { PicaMobileAgentStatusSources } from "./PicaMobileAgentStatus";
import type { PicaMobileAnswerSources } from "./PicaMobileAnswerDetails";
import type { ParticipantChange } from "./PicaMobileParticipantChanges";
import type {
  PicaMobileConversationContext,
  PicaMobileConversationOutcome,
  PicaMobileConversationQuery,
  PicaMobileConversationsProvider,
  PicaMobileVoiceFileOutcome,
  PicaMobileVoiceSink,
  PicaMobileVoiceStart,
  PicaMobileVoiceStartOutcome,
} from "./PicaMobileConversationsProvider";

/** The Pages services `conversations.v1` is answered from. */
export interface PicaMobileConversationServices {
  readonly authService: Pick<AuthService, "getAuthenticatedUser">;
  readonly conversationReader: Pick<
    ConversationReader,
    | "list"
    | "history"
    | "contacts"
    | "summary"
    | "readState"
    | "openVoice"
    | "isMember"
    | "isVisibleParticipant"
    | "message"
    | "agentAnswer"
  >;
  readonly conversationService: Pick<
    ConversationService,
    | "create"
    | "send"
    | "markRead"
    | "setMuted"
    | "beginVoice"
    | "storeVoice"
    | "sendVoice"
    | "discardVoice"
  >;
  /** The profile images of the members and senders of conversations. */
  readonly userService: PicaMobileMemberAvatarSource;
  /** Starts a failed answer again and stops a running one, as the web chat does. */
  readonly agentReplies: Pick<
    ConversationAgentReplies,
    "retry" | "stop" | "workingJobs" | "queuedFor"
  >;
  /** The cards of the questions of agents and their answers. */
  readonly agentQuestions: Pick<AgentChatQuestionService, "answer" | "views">;
  /** The accounts and chat sessions that tell the state of the agents. */
  readonly agentDirectory: Pick<ConversationDirectory, "read">;
  readonly agentSessions: Pick<AgentChatSessionService, "groupBriefs">;
}

/** What the provider is built from. */
export interface PagesPicaMobileConversationsOptions {
  /**
   * Resolves the Pages services when a request needs them, so the listener
   * works before the database does.
   */
  readonly resolveServices: () => Promise<PicaMobileConversationServices>;
  /** The in-process channel of committed conversation changes. */
  readonly events: Pick<ConversationEvents, "subscribe">;
}

const COMPONENT = "PagesPicaMobileConversations";

/** The checked payload of a `conversation_avatar_get`. */
type ConversationAvatarRequest = Extract<
  PicaMobileConversationQuery,
  { readonly type: "conversation_avatar_get" }
>["payload"];

/** The requests that start, answer or stop something an agent does. */
type AgentControlRequest = Extract<
  PicaMobileConversationQuery,
  {
    readonly type:
      | "conversation_retry"
      | "conversation_question_answer"
      | "conversation_stop"
      | "conversation_stream_start";
  }
>;

function isAgentControlRequest(
  request: PicaMobileConversationQuery,
): request is AgentControlRequest {
  return (
    request.type === "conversation_retry" ||
    request.type === "conversation_question_answer" ||
    request.type === "conversation_stop" ||
    request.type === "conversation_stream_start"
  );
}

function answerSources(
  services: PicaMobileConversationServices,
): PicaMobileAnswerSources {
  return {
    reader: services.conversationReader,
    questions: services.agentQuestions,
  };
}

function statusSources(
  services: PicaMobileConversationServices,
): PicaMobileAgentStatusSources {
  return {
    directory: services.agentDirectory,
    replies: services.agentReplies,
    sessions: services.agentSessions,
  };
}

function answer(
  conversationAnswer: PicaMobileConversationAnswer,
): PicaMobileConversationOutcome {
  return { kind: "answer", answer: conversationAnswer };
}

function failure(
  id: string | null,
  error: ConversationError,
): PicaMobileConversationOutcome {
  return answer({
    type: "conversation_error",
    payload: { id, code: error.code },
  });
}

/** The conversation a request names, which a refusal repeats. */
function namedConversation(
  request: PicaMobileConversationQuery,
): string | null {
  return "conversationId" in request.payload
    ? request.payload.conversationId
    : null;
}

/**
 * Answers `conversations.v1` with the stored conversations of Pages, the
 * same ones the web chat page shows.
 * @remarks
 * Every request reads the account behind the session first and then uses
 * the same services as the web, so rights, limits and the repetition of a
 * message with the same `clientMessageId` behave alike. A
 * {@link ConversationError} becomes `conversation_error` with its code.
 * Members and senders carry the optional `avatarVersion` of their current
 * profile image, which `conversation_avatar_get` delivers only to an account
 * that reads the conversation and only for an account it shows.
 * Retrying a failed answer, answering a question card and stopping an answer
 * use the services of the web chat page, so they check the same rights and
 * refuse a repeated call the same way. The history and the message events
 * carry the duration and the tool names of an answer without any tool input
 * or result, and the question card of a message. The agents of a
 * conversation carry their `status` and, in a group, their `sessionState`.
 */
export class PagesPicaMobileConversations implements PicaMobileConversationsProvider {
  private readonly options: PagesPicaMobileConversationsOptions;
  private readonly avatars = new PicaMobileAvatars();

  /**
   * Creates the provider.
   * @param options - The services and the channel of committed changes.
   */
  public constructor(options: PagesPicaMobileConversationsOptions) {
    this.options = options;
  }

  /** Answers one request other than the voice upload. */
  public async answer(
    context: PicaMobileConversationContext,
    request: PicaMobileConversationQuery,
  ): Promise<PicaMobileConversationOutcome> {
    const services = await this.options.resolveServices();
    const user = await readCurrentSessionUser(
      services.authService,
      context.session,
    );
    if (user === null) return { kind: "sessionEnded" };
    try {
      const dispatched = await this.dispatch(
        services,
        { user, context },
        request,
      );
      const shown = await withAgentStatusInAnswer(
        statusSources(services),
        dispatched,
      );
      return answer(
        await this.withAvatarVersions(
          services,
          shown,
          changeAnswerParticipants,
        ),
      );
    } catch (error: unknown) {
      if (error instanceof ConversationError)
        return failure(namedConversation(request), error);
      throw error;
    }
  }

  /** Checks an announced voice message and opens the store for its audio. */
  public async beginVoice(
    context: PicaMobileConversationContext,
    start: PicaMobileVoiceStart,
  ): Promise<PicaMobileVoiceStartOutcome> {
    const services = await this.options.resolveServices();
    const user = await readCurrentSessionUser(
      services.authService,
      context.session,
    );
    if (user === null) return { kind: "sessionEnded" };
    let ticket: ConversationVoiceTicket;
    try {
      ticket = await services.conversationService.beginVoice(user, start);
    } catch (error: unknown) {
      if (error instanceof ConversationError)
        return { kind: "failed", code: error.code };
      throw error;
    }
    return {
      kind: "started",
      sink: this.openSink(services, { context, ticket, uploadId: start.id }),
    };
  }

  /** Opens the audio of a voice message for a member of its conversation. */
  public async openVoice(
    session: PicaMobileSessionIdentity,
    messageId: string,
  ): Promise<PicaMobileVoiceFileOutcome> {
    const services = await this.options.resolveServices();
    const user = await readCurrentSessionUser(services.authService, session);
    if (user === null) return { kind: "sessionEnded" };
    try {
      const opened = await services.conversationReader.openVoice(
        user,
        messageId,
      );
      return { kind: "opened", voice: opened.voice, stream: opened.stream };
    } catch (error: unknown) {
      if (error instanceof ConversationError) return { kind: "notFound" };
      throw error;
    }
  }

  /** Builds the event an account receives for a committed change. */
  public async describe(
    session: PicaMobileSessionIdentity,
    event: ConversationEvent,
  ): Promise<PicaMobileConversationEventPayload | null | "sessionEnded"> {
    // The recipients of a live part are the members who may read it.
    if (event.kind === "answer") return event.payload;
    if (event.kind === "typing")
      return {
        type: "typing",
        data: {
          conversationId: event.conversationId,
          participantId: event.participantId,
          isTyping: event.isTyping,
        },
      };
    if (event.kind === "message" || event.kind === "message_updated")
      return this.describeMessage(session, event);
    const services = await this.options.resolveServices();
    const user = await readCurrentSessionUser(services.authService, session);
    if (user === null) return "sessionEnded";
    try {
      return await this.withAvatarVersions(
        services,
        await this.describeChange(services, user, event),
        changeEventParticipants,
      );
    } catch (error: unknown) {
      if (error instanceof ConversationError) return null;
      throw error;
    }
  }

  /** Follows the committed changes of conversations. */
  public follow(listener: (event: ConversationEvent) => void): () => void {
    return this.options.events.subscribe(listener);
  }

  private async dispatch(
    services: PicaMobileConversationServices,
    actor: {
      readonly user: User;
      readonly context: PicaMobileConversationContext;
    },
    request: PicaMobileConversationQuery,
  ): Promise<PicaMobileConversationAnswer> {
    if (isAgentControlRequest(request))
      return this.control(services, actor, request);
    const { conversationReader: reader, conversationService: writer } =
      services;
    const { user } = actor;
    const options = { originId: actor.context.originId };
    switch (request.type) {
      case "conversations_list":
        return {
          type: "conversations",
          payload: await reader.list(user, request.payload.cursor ?? null),
        };
      case "conversation_history":
        return {
          type: "conversation_messages",
          payload: await describeHistoryPage(
            answerSources(services),
            user,
            await reader.history(
              user,
              request.payload.conversationId,
              request.payload.beforeId ?? null,
              { withAgentAnswers: true },
            ),
          ),
        };
      case "conversation_participants":
        return {
          type: "conversation_participant_list",
          payload: await reader.contacts(user),
        };
      case "conversation_create":
        return {
          type: "conversation_event",
          payload: {
            type: "conversation",
            data: await writer.create(user, request.payload, options),
          },
        };
      case "conversation_send":
        return {
          type: "conversation_event",
          payload: {
            type: "message",
            data: await writer.send(user, request.payload, options),
          },
        };
      case "conversation_read":
        return {
          type: "conversation_event",
          payload: {
            type: "read",
            data: await writer.markRead(user, request.payload, options),
          },
        };
      case "conversation_mute":
        return {
          type: "conversation_event",
          payload: {
            type: "conversation",
            data: await writer.setMuted(user, request.payload, options),
          },
        };
      case "conversation_avatar_get":
        return this.readMemberAvatar(services, user, request.payload);
      case "conversation_mentions":
        return {
          type: "conversation_mention_directory",
          payload: await readPicaMobileMentionDirectory(
            { reader, directory: services.agentDirectory },
            user,
            request.payload.conversationId,
          ),
        };
    }
  }

  /**
   * Retries, answers and stops with the services of the web chat, so rights
   * and the refusal of a repeated call are the web's.
   */
  private async control(
    services: PicaMobileConversationServices,
    actor: {
      readonly user: User;
      readonly context: PicaMobileConversationContext;
    },
    request: AgentControlRequest,
  ): Promise<PicaMobileConversationAnswer> {
    const { agentReplies, agentQuestions } = services;
    const { user } = actor;
    switch (request.type) {
      case "conversation_retry": {
        const { messageId } = request.payload;
        const isStarted = await agentReplies.retry(user, messageId);
        return {
          type: "conversation_retried",
          payload: { messageId, isStarted },
        };
      }
      case "conversation_question_answer":
        return {
          type: "conversation_question",
          payload: {
            question: await agentQuestions.answer(user, request.payload, {
              originId: actor.context.originId,
            }),
          },
        };
      case "conversation_stop": {
        const { conversationId, agentId } = request.payload;
        const isStopped = await agentReplies.stop(
          user,
          conversationId,
          agentId,
        );
        return {
          type: "conversation_stopped",
          payload: { conversationId, agentId, isStopped },
        };
      }
      case "conversation_stream_start":
        // The handler starts the stream; this answer closes its first part.
        return {
          type: "conversation_event",
          payload: { type: "answer_sync_complete", data: {} },
        };
    }
  }

  /** Reads a message event with the details of an answer an agent wrote. */
  private async describeMessage(
    session: PicaMobileSessionIdentity,
    event: Extract<
      ConversationEvent,
      { readonly kind: "message" | "message_updated" }
    >,
  ): Promise<PicaMobileConversationEventPayload | "sessionEnded"> {
    const services = await this.options.resolveServices();
    let { message } = event;
    if (isAgentContentMessage(message)) {
      const user = await readCurrentSessionUser(services.authService, session);
      if (user === null) return "sessionEnded";
      message = await describeMessageChange(
        answerSources(services),
        user,
        message,
      );
    }
    return this.withAvatarVersions<PicaMobileConversationEventPayload>(
      services,
      { type: event.kind, data: message },
      changeEventParticipants,
    );
  }

  /** Reads the read state, the conversation or the question card a change names. */
  private async describeChange(
    services: PicaMobileConversationServices,
    user: User,
    event: Extract<
      ConversationEvent,
      { readonly kind: "read" | "conversation" | "question" }
    >,
  ): Promise<PicaMobileConversationEventPayload> {
    const { conversationReader: reader } = services;
    if (event.kind === "read")
      return {
        type: "read",
        data: await reader.readState(
          user,
          event.conversationId,
          event.upToMessageId,
        ),
      };
    if (event.kind === "question")
      return {
        type: "message_updated",
        data: await describeQuestionChange(
          answerSources(services),
          user,
          event.messageId,
        ),
      };
    return withAgentStatusInEvent(statusSources(services), {
      type: "conversation",
      data: await reader.summary(user, event.conversationId),
    });
  }

  /**
   * Reads the profile image of a member or sender of a conversation of the
   * account when it still has the requested version.
   * @throws {ConversationError} `not_found` for a conversation the account
   * does not read, a missing image or another version, `forbidden` for an
   * account that is neither member nor sender of the conversation.
   */
  private async readMemberAvatar(
    services: PicaMobileConversationServices,
    user: User,
    request: ConversationAvatarRequest,
  ): Promise<PicaMobileConversationAnswer> {
    const { conversationId, userId, version } = request;
    const isVisible = await services.conversationReader.isVisibleParticipant(
      user,
      conversationId,
      userId,
    );
    if (!isVisible) throw new ConversationError("forbidden");
    const avatar = await this.avatars.ofAccount(services.userService, userId);
    if (avatar === null || avatar.version !== version)
      throw new ConversationError("not_found");
    return {
      type: "conversation_avatar",
      payload: {
        conversationId,
        userId,
        version: avatar.version,
        mimeType: avatar.mimeType,
        data: avatar.data.toString("base64"),
      },
    };
  }

  /**
   * Adds the version of the current profile image to every member and
   * sender the subject shows.
   * @remarks
   * The versions are decoration: when they cannot be read the subject stays
   * as it is, so the conversation still reaches the app.
   */
  private async withAvatarVersions<Subject>(
    services: PicaMobileConversationServices,
    subject: Subject,
    changeParticipants: (
      subject: Subject,
      change: ParticipantChange,
    ) => Subject,
  ): Promise<Subject> {
    const userIds = new Set<string>();
    // Walks the subject once only to learn which accounts it shows.
    changeParticipants(subject, (participant) => {
      userIds.add(participant.id);
      return participant;
    });
    if (userIds.size === 0) return subject;
    let versions: ReadonlyMap<string, string>;
    try {
      versions = await this.avatars.versions(services.userService, [
        ...userIds,
      ]);
    } catch (error: unknown) {
      logCaughtError(COMPONENT, error);
      return subject;
    }
    if (versions.size === 0) return subject;
    return changeParticipants(subject, (participant) =>
      withAvatarVersion(participant, versions),
    );
  }

  /** Streams the chunks of one voice message to the store and sends it at the end. */
  private openSink(
    services: PicaMobileConversationServices,
    upload: {
      readonly context: PicaMobileConversationContext;
      readonly ticket: ConversationVoiceTicket;
      readonly uploadId: string;
    },
  ): PicaMobileVoiceSink {
    const feed = new PicaMobileVoiceFeed();
    const storing = services.conversationService.storeVoice(
      upload.ticket,
      feed,
    );
    // A cancelled or refused upload rejects here; `finish` reports what it needs.
    storing.catch((error: unknown) => {
      if (!(error instanceof ConversationError))
        logCaughtError(COMPONENT, error);
    });
    return {
      write: (chunk) => feed.push(chunk),
      cancel: () => feed.fail(new Error("The voice upload was cancelled.")),
      finish: async () => {
        feed.end();
        let file: StoredConversationVoiceFile;
        try {
          file = await storing;
        } catch (error: unknown) {
          if (error instanceof ConversationError)
            return failure(upload.uploadId, error);
          throw error;
        }
        return this.sendVoice(services, { ...upload, file });
      },
    };
  }

  private async sendVoice(
    services: PicaMobileConversationServices,
    upload: {
      readonly context: PicaMobileConversationContext;
      readonly ticket: ConversationVoiceTicket;
      readonly uploadId: string;
      readonly file: StoredConversationVoiceFile;
    },
  ): Promise<PicaMobileConversationOutcome> {
    const user = await readCurrentSessionUser(
      services.authService,
      upload.context.session,
    );
    if (user === null) {
      await services.conversationService.discardVoice(upload.file);
      return { kind: "sessionEnded" };
    }
    try {
      const message = await services.conversationService.sendVoice(
        user,
        { ticket: upload.ticket, file: upload.file },
        { originId: upload.context.originId },
      );
      return answer(
        await this.withAvatarVersions<PicaMobileConversationAnswer>(
          services,
          {
            type: "conversation_event",
            payload: { type: "message", data: message },
          },
          changeAnswerParticipants,
        ),
      );
    } catch (error: unknown) {
      if (error instanceof ConversationError)
        return failure(upload.uploadId, error);
      throw error;
    }
  }
}
