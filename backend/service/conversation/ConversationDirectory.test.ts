import { expect, it, vi } from "vitest";

import {
  ConversationAccounts,
  ConversationDirectory,
} from "./ConversationDirectory";

import type { ConversationAccount } from "./ConversationDirectory";
import type { ConversationAliasDirectory } from "./ConversationMentionAliases";
import type { User } from "@/definition/User";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function userOf(id: string, overrides: Partial<User> = {}): User {
  return doubleOf<User>({
    id,
    username: `${id}-name`,
    displayName: `Name ${id}`,
    isActive: true,
    ...overrides,
  });
}

function accountOf(
  user: User,
  overrides: Partial<ConversationAccount> = {},
): ConversationAccount {
  return {
    user,
    participant: {
      id: user.id,
      kind: "human",
      name: user.displayName,
      color: "red",
    },
    role: "",
    isAvailable: true,
    ...overrides,
  };
}

it("lists the available accounts as mention members", () => {
  const image = userOf("a", { avatarType: "image", avatarImageUrl: "/a.png" });
  const noUrl = userOf("b", { avatarType: "image", isAgent: true });
  const plain = userOf("c", { avatarType: "icon", avatarImageUrl: "/c.png" });
  const gone = userOf("d");
  const forPerson = vi.fn(() => []);
  const aliasDirectory = doubleOf<ConversationAliasDirectory>({ forPerson });
  const accounts = new ConversationAccounts(
    new Map([
      ["a", accountOf(image)],
      ["b", accountOf(noUrl, { role: "Lead" })],
      ["c", accountOf(plain)],
      ["d", accountOf(gone, { isAvailable: false })],
    ]),
    aliasDirectory,
  );

  const mentions = accounts.mentionsFor("me");

  expect(forPerson).toHaveBeenCalledWith("me");
  expect(mentions.selfId).toBe("me");
  expect(mentions.members.map((member) => member.id)).toEqual(["a", "b", "c"]);
  expect(mentions.members.map((member) => member.avatarImageUrl)).toEqual([
    "/a.png",
    null,
    null,
  ]);
  expect(mentions.members.map((member) => member.kind)).toEqual([
    "human",
    "agent",
    "human",
  ]);
});

it("has no aliases without an alias directory", () => {
  expect(new ConversationAccounts(new Map()).aliasesFor("x")).toEqual([]);
});

it("finds accounts and falls back to a neutral participant", () => {
  const known = accountOf(userOf("a"));
  const accounts = new ConversationAccounts(new Map([["a", known]]));

  expect(accounts.find("a")).toBe(known);
  expect(accounts.find("z")).toBeUndefined();
  expect(accounts.participant("a")).toBe(known.participant);
  expect(accounts.participant("z")).toEqual({
    id: "z",
    kind: "human",
    name: "—",
    color: null,
  });
});

it("lists the available accounts other than the given one", () => {
  const accounts = new ConversationAccounts(
    new Map([
      ["a", accountOf(userOf("a"))],
      ["b", accountOf(userOf("b"))],
      ["c", accountOf(userOf("c"), { isAvailable: false })],
    ]),
  );

  expect(accounts.available("a").map((account) => account.user.id)).toEqual([
    "b",
  ]);
});

it("reads every account once with role and availability", async () => {
  const aliasDirectory = doubleOf<ConversationAliasDirectory>({
    forPerson: () => [],
  });
  const users = [
    userOf("p", { avatarColor: "blue" }),
    userOf("g", { isAgent: true }),
    userOf("off", { isActive: false }),
    userOf("unlisted"),
  ];
  const read = vi.fn(async () => aliasDirectory);
  const directory = new ConversationDirectory({
    users: { findAll: vi.fn(async () => users) },
    lookups: {
      listActiveUsers: vi.fn(async () => [
        { id: "p", displayName: "P" },
        { id: "g", displayName: "G" },
        { id: "off", displayName: "Off" },
      ]),
    },
    aliases: { read },
    jobTitles: vi.fn(async () => new Map([["g", "Analyst"]])),
  });

  const accounts = await directory.read();

  expect(accounts.find("p")).toMatchObject({
    role: "",
    isAvailable: true,
    participant: { kind: "human", color: "blue" },
  });
  expect(accounts.find("g")).toMatchObject({
    role: "Analyst",
    participant: { kind: "agent", color: null },
  });
  expect(accounts.find("off")?.isAvailable).toBe(false);
  expect(accounts.find("unlisted")?.isAvailable).toBe(false);
  expect(accounts.aliasesFor("p")).toEqual([]);
});

it("reads without an alias source", async () => {
  const directory = new ConversationDirectory({
    users: { findAll: vi.fn(async () => []) },
    lookups: { listActiveUsers: vi.fn(async () => []) },
    jobTitles: vi.fn(async () => new Map()),
  });

  expect((await directory.read()).aliasesFor("x")).toEqual([]);
});
