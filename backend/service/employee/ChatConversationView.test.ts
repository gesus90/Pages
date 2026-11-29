import { expect, it } from "vitest";

import {
  agentWrittenConversations,
  conversationVoiceUrl,
  isAgentWritten,
  isShownWithAgentChat,
  sharedGroup,
  splitConversations,
  toVirtualMessage,
} from "./ChatConversationView";

import type { ConversationView } from "@/backend/service/conversation/ConversationReader";
import type { ConversationMessage } from "@/definition/Conversation";
import type { User } from "@/definition/User";

const person = { id: "me" } as unknown as User;

function message(overrides: Record<string, unknown> = {}): ConversationMessage {
  return {
    id: "m1",
    sender: { id: "other", name: "Other", kind: "human", color: "red" },
    text: "hi",
    createdAt: "2026-01-01T00:00:00Z",
    mentions: [],
    attachments: [],
    links: [],
    clientMessageId: "plain",
    ...overrides,
  } as unknown as ConversationMessage;
}

function view(
  kind: string,
  members: { id: string; kind: string }[],
  messages: ConversationMessage[] = [],
): ConversationView {
  return {
    summary: {
      id: `v-${kind}-${members.map((member) => member.id).join("")}`,
      kind,
      name: "N",
      members,
      unreadCount: 2,
      isMuted: true,
      lastActivityAt: "t",
    },
    messages,
  } as unknown as ConversationView;
}

it("builds the voice URL", () => {
  expect(conversationVoiceUrl("a/b")).toBe("/chat/voice/a%2Fb");
});

it("maps a plain foreign message", () => {
  const result = toVirtualMessage(message(), person);

  expect(result).toMatchObject({
    id: "m1",
    authorId: "other",
    content: "hi",
    author: { name: "Other", kind: "human", color: "red" },
  });
  for (const key of [
    "notice",
    "decision",
    "deliveries",
    "attachments",
    "links",
    "references",
    "canDelete",
    "isFromPreview",
    "isInterim",
    "voice",
  ])
    expect(result).not.toHaveProperty(key);
});

it("maps an own message with every optional part", () => {
  const result = toVirtualMessage(
    message({
      sender: { id: "me", name: "Me", kind: "human", color: "blue" },
      decision: { d: 1 },
      deliveries: [{ x: 1 }],
      attachments: [{ a: 1 }],
      links: [{ l: 1 }],
      references: [{ r: 1 }],
      clientMessageId: "preview-1",
      voice: { durationMs: 5, transcriptionState: "done" },
    }),
    person,
  );

  expect(result).toMatchObject({
    authorId: null,
    decision: { d: 1 },
    deliveries: [{ x: 1 }],
    attachments: [{ a: 1 }],
    links: [{ l: 1 }],
    references: [{ r: 1 }],
    canDelete: true,
    isFromPreview: true,
    voice: {
      url: "/chat/voice/m1",
      durationMs: 5,
      transcriptionState: "done",
    },
  });
});

it("marks notices and interim messages and gives notices no delete", () => {
  const notice = toVirtualMessage(
    message({
      sender: { id: "me", name: "Me", kind: "human", color: "blue" },
      notice: "session_event",
      references: [],
      clientMessageId: "agent-interim-1",
    }),
    person,
  );

  expect(notice).toMatchObject({ notice: "session_event", isInterim: true });
  expect(notice).not.toHaveProperty("canDelete");
  expect(notice).not.toHaveProperty("deliveries");
  expect(notice).not.toHaveProperty("references");
});

it("does not hand deliveries of a foreign message to the page", () => {
  const result = toVirtualMessage(message({ deliveries: [{ x: 1 }] }), person);

  expect(result).not.toHaveProperty("deliveries");
});

it("splits conversations into direct and group views", () => {
  const human = view("direct", [
    { id: "me", kind: "human" },
    { id: "h", kind: "human" },
  ]);
  const agent = view("direct", [
    { id: "me", kind: "human" },
    { id: "ag", kind: "agent" },
  ]);
  const alone = view("direct", [{ id: "me", kind: "human" }]);
  const group = view("group", []);

  const result = splitConversations([human, agent, alone, group], person);

  expect([...result.direct.keys()]).toEqual(["h"]);
  expect(result.groups.get(group.summary.id)).toBe(group);
});

it("finds direct conversations with agent-written messages", () => {
  const written = view(
    "direct",
    [
      { id: "me", kind: "human" },
      { id: "ag", kind: "agent" },
    ],
    [message({ sender: { id: "ag" }, clientMessageId: "agent-send-1" })],
  );
  const silent = view(
    "direct",
    [
      { id: "me", kind: "human" },
      { id: "ag2", kind: "agent" },
    ],
    [message()],
  );
  const human = view("direct", [
    { id: "me", kind: "human" },
    { id: "h", kind: "human" },
  ]);
  const group = view("group", []);
  const alone = view("direct", [{ id: "me", kind: "human" }]);

  const result = agentWrittenConversations(
    [written, silent, human, group, alone],
    person,
  );

  expect([...result.keys()]).toEqual(["ag"]);
});

it("decides what joins the agent chat", () => {
  expect(isShownWithAgentChat(message({ notice: "session_event" }), "ag")).toBe(
    true,
  );
  expect(
    isAgentWritten(
      message({ sender: { id: "ag" }, clientMessageId: "agent-question-1" }),
      "ag",
    ),
  ).toBe(true);
  expect(
    isAgentWritten(
      message({ sender: { id: "ag" }, clientMessageId: "other" }),
      "ag",
    ),
  ).toBe(false);
  expect(
    isAgentWritten(
      message({ sender: { id: "x" }, clientMessageId: "agent-send-1" }),
      "ag",
    ),
  ).toBe(false);
});

it("lists a shared group without the person", () => {
  const group = view("group", [
    { id: "me", kind: "human" },
    { id: "x", kind: "human" },
  ]);

  expect(sharedGroup(group, person)).toEqual({
    id: group.summary.id,
    name: "N",
    description: "",
    memberIds: ["x"],
    unreadCount: 2,
    isMuted: true,
    lastActivityAt: "t",
  });
});
