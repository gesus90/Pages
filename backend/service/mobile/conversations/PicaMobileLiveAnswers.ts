import { mobileToolCall, mobileToolCalls } from "./PicaMobileAnswerDetails";

import type {
  LiveAnswerEventPayload,
  LiveAnswerSnapshot,
} from "@/definition/ConversationLiveAnswer";
import type { PicaMobileConversationEventPayload } from "@/definition/PicaMobileConversations";

/**
 * The snapshot of an answer as Pica Mobile receives it: without thoughts and
 * with the name and status of each tool call only.
 * @param snapshot - Everything known of the answer.
 */
export function mobileSnapshot(
  snapshot: LiveAnswerSnapshot,
): LiveAnswerSnapshot {
  return {
    ...snapshot,
    thought: null,
    tools: mobileToolCalls(snapshot.tools),
  };
}

/**
 * The live part of an answer as Pica Mobile receives it.
 * @remarks
 * Thoughts never reach the app, and a tool call keeps its name and status
 * but not its input, result, summary and error.
 * @param payload - The event payload.
 * @returns The payload for the app; `null` for a part the app never gets.
 */
export function mobileLivePart(
  payload: PicaMobileConversationEventPayload,
): PicaMobileConversationEventPayload | null {
  switch (payload.type) {
    case "answer_thought":
      return null;
    case "answer_tool":
      return {
        ...payload,
        data: {
          ...payload.data,
          tool: mobileToolCall(payload.data.tool),
        },
      };
    case "answer_snapshot":
      return { ...payload, data: mobileSnapshot(payload.data) };
    case "message":
    case "message_updated":
    case "typing":
    case "read":
    case "conversation":
    case "answer_text":
    case "answer_steer":
    case "answer_end":
    case "answer_sync_complete":
      return payload;
  }
}

function numberedPart(
  payload: PicaMobileConversationEventPayload,
): LiveAnswerEventPayload | null {
  switch (payload.type) {
    case "answer_text":
    case "answer_thought":
    case "answer_tool":
    case "answer_steer":
    case "answer_end":
    case "answer_snapshot":
      return payload;
    case "message":
    case "message_updated":
    case "typing":
    case "read":
    case "conversation":
    case "answer_sync_complete":
      return null;
  }
}

/**
 * Tells which parts of live answers a connection has delivered, so a part it
 * received in a snapshot is never sent again as an event.
 * @remarks
 * Every part counts from 1 within its answer. A snapshot of a running answer
 * covers every part up to its number; a later event with a lower or equal
 * number is a duplicate. An ended answer needs no entry any more.
 */
export class PicaMobileLiveAnswerSequence {
  private readonly delivered = new Map<string, number>();

  /**
   * Notes a part and tells whether the connection still has to send it.
   * @param payload - A payload about to be sent; one that is no live part is always sent.
   * @returns `false` for a part the connection delivered already.
   */
  public admit(payload: PicaMobileConversationEventPayload): boolean {
    const part = numberedPart(payload);
    if (part === null) return true;
    const { answerId, seq } = part.data;
    const isEnded =
      part.type === "answer_end" ||
      (part.type === "answer_snapshot" && part.data.end !== null);
    const last = this.delivered.get(answerId);
    if (part.type !== "answer_snapshot" && last !== undefined && seq <= last)
      return false;
    if (isEnded) this.delivered.delete(answerId);
    else this.delivered.set(answerId, seq);
    return true;
  }
}
