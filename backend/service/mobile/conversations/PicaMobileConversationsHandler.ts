import { logCaughtError } from "@/backend/logging/Logger";
import {
  PICA_MOBILE_ERROR_CODE,
  PICA_MOBILE_MAXIMUM_CHAT_FRAME_LENGTH,
} from "@/definition/PicaMobileProtocol";

import { encodePicaMobileConversation } from "../PicaMobileMessages";
import { lightenHistory } from "./PicaMobileAnswerDetails";
import {
  mobileLivePart,
  mobileSnapshot,
  PicaMobileLiveAnswerSequence,
} from "./PicaMobileLiveAnswers";
import { PicaMobileVoiceUploads } from "./PicaMobileVoiceUploads";

import type { ConversationAnswerStream } from "@/backend/service/conversation/ConversationAnswerStream";
import type { ConversationEvent } from "@/backend/service/conversation/ConversationEvents";
import type { LiveAnswerSnapshot } from "@/definition/ConversationLiveAnswer";
import type { PicaMobileConversationAnswer } from "@/definition/PicaMobileConversations";
import type { PicaMobileSessionIdentity } from "../PicaMobileDashboardProvider";
import type { PicaMobileConversationClientMessage } from "../PicaMobileMessages";
import type { PicaMobilePlansHost } from "../plans/PicaMobilePlansHandler";
import type { PicaMobileConversationPresence } from "./PicaMobileConversationPresence";
import type {
  PicaMobileConversationOutcome,
  PicaMobileConversationQuery,
  PicaMobileConversationsProvider,
} from "./PicaMobileConversationsProvider";
import type { PicaMobileVoiceMessage } from "./PicaMobileVoiceUploads";

/** What the handler is created with besides its provider and connection. */
export interface PicaMobileConversationsHandlerOptions {
  readonly connectionId: string;
  readonly presence: Pick<PicaMobileConversationPresence, "set">;
  /**
   * The answers agents are writing, which the `answer_*` events and the
   * snapshots come from; absent, the connection does not announce
   * `conversations.stream.v1` and receives none of them.
   */
  readonly answers?: Pick<ConversationAnswerStream, "snapshots">;
  /**
   * When the connection receives the answers agents are writing: right
   * after the authentication, as the web chat page does and as it is the
   * default, or only after `conversation_stream_start`, as Pica Mobile asks.
   * The second connection is the app's: it gets no thoughts and no input or
   * result of a tool call, and with the request also the changed state of
   * agents and the changed cards of questions.
   */
  readonly streamMode?: "automatic" | "on_request";
}

const COMPONENT = "PicaMobileConversationsHandler";

function isVoiceMessage(
  message: PicaMobileConversationClientMessage,
): message is PicaMobileVoiceMessage {
  return message.type.startsWith("voice_");
}

function encodeAnswerSnapshot(snapshot: LiveAnswerSnapshot): string {
  return encodePicaMobileConversation(null, {
    type: "conversation_event",
    payload: { type: "answer_snapshot", data: snapshot },
  });
}

function snapshotFrame(snapshot: LiveAnswerSnapshot): string {
  const full = encodeAnswerSnapshot(snapshot);
  if (full.length <= PICA_MOBILE_MAXIMUM_CHAT_FRAME_LENGTH) return full;
  // Keep the answer's identity and end state even when its details exceed the frame limit.
  const compact = { ...snapshot, thought: null, tools: [] };
  const withText = encodeAnswerSnapshot(compact);
  if (withText.length <= PICA_MOBILE_MAXIMUM_CHAT_FRAME_LENGTH) return withText;
  return encodeAnswerSnapshot({ ...compact, text: "" });
}

/**
 * The conversation a request leaves open on the connection: `null` for the
 * list, `undefined` when the request changes nothing.
 */
function openedConversation(
  request: PicaMobileConversationQuery,
): string | null | undefined {
  switch (request.type) {
    case "conversations_list":
      return null;
    case "conversation_history":
      return request.payload.beforeId
        ? undefined
        : request.payload.conversationId;
    case "conversation_send":
    case "conversation_read":
      return request.payload.conversationId;
    case "conversation_participants":
    case "conversation_create":
    case "conversation_mute":
    case "conversation_avatar_get":
    case "conversation_retry":
    case "conversation_question_answer":
    case "conversation_stop":
    case "conversation_stream_start":
    case "conversation_mentions":
      return undefined;
  }
}

