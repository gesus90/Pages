import { describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import {
  withAgentStatus,
  withAgentStatusInAnswer,
  withAgentStatusInEvent,
} from "./PicaMobileAgentStatus";

import type { ConversationSummary } from "@/definition/Conversation";
import type {
  PicaMobileConversationAnswer,
  PicaMobileConversationEventPayload,
} from "@/definition/PicaMobileConversations";
import type { PicaMobileAgentStatusSources } from "./PicaMobileAgentStatus";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function stub<T>(value: unknown): T {
  return value as T;
}

const users: Record<string, { isActive: boolean }> = {
  busy: { isActive: true },
  idle: { isActive: true },
  off: { isActive: false },
};

function summary(kind: "direct" | "group"): ConversationSummary {
  return stub<ConversationSummary>({
    id: "c1",
    kind,
    members: [
      { id: "me", kind: "person" },
      { id: "busy", kind: "agent" },
      { id: "idle", kind: "agent" },
      { id: "off", kind: "agent" },
      { id: "gone", kind: "agent" },
    ],
  });
}

function sources(): {
  readonly given: PicaMobileAgentStatusSources;
  readonly read: ReturnType<typeof vi.fn>;
  readonly groupBriefs: ReturnType<typeof vi.fn>;
} {
  const read = vi.fn(async () => ({
    find: (id: string) =>
      users[id] === undefined ? undefined : { user: users[id] },
  }));
  const groupBriefs = vi.fn(
    async (
      conversationId: string,
      facts: (agentId: string) => {
        isWorking: boolean;
        waitingMessages: number;
      },
    ) => [
      {
        agentId: "busy",
        state: facts("busy").isWorking ? "working" : "ready",
      },
      { agentId: "idle", state: `waiting-${facts("idle").waitingMessages}` },
    ],
  );
  const given = stub<PicaMobileAgentStatusSources>({
    directory: { read },
    replies: {
      workingJobs: () => new Map([["busy", {}]]),
      queuedFor: () => 2,
    },
    sessions: { groupBriefs },
  });
  return { given, read, groupBriefs };
}

describe("withAgentStatus", () => {
  it("adds the state and session of each agent of a group", async () => {
    const shown = await withAgentStatus(sources().given, summary("group"));

    expect(shown.members).toEqual([
      { id: "me", kind: "person" },
      {
        id: "busy",
        kind: "agent",
        status: "working",
        sessionState: "working",
      },
      {
        id: "idle",
        kind: "agent",
        status: "active",
        sessionState: "waiting-2",
      },
      { id: "off", kind: "agent", status: "off" },
      { id: "gone", kind: "agent", status: "off" },
    ]);
  });

  it("reads no sessions for a direct conversation", async () => {
    const held = sources();

    const shown = await withAgentStatus(held.given, summary("direct"));

    expect(held.groupBriefs).not.toHaveBeenCalled();
    expect(shown.members[1]).not.toHaveProperty("sessionState");
  });

  it("reads nothing for a conversation without agents", async () => {
    const held = sources();
    const people = { ...summary("direct"), members: [] };

    expect(await withAgentStatus(held.given, people)).toBe(people);
    expect(held.read).not.toHaveBeenCalled();
  });

  it("keeps the conversation when the states cannot be read", async () => {
    const held = sources();
    held.read.mockRejectedValue(new Error("down"));
    const given = summary("group");

    expect(await withAgentStatus(held.given, given)).toBe(given);
    expect(logCaughtError).toHaveBeenCalledWith(
      "PicaMobileAgentStatus",
      expect.any(Error),
    );
  });
});

describe("withAgentStatus in answers and events", () => {
  const listed = {
    type: "conversations",
    payload: { items: [summary("direct")], nextCursor: null },
  };
  const changed = { type: "conversation", data: summary("direct") };

  it("decorates every listed and changed conversation", async () => {
    const { given } = sources();

    const list = await withAgentStatusInAnswer(
      given,
      stub<PicaMobileConversationAnswer>(listed),
    );
    const single = await withAgentStatusInAnswer(
      given,
      stub<PicaMobileConversationAnswer>({
        type: "conversation_event",
        payload: changed,
      }),
    );
    const event = await withAgentStatusInEvent(
      given,
      stub<PicaMobileConversationEventPayload>(changed),
    );

    for (const shown of [list, single, event])
      expect(JSON.stringify(shown)).toContain('"status":"working"');
  });

  it("leaves other answers and events alone", async () => {
    const { given, read } = sources();
    const answer = stub<PicaMobileConversationAnswer>({
      type: "conversation_event",
      payload: { type: "read", data: {} },
    });
    const error = stub<PicaMobileConversationAnswer>({
      type: "conversation_error",
      payload: {},
    });
    const event = stub<PicaMobileConversationEventPayload>({
      type: "typing",
      data: {},
    });

    expect(await withAgentStatusInAnswer(given, answer)).toBe(answer);
    expect(await withAgentStatusInAnswer(given, error)).toBe(error);
    expect(await withAgentStatusInEvent(given, event)).toBe(event);
    expect(read).not.toHaveBeenCalled();
  });
});
