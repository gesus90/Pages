import {
  conversationAliasAgentCount,
  conversationMentionAgents,
  CONVERSATION_ALL_ALIASES,
} from "@/definition/ConversationMention";

import type { ConversationDirectory } from "@/backend/service/conversation/ConversationDirectory";
import type { ConversationReader } from "@/backend/service/conversation/ConversationReader";
import type { PicaMobileConversationMentionsPayload } from "@/definition/PicaMobileConversations";
import type { User } from "@/definition/User";

/** What the mention directory of a conversation is read from. */
export interface PicaMobileMentionSources {
  /** Reads the conversation and refuses an account that is no member of it. */
  readonly reader: Pick<ConversationReader, "summary">;
  /** The accounts and the aliases visible to each account. */
  readonly directory: Pick<ConversationDirectory, "read">;
}

/**
 * Reads the mention directory of the account for one conversation, as the
 * web chat page receives it, with the agents each entry reaches there.
 * @param sources - Where the conversation and the accounts are read from.
 * @param user - The signed-in account.
 * @param conversationId - The conversation the account writes in.
 * @returns The members inside and outside the conversation, the visible
 * aliases and the reserved collectives with their agent counts.
 * @throws {ConversationError} `not_found` for a conversation of which the
 * account is no member.
 * @remarks
 * The rights filter is the one of the web: the directory of
 * `ConversationAccounts.mentionsFor`, and the agent counts of the web picker.
 */
export async function readPicaMobileMentionDirectory(
  sources: PicaMobileMentionSources,
  user: User,
  conversationId: string,
): Promise<PicaMobileConversationMentionsPayload> {
  const summary = await sources.reader.summary(user, conversationId);
  const directory = (await sources.directory.read()).mentionsFor(user.id);
  const memberIds = summary.members.map((member) => member.id);
  const agents = conversationMentionAgents(directory, memberIds);
  return {
    conversationId,
    selfId: directory.selfId,
    collective: { names: CONVERSATION_ALL_ALIASES, agentCount: agents.length },
    aliases: directory.aliases.map((alias) => ({
      ...alias,
      agentCount: conversationAliasAgentCount(alias, agents),
    })),
    members: directory.members.map((member) => ({
      id: member.id,
      name: member.name,
      username: member.username,
      kind: member.kind,
      role: member.role,
      color: member.color ?? null,
      isInConversation: memberIds.includes(member.id),
    })),
  };
}