/**
 * Answers `conversations.v1` for one connection and sends it the changes of
 * its account's conversations.
 * @remarks
 * Without a provider every request is unknown. The requests need an
 * authenticated connection; the provider checks the session again for every
 * request and ends the connection when it no longer holds. After the
 * authentication the connection receives a `conversation_event` for every
 * change of a conversation of its account, except the changes it made
 * itself, which it receives as the answers to its requests. The
 * conversation it shows counts as open, so its new messages send no push.
 * The parts of the answers agents are writing follow `streamMode`: the web
 * chat page gets them at once, the app only after it asked with
 * `conversation_stream_start`; a part that a snapshot delivered is never
 * sent again.
 */
export class PicaMobileConversationsHandler {
  private readonly provider: PicaMobileConversationsProvider | undefined;
  private readonly host: PicaMobilePlansHost;
  private readonly options: PicaMobileConversationsHandlerOptions;
  private readonly uploads: PicaMobileVoiceUploads | null;
  private readonly sequence = new PicaMobileLiveAnswerSequence();
  private stopFollowing: (() => void) | null = null;
  private isStopped = false;
  private isStreaming = false;
  private isRequested = false;

  /**
   * Creates the handler.
   * @param provider - The business answers; none: the requests are unknown.
   * @param host - The connection the handler answers on.
   * @param options - The connection's ID and the presence it reports to.
   */
  public constructor(
    provider: PicaMobileConversationsProvider | undefined,
    host: PicaMobilePlansHost,
    options: PicaMobileConversationsHandlerOptions,
  ) {
    this.provider = provider;
    this.host = host;
    this.options = options;
    this.uploads =
      provider === undefined
        ? null
        : new PicaMobileVoiceUploads(provider, host, options.connectionId);
  }

  /**
   * Starts sending the changes of the account's conversations; called once
   * after the authentication.
   */
  public start(): void {
    const { provider } = this;
    if (provider === undefined || this.isStopped || this.stopFollowing) return;
    this.stopFollowing = provider.follow((event) => this.receive(event));
    if (this.options.answers && !this.isOnRequest()) {
      this.isStreaming = true;
      this.sendSnapshots();
    }
  }

  /** Stops the events, drops unfinished uploads and closes the open conversation. */
  public stop(): void {
    this.isStopped = true;
    this.stopFollowing?.();
    this.stopFollowing = null;
    this.uploads?.stop();
    const session = this.host.session();
    if (session !== null)
      this.options.presence.set(
        session.userId,
        this.options.connectionId,
        null,
      );
  }

  /**
   * Handles one request of `conversations.v1`.
   * @param message - A request that passed every check of its payload.
   */
  public async handle(
    message: PicaMobileConversationClientMessage,
  ): Promise<void> {
    const { host, provider, uploads } = this;

    // A request queued behind a message that ended the connection is moot.
    if (!host.isOpen()) return;

    if (
      provider === undefined ||
      uploads === null ||
      (message.type === "conversation_stream_start" && !this.options.answers)
    ) {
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
      await (isVoiceMessage(message)
        ? uploads.handle(message, session)
        : this.answer(provider, message, session));
    } catch (error: unknown) {
      logCaughtError(COMPONENT, error);

      host.reportFailure(message.requestId, error);
    }
  }

  private async answer(
    provider: PicaMobileConversationsProvider,
    message: Exclude<
      PicaMobileConversationClientMessage,
      PicaMobileVoiceMessage
    >,
    session: PicaMobileSessionIdentity,
  ): Promise<void> {
    const outcome = await provider.answer(
      { session, originId: this.options.connectionId },
      message,
    );

    if (!this.host.isOpen()) return;

    if (outcome.kind === "sessionEnded") {
      this.host.endSession(message.requestId);
      return;
    }

    if (outcome.answer.type !== "conversation_error")
      this.notePresence(session, openedConversation(message));
    // The snapshots go first; the answer to the request ends them.
    if (
      message.type === "conversation_stream_start" &&
      outcome.answer.type !== "conversation_error"
    )
      this.requestStream(session);
    this.deliver(message.requestId, outcome);
  }

  /**
   * Starts the parts of live answers, the changed state of agents and the
   * changed question cards for a connection that asked; asking again changes
   * nothing.
   */
  private requestStream(session: PicaMobileSessionIdentity): void {
    this.isRequested = true;
    const { answers } = this.options;
    if (this.isStreaming || answers === undefined) return;
    this.isStreaming = true;
    this.writeSnapshots(answers, session);
  }

  private notePresence(
    session: PicaMobileSessionIdentity,
    conversationId: string | null | undefined,
  ): void {
    if (conversationId === undefined) return;
    this.options.presence.set(
      session.userId,
      this.options.connectionId,
      conversationId,
    );
  }

