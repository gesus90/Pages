import { expect, it } from "vitest";

import { CHAT_SESSION_WORDS, createChatSessionId } from "./ChatSessionWords";

it("joins five picked words with hyphens", () => {
  const picks: number[] = [];
  const id = createChatSessionId((bound) => {
    picks.push(bound);
    return picks.length - 1;
  });

  expect(id).toBe(CHAT_SESSION_WORDS.slice(0, 5).join("-"));
  expect(picks).toEqual(Array(5).fill(CHAT_SESSION_WORDS.length));
});

it("draws with the cryptographic default", () => {
  expect(createChatSessionId().split("-")).toHaveLength(5);
});
