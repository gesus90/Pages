import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";
import { CONVERSATION_SUMMARY_LIMITS } from "@/definition/ConversationObserver";

import { ConversationGroupSummaryScheduler } from "./ConversationGroupSummaryScheduler";

import type { Mock } from "vitest";
import type { ConversationMessage } from "@/definition/Conversation";
import type { ConversationEvent } from "./ConversationEvents";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: vi.fn(
    async (origin: string, work: () => Promise<unknown>) => work(),
  ),
}));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const updatedMessage: ConversationEvent = {
  kind: "message_updated",
  message: doubleOf<ConversationMessage>({}),
  recipientIds: [],
};

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

type Listener = (event: ConversationEvent) => void;

interface Harness {
  readonly scheduler: ConversationGroupSummaryScheduler;
  readonly summaries: {
    readonly runDue: Mock<() => Promise<void>>;
    readonly invalidateChanged: Mock<() => Promise<void>>;
  };
  readonly unsubscribe: Mock<() => void>;
  readonly emit: (event: ConversationEvent) => void;
}

function setup(
  overrides: {
    runDue?: () => Promise<void>;
    invalidateChanged?: () => Promise<void>;
  } = {},
): Harness {
  const unsubscribe = vi.fn();
  let listener: Listener = () => undefined;
  const summaries = {
    runDue: vi.fn(overrides.runDue ?? (async () => undefined)),
    invalidateChanged: vi.fn(
      overrides.invalidateChanged ?? (async () => undefined),
    ),
  };
  const events = {
    subscribe: vi.fn((next: Listener) => {
      listener = next;
      return unsubscribe;
    }),
  };
  const scheduler = new ConversationGroupSummaryScheduler(summaries, events);
  return {
    scheduler,
    summaries,
    unsubscribe,
    emit: (event: ConversationEvent) => listener(event),
  };
}

it("ticks on the interval and starts only once", async () => {
  const { scheduler, summaries } = setup();

  scheduler.start();
  scheduler.start();
  await vi.advanceTimersByTimeAsync(
    CONVERSATION_SUMMARY_LIMITS.intervalMilliseconds,
  );

  expect(summaries.runDue).toHaveBeenCalledTimes(1);
  await scheduler.shutdown();
});

it("does not start a tick while one runs", async () => {
  let finish: () => void = () => undefined;
  const { scheduler, summaries } = setup({
    runDue: () => new Promise<void>((resolve) => (finish = resolve)),
  });

  const first = scheduler.runDue();
  const second = scheduler.runDue();
  await vi.advanceTimersByTimeAsync(0);
  finish();
  await Promise.all([first, second]);
  const third = scheduler.runDue();
  finish();
  await third;

  expect(summaries.runDue).toHaveBeenCalledTimes(2);
});

it("logs a failed tick", async () => {
  const failure = new Error("tick");
  const { scheduler } = setup({
    runDue: async () => {
      throw failure;
    },
  });

  await scheduler.runDue();

  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationGroupSummaryScheduler",
    failure,
  );
});

it("checks the summaries when a message changed", async () => {
  const { scheduler, summaries, emit } = setup();
  scheduler.start();

  emit({ kind: "conversation", conversationId: "c", recipientIds: [] });
  expect(summaries.invalidateChanged).not.toHaveBeenCalled();
  emit({
    kind: "read",
    conversationId: "c",
    upToMessageId: "m",
    recipientIds: [],
  });
  expect(summaries.invalidateChanged).not.toHaveBeenCalled();

  emit({
    kind: "typing",
    conversationId: "c",
    participantId: "p",
    isTyping: true,
    recipientIds: [],
  });
  expect(summaries.invalidateChanged).not.toHaveBeenCalled();
  emit(updatedMessage);
  await vi.advanceTimersByTimeAsync(0);
  expect(summaries.invalidateChanged).toHaveBeenCalledTimes(1);
  await scheduler.shutdown();
});

it("logs a failing check of changed messages", async () => {
  const failure = new Error("check");
  const { scheduler, emit } = setup({
    invalidateChanged: async () => {
      throw failure;
    },
  });
  scheduler.start();

  emit(updatedMessage);
  await vi.advanceTimersByTimeAsync(0);

  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationGroupSummaryScheduler",
    failure,
  );
  await scheduler.shutdown();
});

it("stops the timer, unsubscribes and waits for a running tick", async () => {
  let finish: () => void = () => undefined;
  const { scheduler, summaries, unsubscribe } = setup({
    runDue: () => new Promise<void>((resolve) => (finish = resolve)),
  });
  scheduler.start();
  const running = scheduler.runDue();

  let isDone = false;
  const stopped = scheduler.shutdown().then(() => {
    isDone = true;
  });
  await Promise.resolve();
  expect(isDone).toBe(false);
  finish();
  await Promise.all([running, stopped]);
  await vi.advanceTimersByTimeAsync(
    CONVERSATION_SUMMARY_LIMITS.intervalMilliseconds * 2,
  );

  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(summaries.runDue).toHaveBeenCalledTimes(1);
});

it("shuts down without having started", async () => {
  const { scheduler } = setup();

  await expect(scheduler.shutdown()).resolves.toBeUndefined();
});
