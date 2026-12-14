import { logCaughtError } from "@/backend/logging/Logger";

import type { ConversationAgentReplies } from "@/backend/service/conversation/ConversationAgentReplies";
import type {
  ConversationAccounts,
  ConversationDirectory,
} from "@/backend/service/conversation/ConversationDirectory";
import type { AgentChatSessionService } from "@/backend/service/employee/AgentChatSessionService";
import type { AgentChatSessionState } from "@/definition/AgentChatSession";
import type {
  ConversationAgentStatus,
  ConversationParticipant,
  ConversationSummary,
} from "@/definition/Conversation";
import type {
  PicaMobileConversationAnswer,
  PicaMobileConversationEventPayload,
} from "@/definition/PicaMobileConversations";

const COMPONENT = "PicaMobileAgentStatus";

/** What the state of the agents of a conversation is read from. */
export interface PicaMobileAgentStatusSources {
  /** The accounts, which tell whether an agent is switched off. */
  readonly directory: Pick<ConversationDirectory, "read">;
  /** What each agent answers in a conversation now, as the web reads it. */
  readonly replies: Pick<ConversationAgentReplies, "workingJobs" | "queuedFor">;
  /** The chat sessions of the agents of a group, as the web head of the chat reads them. */
  readonly sessions: Pick<AgentChatSessionService, "groupBriefs">;
}

function statusOf(
  account: { readonly isActive: boolean } | undefined,
  isWorking: boolean,
): ConversationAgentStatus {
  if (account === undefined || !account.isActive) return "off";
  return isWorking ? "working" : "active";
}

/** The session state of each agent of a group; empty for a direct conversation. */
async function sessionStates(
  sources: PicaMobileAgentStatusSources,
  summary: ConversationSummary,
  working: ReadonlyMap<string, unknown>,
): Promise<ReadonlyMap<string, AgentChatSessionState>> {
  if (summary.kind !== "group") return new Map();
  const briefs = await sources.sessions.groupBriefs(summary.id, (agentId) => ({
    isWorking: working.has(agentId),
    waitingMessages: sources.replies.queuedFor(summary.id, agentId),
  }));
  return new Map(briefs.map((brief) => [brief.agentId, brief.state]));
}

function withMemberStatus(
  member: ConversationParticipant,
  facts: {
    readonly accounts: ConversationAccounts;
    readonly working: ReadonlyMap<string, unknown>;
    readonly sessions: ReadonlyMap<string, AgentChatSessionState>;
  },
): ConversationParticipant {
  if (member.kind !== "agent") return member;
  const sessionState = facts.sessions.get(member.id);
  return {
    ...member,
    status: statusOf(
      facts.accounts.find(member.id)?.user,
      facts.working.has(member.id),
    ),
    ...(sessionState === undefined ? {} : { sessionState }),
  };
}

async function withStatuses(
  sources: PicaMobileAgentStatusSources,
  summary: ConversationSummary,
): Promise<ConversationSummary> {
  if (!summary.members.some((member) => member.kind === "agent"))
    return summary;
  const working = sources.replies.workingJobs(summary.id);
  const accounts = await sources.directory.read();
  const sessions = await sessionStates(sources, summary, working);
  return {
    ...summary,
    members: summary.members.map((member) =>
      withMemberStatus(member, { accounts, working, sessions }),
    ),
  };
}

/**
 * Adds the state of its agents to a conversation: `active`, `working` or
 * `off` for each agent, and in a group the state of the agent's chat session.
 * @param sources - Where the states are read from, as the web reads them.
 * @param summary - The conversation as a member sees it.
 * @returns The conversation; unchanged when the states cannot be read, since
 * they only decorate it.
 */
export async function withAgentStatus(
  sources: PicaMobileAgentStatusSources,
  summary: ConversationSummary,
): Promise<ConversationSummary> {
  try {
    return await withStatuses(sources, summary);
  } catch (error: unknown) {
    logCaughtError(COMPONENT, error);
    return summary;
  }
}

/**
 * Adds the state of the agents to every conversation an answer shows.
 * @param sources - Where the states are read from.
 * @param answer - An answer of `conversations.v1`.
 */
export async function withAgentStatusInAnswer(
  sources: PicaMobileAgentStatusSources,
  answer: PicaMobileConversationAnswer,
): Promise<PicaMobileConversationAnswer> {
  if (answer.type === "conversations") {
    const items = await Promise.all(
      answer.payload.items.map((item) => withAgentStatus(sources, item)),
    );
    return { ...answer, payload: { ...answer.payload, items } };
  }
  if (
    answer.type === "conversation_event" &&
    answer.payload.type === "conversation"
  )
    return {
      ...answer,
      payload: {
        ...answer.payload,
        data: await withAgentStatus(sources, answer.payload.data),
      },
    };
  return answer;
}

/**
 * Adds the state of the agents to the conversation an event shows.
 * @param sources - Where the states are read from.
 * @param payload - The payload of an event.
 */
export async function withAgentStatusInEvent(
  sources: PicaMobileAgentStatusSources,
  payload: PicaMobileConversationEventPayload,
): Promise<PicaMobileConversationEventPayload> {
  if (payload.type !== "conversation") return payload;
  return { ...payload, data: await withAgentStatus(sources, payload.data) };
}
