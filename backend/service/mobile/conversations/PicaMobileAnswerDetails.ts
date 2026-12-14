import { ConversationError } from "@/backend/error/ConversationError";

import type { AgentChatQuestionService } from "@/backend/service/conversation/AgentChatQuestionService";
import type { ConversationReader } from "@/backend/service/conversation/ConversationReader";
import type { AgentQuestionView } from "@/definition/AgentChatQuestion";
import type {
  ConversationHistoryPage,
  ConversationMessage,
} from "@/definition/Conversation";
import type {
  LiveAnswerTool,
  StoredAgentAnswer,
} from "@/definition/ConversationLiveAnswer";
import type { PicaMobileConversationAnswer } from "@/definition/PicaMobileConversations";
import type { User } from "@/definition/User";

/** Most tool calls of one answer Pica Mobile lists; later calls are left out. */
export const PICA_MOBILE_MAXIMUM_ANSWER_TOOLS = 100;

/** Longest name or call ID of a tool call, in UTF-16 code units. */
const MAXIMUM_TOOL_TEXT_LENGTH = 100;

/** What the details of answers are read from. */
export interface PicaMobileAnswerSources {
  readonly reader: Pick<ConversationReader, "agentAnswer" | "message">;
  readonly questions: Pick<AgentChatQuestionService, "views">;
}

/** How much of the details of answers a history page keeps. */
export type PicaMobileDetailLevel = "tools" | "details";

/**
 * The call of a tool as Pica Mobile sees it: its name, status and times,
 * never what the tool was given or returned.
 * @param tool - The call as the web history knows it.
 * @returns The call without input, result, summary and error.
 */
export function mobileToolCall(tool: LiveAnswerTool): LiveAnswerTool {
  return {
    callId: tool.callId.slice(0, MAXIMUM_TOOL_TEXT_LENGTH),
    name: tool.name.slice(0, MAXIMUM_TOOL_TEXT_LENGTH),
    status: tool.status,
    ...(tool.isNative === true ? { isNative: true } : {}),
    startedAt: tool.startedAt,
    ...(tool.endedAt === undefined ? {} : { endedAt: tool.endedAt }),
  };
}

/**
 * The tool calls of an answer as Pica Mobile sees them, the first
 * {@link PICA_MOBILE_MAXIMUM_ANSWER_TOOLS} in the order they ran.
 * @param tools - The calls of an answer.
 */
export function mobileToolCalls(
  tools: readonly LiveAnswerTool[],
): LiveAnswerTool[] {
  return tools.slice(0, PICA_MOBILE_MAXIMUM_ANSWER_TOOLS).map(mobileToolCall);
}

/**
 * The measurement an answer carries for Pica Mobile: the total duration and
 * the name and status of each tool call.
 * @param answer - The stored details of the web history.
 */
export function mobileAgentAnswer(
  answer: StoredAgentAnswer,
): StoredAgentAnswer {
  return {
    answerId: answer.answerId,
    durationMs: answer.durationMs,
    tools: mobileToolCalls(answer.tools),
  };
}

function lightenMessage(
  message: ConversationMessage,
  level: PicaMobileDetailLevel,
): ConversationMessage {
  const { agentAnswer, question, ...plain } = message;
  if (level === "details") return plain;
  return {
    ...plain,
    ...(agentAnswer ? { agentAnswer: { ...agentAnswer, tools: [] } } : {}),
    ...(question ? { question } : {}),
  };
}

function withDetails(
  message: ConversationMessage,
  details: {
    readonly agentAnswer: StoredAgentAnswer | null | undefined;
    readonly question: AgentQuestionView | undefined;
  },
): ConversationMessage {
  const { agentAnswer, question } = details;
  return {
    ...lightenMessage(message, "details"),
    ...(agentAnswer ? { agentAnswer: mobileAgentAnswer(agentAnswer) } : {}),
    ...(question ? { question } : {}),
  };
}

/**
 * Whether a message can carry the details of an answer or a question: it is
 * the message of an agent and no hint of Pages.
 * @param message - A stored message.
 */
export function isAgentContentMessage(message: ConversationMessage): boolean {
  return message.sender.kind === "agent" && message.notice === undefined;
}

/**
 * Adds the measurement and the question cards to the messages of a history
 * page; the stored input and result of the tool calls stay behind.
 * @param sources - Where the cards are read from.
 * @param user - The account the cards are built for.
 * @param page - A page read with the stored answer details.
 */
export async function describeHistoryPage(
  sources: Pick<PicaMobileAnswerSources, "questions">,
  user: User,
  page: ConversationHistoryPage,
): Promise<ConversationHistoryPage> {
  const cards = await sources.questions.views(
    user,
    page.messages.filter(isAgentContentMessage).map((message) => message.id),
  );
  return {
    ...page,
    messages: page.messages.map((message) =>
      isAgentContentMessage(message)
        ? withDetails(message, {
            agentAnswer: message.agentAnswer,
            question: cards.get(message.id),
          })
        : lightenMessage(message, "details"),
    ),
  };
}

/**
 * Adds the measurement and the question card to the message of a change
 * event when an agent wrote it.
 * @param sources - Where the answer details and the card are read from.
 * @param user - The account that receives the event.
 * @param message - The message of the event.
 * @returns The message; unchanged when its details cannot be read for the
 * account.
 */
export async function describeMessageChange(
  sources: PicaMobileAnswerSources,
  user: User,
  message: ConversationMessage,
): Promise<ConversationMessage> {
  if (!isAgentContentMessage(message)) return message;
  try {
    const [agentAnswer, cards] = await Promise.all([
      message.agentAnswer
        ? Promise.resolve(message.agentAnswer)
        : sources.reader.agentAnswer(user, message.conversationId, message.id),
      sources.questions.views(user, [message.id]),
    ]);
    return withDetails(message, {
      agentAnswer,
      question: cards.get(message.id),
    });
  } catch (error: unknown) {
    if (error instanceof ConversationError) return message;
    throw error;
  }
}

/**
 * Reads the message whose question card changed, with that card.
 * @param sources - Where the message and the card are read from.
 * @param user - The account that receives the change.
 * @param messageId - The message that carries the card.
 * @throws {ConversationError} `not_found` for a message the account no longer reads.
 */
export async function describeQuestionChange(
  sources: PicaMobileAnswerSources,
  user: User,
  messageId: string,
): Promise<ConversationMessage> {
  const message = await sources.reader.message(user, messageId, {
    withAgentAnswers: true,
  });
  return describeMessageChange(sources, user, message);
}

/**
 * The same history with fewer details, for a page whose frame is too long:
 * `tools` drops the tool calls of every answer, `details` also the
 * measurement and the question cards.
 * @param answer - An answer of `conversations.v1`.
 * @param level - How much to drop.
 * @returns The answer; unchanged unless it is a history page.
 */
export function lightenHistory(
  answer: PicaMobileConversationAnswer,
  level: PicaMobileDetailLevel,
): PicaMobileConversationAnswer {
  if (answer.type !== "conversation_messages") return answer;
  return {
    ...answer,
    payload: {
      ...answer.payload,
      messages: answer.payload.messages.map((message) =>
        lightenMessage(message, level),
      ),
    },
  };
}
