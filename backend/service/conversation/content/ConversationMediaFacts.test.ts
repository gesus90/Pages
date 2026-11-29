import { expect, it } from "vitest";

import {
  conversationMediaFactsOf,
  readConversationMediaFacts,
} from "./ConversationMediaFacts";

it("reads facts only of videos and sounds", () => {
  expect(readConversationMediaFacts("pdf", { durationSeconds: 1 })).toBeNull();
});

it("reads size and duration of a video", () => {
  expect(
    readConversationMediaFacts("video", {
      width: 640,
      height: "480",
      durationSeconds: "1.5",
    }),
  ).toEqual({ width: 640, height: 480, durationMs: 1500 });
});

it("keeps width and height of a video only together", () => {
  expect(
    readConversationMediaFacts("video", { width: 640, durationSeconds: 2 }),
  ).toEqual({ width: null, height: null, durationMs: 2000 });
  expect(readConversationMediaFacts("video", { width: 640 })).toBeNull();
});

it("gives a sound no size", () => {
  expect(
    readConversationMediaFacts("audio", {
      width: 640,
      height: 480,
      durationSeconds: 3,
    }),
  ).toEqual({ width: null, height: null, durationMs: 3000 });
});

it("rejects unusable values", () => {
  const bad = [
    Number.NaN,
    "",
    " ",
    "abc",
    {},
    0,
    -1,
    1.5,
    20_000,
    Number.POSITIVE_INFINITY,
  ];
  for (const value of bad) {
    expect(
      readConversationMediaFacts("video", { width: value, height: value }),
    ).toBeNull();
  }
  expect(
    readConversationMediaFacts("audio", { durationSeconds: 0 }),
  ).toBeNull();
  expect(
    readConversationMediaFacts("audio", { durationSeconds: 100_000 }),
  ).toBeNull();
});

it("shows stored facts to clients", () => {
  expect(conversationMediaFactsOf(null)).toEqual({});
  expect(
    conversationMediaFactsOf({ width: null, height: null, durationMs: null }),
  ).toEqual({});
  expect(
    conversationMediaFactsOf({ width: 2, height: 3, durationMs: 1500 }),
  ).toEqual({ width: 2, height: 3, durationSeconds: 1.5 });
});
