import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AgentChatReplyWatch } from "./AgentChatReplyWatch";

import type { ConversationMessage } from "@/definition/Conversation";
import type { ConversationEvents } from "./ConversationEvents";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

type Listener = (event: unknown) => void;

function channel(): {
  events: Pick<ConversationEvents, "subscribe">;
  emit: Listener;
  stop: ReturnType<typeof vi.fn>;
} {
  let listener: Listener = () => undefined;
  const stop = vi.fn();
  return {
    events: doubleOf({
      subscribe: (next: Listener) => {
        listener = next;
        return stop;
      },
    }),
    emit: (event) => {
      listener(event);
    },
    stop,
  };
}

function messageEvent(
  clientMessageId: string,
  conversationId = "c1",
): { kind: "message"; message: ConversationMessage } {
  return {
    kind: "message",
    message: doubleOf<ConversationMessage>({ conversationId, clientMessageId }),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function limitOf(signal = new AbortController().signal): {
  milliseconds: number;
  signal: AbortSignal;
} {
  return { milliseconds: 1000, signal };
}

it("keeps a reply that arrives before the wait and ignores other events", async () => {
  const { events, emit } = channel();
  const watch = new AgentChatReplyWatch(events, "c1");

  emit({ kind: "other" });
  emit(messageEvent("reply-m1", "c2"));
  emit(messageEvent("plain"));
  emit(messageEvent("reply-m1"));
  const second = messageEvent("reply-m1");
  emit(second);

  const reply = await watch.next("m1", limitOf());
  expect(reply?.clientMessageId).toBe("reply-m1");
  expect(reply).not.toBe(second.message);
});

it("hands the reply to a waiting sender", async () => {
  const { events, emit } = channel();
  const watch = new AgentChatReplyWatch(events, "c1");
  const pending = watch.next("m1", limitOf());

  emit(messageEvent("reply-m1"));

  expect((await pending)?.clientMessageId).toBe("reply-m1");
});

it("answers null after the time limit", async () => {
  const { events } = channel();
  const watch = new AgentChatReplyWatch(events, "c1");
  const pending = watch.next("m1", limitOf());

  await vi.advanceTimersByTimeAsync(1000);

  expect(await pending).toBeNull();
});

it("answers null when the wait is aborted, also beforehand", async () => {
  const { events } = channel();
  const watch = new AgentChatReplyWatch(events, "c1");
  const abort = new AbortController();
  const pending = watch.next("m1", limitOf(abort.signal));

  abort.abort();

  expect(await pending).toBeNull();
  expect(await watch.next("m1", limitOf(abort.signal))).toBeNull();
});

it("stops listening and forgets everything on close", async () => {
  const { events, emit, stop } = channel();
  const watch = new AgentChatReplyWatch(events, "c1");
  emit(messageEvent("reply-m1"));

  watch.close();

  expect(stop).toHaveBeenCalled();
  const pending = watch.next("m1", limitOf());
  await vi.advanceTimersByTimeAsync(1000);
  expect(await pending).toBeNull();
});
