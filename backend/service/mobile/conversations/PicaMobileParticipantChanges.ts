import type {
  ConversationMessage,
  ConversationParticipant,
  ConversationSummary,
} from "@/definition/Conversation";
import type {
  PicaMobileConversationAnswer,
  PicaMobileConversationEventPayload,
} from "@/definition/PicaMobileConversations";

/** Changes one member or sender as an answer shows it. */
export type ParticipantChange = (
  participant: ConversationParticipant,
) => ConversationParticipant;

/**
 * Adds the version of the current profile image to a member or sender.
 * @param participant - The member or sender an answer shows.
 * @param versions - The current image version by account.
 */
export function withAvatarVersion(
  participant: ConversationParticipant,
  versions: ReadonlyMap<string, string>,
): ConversationParticipant {
  const avatarVersion = versions.get(participant.id);
  return avatarVersion === undefined
    ? participant
    : { ...participant, avatarVersion };
}

function changeMessage(
  message: ConversationMessage,
  change: ParticipantChange,
): ConversationMessage {
  return { ...message, sender: change(message.sender) };
}

function changeSummary(
  summary: ConversationSummary,
  change: ParticipantChange,
): ConversationSummary {
  return {
    ...summary,
    members: summary.members.map(change),
    lastMessage:
      summary.lastMessage === null
        ? null
        : changeMessage(summary.lastMessage, change),
  };
}

/**
 * Applies a change to every member and sender an event shows.
 * @param payload - The payload of an event.
 * @param change - The change of one member or sender.
 */
export function changeEventParticipants(
  payload: PicaMobileConversationEventPayload,
  change: ParticipantChange,
): PicaMobileConversationEventPayload {
  if (payload.type === "message" || payload.type === "message_updated")
    return { ...payload, data: changeMessage(payload.data, change) };
  if (payload.type === "conversation")
    return { ...payload, data: changeSummary(payload.data, change) };
  return payload;
}

/**
 * Applies a change to every member and sender an answer shows.
 * @param conversationAnswer - An answer of `conversations.v1`.
 * @param change - The change of one member or sender.
 */
export function changeAnswerParticipants(
  conversationAnswer: PicaMobileConversationAnswer,
  change: ParticipantChange,
): PicaMobileConversationAnswer {
  switch (conversationAnswer.type) {
    case "conversations": {
      const { payload } = conversationAnswer;
      const items = payload.items.map((item) => changeSummary(item, change));
      return { ...conversationAnswer, payload: { ...payload, items } };
    }
    case "conversation_messages": {
      const { payload } = conversationAnswer;
      const messages = payload.messages.map((message) =>
        changeMessage(message, change),
      );
      return { ...conversationAnswer, payload: { ...payload, messages } };
    }
    case "conversation_event":
      return {
        ...conversationAnswer,
        payload: changeEventParticipants(conversationAnswer.payload, change),
      };
    case "conversation_participant_list": {
      const { payload } = conversationAnswer;
      const people = payload.people.map((person) => ({
        ...person,
        ...change(person),
      }));
      const agents = payload.agents.map((agent) => ({
        ...agent,
        ...change(agent),
      }));
      return { ...conversationAnswer, payload: { ...payload, people, agents } };
    }
    case "conversation_avatar":
    case "conversation_retried":
    case "conversation_question":
    case "conversation_stopped":
    case "conversation_mention_directory":
    case "conversation_error":
      return conversationAnswer;
  }
}