  private deliver(
    requestId: string,
    outcome: Extract<PicaMobileConversationOutcome, { kind: "answer" }>,
  ): void {
    const frame = this.fitFrame(requestId, outcome.answer);

    if (frame === null) {
      this.host.reject({
        code: PICA_MOBILE_ERROR_CODE.SERVER_UNAVAILABLE,
        message: "Pages cannot answer this conversation request.",
        requestId,
      });
      return;
    }

    this.host.acknowledge();
    this.host.send(frame);
  }

  /**
   * The frame of an answer within the size limit; a history page that is
   * too long loses its tool calls first, then its details, before it is refused.
   */
  private fitFrame(
    requestId: string,
    answer: PicaMobileConversationAnswer,
  ): string | null {
    const full = encodePicaMobileConversation(requestId, answer);
    if (full.length <= PICA_MOBILE_MAXIMUM_CHAT_FRAME_LENGTH) return full;
    if (answer.type !== "conversation_messages") return null;
    for (const level of ["tools", "details"] as const) {
      const lighter = encodePicaMobileConversation(
        requestId,
        lightenHistory(answer, level),
      );
      if (lighter.length <= PICA_MOBILE_MAXIMUM_CHAT_FRAME_LENGTH)
        return lighter;
    }
    return null;
  }

  /**
   * Sends the answers the account may read that are written now or ended a
   * short while ago, before any later part of them; a part a
   * snapshot already holds is told apart by its number.
   */
  private sendSnapshots(): void {
    const session = this.host.session();
    const { answers } = this.options;
    if (answers === undefined || session === null) return;
    this.host.enqueue(() => {
      if (this.isStopped || !this.host.isOpen()) return Promise.resolve();
      if (this.writeSnapshots(answers, session))
        this.sendFrame(
          encodePicaMobileConversation(null, {
            type: "conversation_event",
            payload: { type: "answer_sync_complete", data: {} },
          }),
        );
      return Promise.resolve();
    });
  }

  /** Writes a snapshot of every answer the account may read; tells whether all went out. */
  private writeSnapshots(
    answers: Pick<ConversationAnswerStream, "snapshots">,
    session: PicaMobileSessionIdentity,
  ): boolean {
    for (const snapshot of answers.snapshots(session.userId)) {
      const shown = this.isOnRequest() ? mobileSnapshot(snapshot) : snapshot;
      this.sequence.admit({ type: "answer_snapshot", data: shown });
      if (!this.sendFrame(snapshotFrame(shown))) return false;
    }
    return true;
  }

  /** Queues the event of a change for the account of this connection. */
  private receive(event: ConversationEvent): void {
    const session = this.host.session();
    if (
      this.isStopped ||
      session === null ||
      event.originId === this.options.connectionId ||
      !event.recipientIds.includes(session.userId)
    )
      return;
    // Only a connection that streams takes the parts of live answers, and
    // only one that asked takes the changes of question cards.
    if (event.kind === "answer" && !this.isStreaming) return;
    if (event.kind === "question" && !this.isRequested) return;
    this.host.enqueue(() => this.send(session, event));
    if (this.isRequested && event.kind === "typing")
      this.enqueueStatus(session, event.conversationId, event.recipientIds);
  }

  /** An agent that starts or ends an answer changes its state in the conversation. */
  private enqueueStatus(
    session: PicaMobileSessionIdentity,
    conversationId: string,
    recipientIds: readonly string[],
  ): void {
    this.host.enqueue(() =>
      this.send(session, {
        kind: "conversation",
        conversationId,
        recipientIds,
      }),
    );
  }

  private isOnRequest(): boolean {
    return this.options.streamMode === "on_request";
  }

  private async send(
    session: PicaMobileSessionIdentity,
    event: ConversationEvent,
  ): Promise<void> {
    const { provider } = this;
    if (provider === undefined || this.isStopped || !this.host.isOpen()) return;
    const payload = await provider.describe(session, event);
    if (this.isStopped || !this.host.isOpen() || payload === null) return;
    if (payload === "sessionEnded") {
      this.host.endSession(null);
      return;
    }
    const shown = this.isOnRequest() ? mobileLivePart(payload) : payload;
    if (shown === null || !this.sequence.admit(shown)) return;
    this.sendFrame(
      encodePicaMobileConversation(null, {
        type: "conversation_event",
        payload: shown,
      }),
    );
  }

  private sendFrame(frame: string): boolean {
    return (
      frame.length <= PICA_MOBILE_MAXIMUM_CHAT_FRAME_LENGTH &&
      this.host.isOpen() &&
      this.host.send(frame)
    );
  }
}
