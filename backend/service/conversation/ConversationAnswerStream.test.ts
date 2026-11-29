import { afterEach, expect, it, vi } from "vitest";

import {
  ConversationAnswerStream,
  sharedConversationAnswerStream,
} from "./ConversationAnswerStream";

import type { Mock } from "vitest";
import type { ConversationEvent } from "./ConversationEvents";
import type { LiveAnswerTarget } from "./ConversationLiveAnswer";

const MINUTE = 60_000;

const target: LiveAnswerTarget = {
  agentId: "agent",
  chatKind: "conversation",
  chatId: "c1",
  recipientIds: ["alice"],
  thoughtRecipientIds: ["alice"],
  isTurnStored: false,
};

interface StreamSetup {
  readonly stream: ConversationAnswerStream;
  readonly clock: { time: number };
  readonly publish: Mock<(event: ConversationEvent) => void>;
}

function setup(): StreamSetup {
  const clock = { time: Date.parse("2026-01-01T00:00:00.000Z") };
  const publish = vi.fn<(event: ConversationEvent) => void>();
  let counter = 0;
  const stream = new ConversationAnswerStream({
    events: { publish },
    now: () => new Date(clock.time),
    createId: () => `id-${String((counter += 1))}`,
  });
  return { stream, clock, publish };
}

afterEach(() => {
  globalThis.pagesConversationAnswerStream = undefined;
});

it("publishes the parts of an opened answer as answer events", () => {
  const { stream, publish } = setup();

  stream.open(target).start();

  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "answer", recipientIds: ["alice"] }),
  );
});

it("lists running answers only for their readers", () => {
  const { stream } = setup();
  stream.open(target).start();

  expect(stream.snapshots("alice")).toHaveLength(1);
  expect(stream.snapshots("mallory")).toEqual([]);
});

it("keeps an ended answer for ten minutes, then forgets it", () => {
  const { stream, clock } = setup();
  const answer = stream.open(target);
  answer.start();
  answer.finish({ messageId: null, state: "answered" });

  clock.time += 5 * MINUTE;
  expect(stream.snapshots("alice")).toHaveLength(1);

  clock.time += 6 * MINUTE;
  expect(stream.snapshots("alice")).toEqual([]);
});

it("forgets an ended answer when a new one opens", () => {
  const { stream, clock } = setup();
  const first = stream.open(target);
  first.start();
  first.finish({ messageId: null, state: "answered" });

  clock.time += 11 * MINUTE;
  stream.open(target);

  expect(stream.snapshots("alice")).toEqual([]);
});

it("uses the real clock and random IDs without test hooks", () => {
  const publish = vi.fn<(event: ConversationEvent) => void>();
  const stream = new ConversationAnswerStream({ events: { publish } });

  stream.open(target).start();

  expect(stream.snapshots("alice")).toHaveLength(1);
});

it("shares one stream per process", () => {
  const first = sharedConversationAnswerStream();

  expect(sharedConversationAnswerStream()).toBe(first);
});
