import { expect, it } from "vitest";

import { ROLE } from "@/definition/Role";

import { ConversationAccounts } from "./ConversationDirectory";
import { decisionEntry, decisionView } from "./ConversationDecisionViews";

import type { StoredDecisionListing } from "@/backend/database/repositories/conversation/ConversationDecisionRepository";

const accounts = new ConversationAccounts(
  new Map(
    ["a1", "a2"].map((id) => [
      id,
      {
        user: {
          id,
          username: id,
          displayName: `Name ${id}`,
          role: ROLE.EMPLOYEE,
          isActive: true,
          mustChangePassword: false,
          isAgent: true,
        },
        participant: {
          id,
          kind: "agent" as const,
          name: `Name ${id}`,
          color: null,
        },
        role: "",
        isAvailable: true,
      },
    ]),
  ),
);

function listingOf(text: string): StoredDecisionListing {
  return {
    messageId: "m1",
    conversationId: "c1",
    outcome: "responders",
    fallback: "none",
    responderIds: ["a1"],
    model: "model",
    answerProbability: 0.9,
    choices: [
      { agentId: "a1", probability: 0.7 },
      { agentId: null, probability: 0.3 },
    ],
    createdAt: "2026-01-01T00:00:00.000Z",
    text,
  };
}

it("names responders and choices and leaves nobody unnamed", () => {
  expect(decisionView(listingOf("x"), accounts)).toEqual({
    messageId: "m1",
    outcome: "responders",
    fallback: "none",
    responders: [{ id: "a1", name: "Name a1" }],
    answerProbability: 0.9,
    choices: [
      { agentId: "a1", name: "Name a1", probability: 0.7 },
      { agentId: null, name: "", probability: 0.3 },
    ],
    model: "model",
  });
});

it("collapses whitespace in the listed text", () => {
  const entry = decisionEntry(listingOf("  a \n\t b  "), accounts);

  expect(entry.text).toBe("a b");
  expect(entry.createdAt).toBe("2026-01-01T00:00:00.000Z");
  expect(entry.responders).toEqual([{ id: "a1", name: "Name a1" }]);
});

it("keeps a text of exactly the limit and shortens a longer one", () => {
  expect(decisionEntry(listingOf("a".repeat(160)), accounts).text).toBe(
    "a".repeat(160),
  );
  expect(
    decisionEntry(listingOf(`${"a".repeat(158)} bbb`), accounts).text,
  ).toBe(`${"a".repeat(158)}…`);
});
