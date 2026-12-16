import { expect, it } from "vitest";

import { ConversationAccounts } from "./ConversationDirectory";
import { findConversationMentions } from "./ConversationMentions";

import type { ConversationAccount } from "./ConversationDirectory";
import type { ConversationAliasDirectory } from "./ConversationMentionAliases";
import type { User } from "@/definition/User";
import type { ConversationMentionAlias } from "@/definition/ConversationMention";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function accountOf(
  id: string,
  displayName: string,
  overrides: { isAgent?: boolean; isAvailable?: boolean } = {},
): [string, ConversationAccount] {
  const user = doubleOf<User>({
    id,
    username: id,
    displayName,
    isAgent: overrides.isAgent,
  });
  return [
    id,
    {
      user,
      participant: { id, kind: "human", name: displayName, color: null },
      role: "",
      isAvailable: overrides.isAvailable ?? true,
    },
  ];
}

function contextOf(
  entries: [string, ConversationAccount][],
  aliases: ConversationMentionAlias[] = [],
): { accounts: ConversationAccounts; senderId: string } {
  const directory = doubleOf<ConversationAliasDirectory>({
    forPerson: () => aliases,
  });
  return {
    accounts: new ConversationAccounts(new Map(entries), directory),
    senderId: "me",
  };
}

const people: [string, ConversationAccount][] = [
  accountOf("me", "Me Myself"),
  accountOf("lena", "Lena Berg"),
  accountOf("lena2", "Lena Fox"),
  accountOf("anna1", "Anna X"),
  accountOf("anna2", "Anna Y"),
  accountOf("max", "  Max  Mustermann "),
  accountOf("blank", "   "),
  accountOf("bot", "Robo", { isAgent: true }),
  accountOf("sleepy", "Sleepy", { isAgent: true, isAvailable: false }),
  accountOf("human", "Human"),
];
const members = [
  "me",
  "lena",
  "lena2",
  "anna1",
  "anna2",
  "max",
  "blank",
  "bot",
  "sleepy",
  "human",
  "ghost",
];

it("names a member by username", () => {
  const mentions = findConversationMentions(
    "Hi @LENA2, and @max.",
    members,
    contextOf(people),
  );

  expect(mentions).toEqual(["lena2", "max"]);
});

it("names a member by the display name and its first word", () => {
  const context = contextOf(people);

  expect(
    findConversationMentions("@MaxMustermann @Max @Berg", members, context),
  ).toEqual(["max"]);
  expect(findConversationMentions("@lenaberg", members, context)).toEqual([
    "lena",
  ]);
});

it("names nobody by an alias two members share", () => {
  expect(
    findConversationMentions("@anna @Anna. @AnnaX", members, contextOf(people)),
  ).toEqual(["anna1"]);
});

it("ignores the sender, unknown names and mentions inside words", () => {
  const context = contextOf(people);

  expect(
    findConversationMentions(
      "mail a@lena @me @nobody @ghost x@max",
      members,
      context,
    ),
  ).toEqual([]);
});

it("ignores members without an account or outside the list", () => {
  expect(
    findConversationMentions("@lena", ["me", "ghost"], contextOf(people)),
  ).toEqual([]);
});

it("keeps a shared alias for the one who carries it twice", () => {
  const twin = accountOf("twin", "Twin Twin");

  expect(
    findConversationMentions("@twin", ["twin"], contextOf([twin])),
  ).toEqual(["twin"]);
});

it("addresses every available agent with a reserved name", () => {
  const context = contextOf(people);

  expect(findConversationMentions("@alle", members, context)).toEqual(["bot"]);
  expect(findConversationMentions("@Team. @all", members, context)).toEqual([
    "bot",
  ]);
});

it("addresses the agents of a visible alias only inside the conversation", () => {
  const context = contextOf(people, [
    {
      name: "crew",
      kind: "group",
      memberIds: ["bot", "human", "me", "sleepy", "ghost"],
    },
    { name: "crew", kind: "department", memberIds: ["lena"] },
  ]);

  expect(findConversationMentions("@crew", members, context)).toEqual(["bot"]);
  expect(findConversationMentions("@crew-", members, context)).toEqual(["bot"]);
  expect(findConversationMentions("@crew", ["human"], context)).toEqual([]);
});

it.each([
  { name: "inline code", text: "Run `@max` now" },
  { name: "a code span over two lines", text: "``a\n@max``" },
  { name: "a fenced block", text: "```ts\n@max\n```" },
  {
    name: "a fence closed only by a longer one",
    text: "~~~~\n~~~\n```\n@max\n~~~~~  ",
  },
  { name: "a fence left open", text: "```\n\n@max" },
  { name: "indented code at the start", text: "    @max\n\n\t@lena2" },
  { name: "indented code after a fence", text: "```\n```\n    @max" },
])("names nobody in $name", ({ text }) => {
  expect(findConversationMentions(text, members, contextOf(people))).toEqual(
    [],
  );
});

it.each([
  { name: "after a closed fence", text: "```\ncode\n```\n@max" },
  { name: "after indented code", text: "    code\n@max" },
  { name: "on an indented line of a paragraph", text: "Hello\n    @max" },
  { name: "between unpaired backticks", text: "a ` b\n\n@max ` c" },
])("names a member $name", ({ text }) => {
  expect(findConversationMentions(text, members, contextOf(people))).toEqual([
    "max",
  ]);
});

it("reads a full display name of several words before any alias", () => {
  const context = contextOf([
    accountOf("me", "Me Myself"),
    accountOf("might", "All Might"),
    accountOf("qa", "Kim (QA)"),
    accountOf("bot", "Robo", { isAgent: true }),
  ]);
  const inside = ["me", "might", "qa", "bot"];

  expect(findConversationMentions("@All  Might.", inside, context)).toEqual([
    "might",
  ]);
  expect(findConversationMentions("@kim (qa)!", inside, context)).toEqual([
    "qa",
  ]);
});

it("names nobody by a full name of the sender, an outsider or two members", () => {
  const context = contextOf([
    accountOf("me", "All Myself"),
    accountOf("twin1", "All Twin"),
    accountOf("twin2", "All Twin"),
    accountOf("outsider", "All Outside"),
    accountOf("bot", "Robo", { isAgent: true }),
  ]);

  expect(
    findConversationMentions(
      "@All Myself @All Twin @All Outside",
      ["me", "twin1", "twin2", "bot"],
      context,
    ),
  ).toEqual([]);
});
