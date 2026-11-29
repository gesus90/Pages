import { afterEach, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import {
  ConversationEvents,
  sharedConversationEvents,
} from "./ConversationEvents";

import type { ConversationEvent } from "./ConversationEvents";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const event: ConversationEvent = {
  kind: "conversation",
  conversationId: "c1",
  recipientIds: ["u1"],
};

afterEach(() => {
  globalThis.pagesConversationEvents = undefined;
  vi.clearAllMocks();
});

it("tells every listener and stops after unsubscribing", () => {
  const events = new ConversationEvents();
  const first = vi.fn();
  const second = vi.fn();
  const unsubscribe = events.subscribe(first);
  events.subscribe(second);

  events.publish(event);
  unsubscribe();
  events.publish(event);

  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(2);
});

it("logs a failing listener and still informs the others", () => {
  const events = new ConversationEvents();
  const failure = new Error("boom");
  const later = vi.fn();
  events.subscribe(() => {
    throw failure;
  });
  events.subscribe(later);

  events.publish(event);

  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationEvents",
    failure,
    "error",
  );
  expect(later).toHaveBeenCalledWith(event);
});

it("shares one channel of the process", () => {
  const channel = sharedConversationEvents();

  expect(sharedConversationEvents()).toBe(channel);
  expect(globalThis.pagesConversationEvents).toBe(channel);
});
