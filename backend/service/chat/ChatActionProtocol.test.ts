import { expect, it, vi } from "vitest";

import { CHAT_ACTION_FENCE, readChatModelReply } from "./ChatActionProtocol";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function fenced(body: string): string {
  return `intro\n\`\`\`${CHAT_ACTION_FENCE}\n${body}\n\`\`\``;
}

it("returns a trimmed answer without an action block", () => {
  expect(readChatModelReply("  hello  ")).toEqual({
    kind: "answer",
    text: "hello",
  });
});

it("reads an action with parameters", () => {
  expect(
    readChatModelReply(fenced('{"operation":"a.b","parameters":{"x":1}}')),
  ).toEqual({ kind: "action", operation: "a.b", parameters: { x: 1 } });
});

it("defaults missing parameters to an empty object", () => {
  expect(readChatModelReply(fenced('{"operation":"a.b"}'))).toEqual({
    kind: "action",
    operation: "a.b",
    parameters: {},
  });
});

it("marks malformed JSON as invalid", () => {
  expect(readChatModelReply(fenced("{nope"))).toEqual({ kind: "invalid" });
});

it.each([
  '{"parameters":{}}',
  '{"operation":"a","parameters":"text"}',
  '{"operation":"a","parameters":[1]}',
])("marks %s as invalid", (body) => {
  expect(readChatModelReply(fenced(body))).toEqual({ kind: "invalid" });
});

it("treats null parameters like missing ones", () => {
  expect(
    readChatModelReply(fenced('{"operation":"a","parameters":null}')),
  ).toEqual({ kind: "action", operation: "a", parameters: {} });
});
