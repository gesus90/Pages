import { expect, it } from "vitest";

import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";

import {
  chatKey,
  chatModelKey,
  isChatPurpose,
  isSessionBusy,
  keptSessionOf,
  readMessage,
} from "./AgentEmployeeSessionTypes";

import type { AgentJobRequest } from "./AgentEmployeeSessionTypes";

function request(overrides: Record<string, unknown>): AgentJobRequest {
  return {
    agent: { id: "agent", displayName: "Agent Smith" },
    employee: { revision: 7 },
    person: { id: "person", displayName: "Paula" },
    purpose: "chat",
    text: "hi",
    clientMessageId: null,
    ...overrides,
  } as unknown as AgentJobRequest;
}

it("builds the key of a direct chat", () => {
  expect(chatKey("a", "p")).toBe("a:p");
});

it("keeps a session for chats and conversations only", () => {
  expect(keptSessionOf(request({ purpose: "learning" }))).toBeUndefined();
  expect(keptSessionOf(request({}))).toEqual({
    conversation: "Chat mit Paula",
    revision: 7,
  });
  expect(keptSessionOf(request({ person: null }))).toEqual({
    conversation: "Agent Smith",
    revision: 7,
  });
  expect(
    keptSessionOf(
      request({ purpose: "conversation", conversationLabel: "Team" }),
    ),
  ).toEqual({ conversation: "Team", revision: 7 });
});

it("names the chat whose model choice a round follows", () => {
  expect(chatModelKey(request({}))).toEqual({
    agentId: "agent",
    chatKind: "direct",
    chatId: "person",
  });
  expect(
    chatModelKey(request({ purpose: "conversation", conversationId: "c" })),
  ).toEqual({ agentId: "agent", chatKind: "group", chatId: "c" });
  expect(chatModelKey(request({ purpose: "conversation" }))).toBeNull();
  expect(chatModelKey(request({ person: null }))).toBeNull();
});

it("tells chats from runs of the agent's own", () => {
  expect(isChatPurpose("chat")).toBe(true);
  expect(isChatPurpose("conversation")).toBe(true);
  expect(isChatPurpose("learning")).toBe(false);
});

it("recognizes a busy session", () => {
  expect(isSessionBusy(new AgentExecutionError("requestBusy"))).toBe(true);
  expect(isSessionBusy(new AgentExecutionError("invalidInput"))).toBe(false);
  expect(isSessionBusy(new Error("requestBusy"))).toBe(false);
});

it("reads a checked message", () => {
  expect(
    readMessage({
      agentId: "agent-1",
      text: "  hello  ",
      attachmentIds: ["f1"],
      clientMessageId: "client-1",
      delivery: "steer",
    }),
  ).toEqual({
    agentId: "agent-1",
    text: "hello",
    attachmentIds: ["f1"],
    clientMessageId: "client-1",
    delivery: "steer",
  });
});

it("defaults the optional fields of a message", () => {
  expect(
    readMessage({ agentId: "a", text: "x", clientMessageId: "bad id!" }),
  ).toEqual({
    agentId: "a",
    text: "x",
    attachmentIds: [],
    clientMessageId: null,
  });
  expect(
    readMessage({ agentId: "a", text: "x", delivery: "after" }).delivery,
  ).toBe("after");
  expect(
    readMessage({ agentId: "a", text: "x", delivery: "other" }),
  ).not.toHaveProperty("delivery");
});

it("accepts a message of files alone", () => {
  expect(
    readMessage({ agentId: "a", text: " ", attachmentIds: ["f"] }).text,
  ).toBe("");
});

it.each([
  ["not an object", null],
  ["no agent", { text: "x" }],
  ["a bad agent", { agentId: "no good", text: "x" }],
  ["a non-text message", { agentId: "a", text: 5 }],
  [
    "an attachment list that is no array",
    { agentId: "a", text: "x", attachmentIds: "f" },
  ],
  [
    "too many attachments",
    {
      agentId: "a",
      text: "x",
      attachmentIds: Array.from({ length: 11 }, () => "f"),
    },
  ],
  ["a bad attachment", { agentId: "a", text: "x", attachmentIds: [1] }],
  [
    "an attachment with a bad ID",
    { agentId: "a", text: "x", attachmentIds: ["a b"] },
  ],
  ["an empty message", { agentId: "a", text: "  " }],
  ["a too long message", { agentId: "a", text: "x".repeat(20_001) }],
  [
    "a credential",
    {
      agentId: "a",
      text: "key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789",
    },
  ],
])("refuses a message with %s", (name, input) => {
  expect(() => readMessage(input), name).toThrow(
    expect.objectContaining({ code: "invalidInput" }),
  );
});
