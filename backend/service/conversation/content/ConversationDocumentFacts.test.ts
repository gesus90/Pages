import { expect, it } from "vitest";

import {
  conversationDocumentFactsOf,
  readConversationDocumentFacts,
} from "./ConversationDocumentFacts";

it("reads facts only of a pdf", () => {
  expect(readConversationDocumentFacts("image", { pageCount: 3 })).toBeNull();
  expect(readConversationDocumentFacts("pdf", {})).toBeNull();
});

it("reads the page count from numbers and numeric strings", () => {
  expect(readConversationDocumentFacts("pdf", { pageCount: 3 })).toEqual({
    pageCount: 3,
    title: null,
  });
  expect(readConversationDocumentFacts("pdf", { pageCount: " 7 " })).toEqual({
    pageCount: 7,
    title: null,
  });
});

it("rejects page counts that are unusable", () => {
  for (const pageCount of ["", "  ", "x", 1.5, 0, 100_001, null, true]) {
    expect(readConversationDocumentFacts("pdf", { pageCount })).toBeNull();
  }
});

it("cleans the title and cuts it to 300 characters", () => {
  const facts = readConversationDocumentFacts("pdf", {
    title: "  A\u0000\u0001  B\n C ",
  });
  expect(facts).toEqual({ pageCount: null, title: "A B C" });
  const long = readConversationDocumentFacts("pdf", { title: "x".repeat(400) });
  expect(long?.title).toHaveLength(300);
});

it("rejects titles that are no text or empty", () => {
  expect(readConversationDocumentFacts("pdf", { title: 5 })).toBeNull();
  expect(
    readConversationDocumentFacts("pdf", { title: " \u0000 " }),
  ).toBeNull();
});

it("shows stored facts to clients", () => {
  expect(conversationDocumentFactsOf(null)).toEqual({});
  expect(conversationDocumentFactsOf(undefined)).toEqual({});
  expect(conversationDocumentFactsOf({ pageCount: null, title: null })).toEqual(
    {},
  );
  expect(conversationDocumentFactsOf({ pageCount: 2, title: "T" })).toEqual({
    pageCount: 2,
    documentTitle: "T",
  });
});
