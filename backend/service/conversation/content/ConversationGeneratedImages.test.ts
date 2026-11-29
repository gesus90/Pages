import { expect, it } from "vitest";

import { CONVERSATION_ATTACHMENT_MAXIMUM_COUNT } from "@/definition/ConversationContent";

import {
  ConversationGeneratedImages,
  sharedConversationGeneratedImages,
} from "./ConversationGeneratedImages";

const target = { agentId: "agent", conversationId: "chat" };

it("notes images and takes them once", () => {
  const images = new ConversationGeneratedImages();
  expect(images.count(target)).toBe(0);
  expect(images.take(target)).toEqual([]);
  expect(images.add(target, ["a"])).toEqual([]);
  expect(images.add(target, ["b"])).toEqual([]);
  expect(images.count(target)).toBe(2);
  expect(images.take(target)).toEqual(["a", "b"]);
  expect(images.take(target)).toEqual([]);
});

it("keeps targets apart and returns the overflow", () => {
  const images = new ConversationGeneratedImages();
  const many = Array.from(
    { length: CONVERSATION_ATTACHMENT_MAXIMUM_COUNT + 2 },
    (_, index) => `i${index}`,
  );
  expect(images.add(target, many)).toEqual(many.slice(-2));
  expect(images.add(target, ["more"])).toEqual(["more"]);
  expect(images.count(target)).toBe(CONVERSATION_ATTACHMENT_MAXIMUM_COUNT);
  expect(images.count({ ...target, agentId: "other" })).toBe(0);
});

it("shares one instance in the process", () => {
  expect(sharedConversationGeneratedImages()).toBe(
    sharedConversationGeneratedImages(),
  );
});
