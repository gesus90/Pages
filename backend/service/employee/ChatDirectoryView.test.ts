import { beforeEach, expect, it, vi } from "vitest";

import {
  addConversationQuestions,
  agentWrittenState,
  avatarImage,
  contactChoice,
  conversationHistory,
  conversationState,
  directoryParticipant,
  groupMemberProfiles,
  groupsOfDirectory,
  latestActivityTime,
  mergeByTime,
  messageInstant,
  olderHistoryIds,
  withConfidentiality,
  withConversationPartners,
} from "./ChatDirectoryView";

import type { ChatContactEntry } from "@/backend/database/repositories/employee/ChatContactRepository";
import type { ChatGroupRecord } from "@/backend/database/repositories/employee/ChatGroupRepository";
import type { ConversationView } from "@/backend/service/conversation/ConversationReader";
import type { AgentChatQuestionService } from "@/backend/service/conversation/AgentChatQuestionService";
import type { AgentChatSessionBrief } from "@/definition/AgentChatSession";
import type { User } from "@/definition/User";
import type {
  VirtualChatDirectory,
  VirtualChatMessage,
  VirtualParticipant,
} from "@/definition/VirtualChat";
import type { AccountFacts } from "./ChatDirectoryView";
import type { ChatConversations } from "./ChatConversationView";

const mocks = vi.hoisted(() => ({
  shared: vi.fn(),
  virtual: vi.fn(),
  defer: vi.fn(),
}));

vi.mock("./ChatConversationView", () => ({
  sharedGroup: mocks.shared,
  toVirtualMessage: mocks.virtual,
}));
vi.mock("./ChatToolDetails", () => ({ deferToolDetails: mocks.defer }));

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

function user(extra: Partial<User> = {}): User {
  return {
    id: "u1",
    displayName: "Uli",
    username: "uli",
    isActive: true,
    ...extra,
  } as unknown as User;
}

function facts(
  extra: Partial<User> = {},
  rest: Partial<AccountFacts> = {},
): AccountFacts {
  return { user: user(extra), jobTitle: "Coder", isChoosable: true, ...rest };
}

function view(
  id: string,
  extra: Record<string, unknown> = {},
  summary: Record<string, unknown> = {},
): ConversationView {
  return {
    summary: {
      id,
      unreadCount: 3,
      isMuted: true,
      lastActivityAt: "2026-01-02T00:00:00Z",
      members: [],
      ...summary,
    },
    messages: [],
    hasMore: false,
    ...extra,
  } as unknown as ConversationView;
}

function message(
  id: string,
  createdAt: string | undefined,
): VirtualChatMessage {
  return { id, createdAt } as unknown as VirtualChatMessage;
}

it("reads the avatar image of a user", () => {
  expect(
    avatarImage(user({ avatarType: "image", avatarImageUrl: "/a.png" })),
  ).toBe("/a.png");
  expect(avatarImage(user({ avatarType: "image" }))).toBeNull();
  expect(avatarImage(user({ avatarType: "initials" }))).toBeNull();
});

it("marks confidential agents only", () => {
  const participants = [
    { kind: "agent", id: "a" },
    { kind: "agent", id: "b" },
    { kind: "human", id: "h" },
  ] as unknown as VirtualChatDirectory["participants"];

  expect(withConfidentiality(participants, new Set(["a"]))).toEqual([
    { kind: "agent", id: "a", isConfidential: true },
    { kind: "agent", id: "b", isConfidential: false },
    { kind: "human", id: "h" },
  ]);
});

it("builds contact choices", () => {
  expect(contactChoice(facts({ isAgent: true, avatarColor: "red" }))).toEqual({
    id: "u1",
    name: "Uli",
    kind: "agent",
    subtitle: "Coder",
    color: "red",
    avatarImageUrl: null,
    isSelectable: true,
  });
  expect(contactChoice(facts({}, { isChoosable: false }))).toMatchObject({
    kind: "human",
    subtitle: "uli",
    color: null,
    isSelectable: false,
  });
});

it("takes the later activity time", () => {
  expect(latestActivityTime("a", undefined)).toBe("a");
  expect(latestActivityTime("b", "a")).toBe("b");
  expect(latestActivityTime("a", "b")).toBe("b");
});

it("builds the groups of the page", () => {
  mocks.shared.mockReturnValue({ id: "g2", memberIds: ["m1"] });
  const records = [
    {
      id: "g1",
      name: "G1",
      description: "d",
      memberIds: ["m1", "m2", "m3"],
      lastActivityAt: "2026-01-01",
    },
    {
      id: "g3",
      name: "G3",
      description: "",
      memberIds: ["m1"],
      lastActivityAt: "2026-01-01",
    },
  ] as unknown as ChatGroupRecord[];
  const stored = view("g1", {}, { members: [{ id: "m3", kind: "agent" }] });
  const conversations = {
    groups: new Map([
      ["g1", stored],
      ["g1b", view("g1")],
      ["g2", view("g2")],
    ]),
    direct: new Map(),
  } as unknown as ChatConversations;
  const accounts = new Map([["m1", facts({ id: "m1" })]]);

  const groups = groupsOfDirectory(records, {
    shownIds: new Set(["m2"]),
    conversations,
    person: user(),
    accounts,
  });

  expect(groups.map((group) => group.id)).toEqual(["g1", "g3", "g2"]);
  expect(groups[0]).toMatchObject({
    memberIds: ["m2", "m3"],
    unreadCount: 3,
    isMuted: true,
    lastActivityAt: "2026-01-02T00:00:00Z",
  });
  expect(groups[0]?.memberProfiles?.map((profile) => profile.kind)).toEqual([
    "human",
    "agent",
  ]);
  expect(groups[1]).toMatchObject({
    memberIds: [],
    unreadCount: 0,
    isMuted: false,
    lastActivityAt: "2026-01-01",
  });
  expect(mocks.shared).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ id: "u1" }),
  );
});

it("describes the state of a conversation", () => {
  expect(conversationState(view("c"))).toEqual({
    unreadCount: 3,
    isMuted: true,
    conversationId: "c",
  });
  expect(conversationState(undefined)).toEqual({
    unreadCount: 0,
    isMuted: false,
    conversationId: null,
  });
});

it("lists the entries with older history", () => {
  const conversations = {
    direct: new Map([["d1", view("c", { hasMore: true })]]),
    groups: new Map([
      ["g1", view("c")],
      ["g2", view("c", { hasMore: true })],
    ]),
  } as unknown as ChatConversations;

  expect(olderHistoryIds(conversations)).toEqual(["d1", "g2"]);
});

it("names what the agent wrote", () => {
  expect(agentWrittenState(view("c", { messages: [{ id: "m9" }] }))).toEqual({
    unreadCount: 3,
    agentChat: { conversationId: "c", newestMessageId: "m9" },
  });
  expect(agentWrittenState(view("c")).agentChat?.newestMessageId).toBe("");
});

it("reads message instants in both time formats", () => {
  const iso = Date.parse("2026-11-17T15:13:08Z");

  expect(messageInstant(undefined)).toBe(Number.NEGATIVE_INFINITY);
  expect(messageInstant(" 2026-11-17 15:13:08 ")).toBe(iso);
  expect(messageInstant("2026-11-17T15:13:08")).toBe(iso);
  expect(messageInstant("2026-11-17T15:13:08Z")).toBe(iso);
  expect(messageInstant("garbage")).toBe(Number.NEGATIVE_INFINITY);
});

it("merges histories by moment", () => {
  const first = [
    message("a", "2026-01-01 10:00:00"),
    message("b", "2026-01-01T12:00:00Z"),
  ];
  const second = [
    message("c", "2026-01-01T10:00:00Z"),
    message("d", "2026-01-01T11:00:00Z"),
    message("e", undefined),
  ];

  expect(mergeByTime(first, second).map((entry) => entry.id)).toEqual([
    "e",
    "a",
    "c",
    "d",
    "b",
  ]);
});

it("adds conversation partners that are not listed", () => {
  const contacts = [
    { contactId: "x", lastActivityAt: "t" },
  ] as ChatContactEntry[];

  expect(
    withConversationPartners(contacts, [
      ["x", view("c1")],
      ["y", view("c2")],
    ]),
  ).toEqual([
    { contactId: "x", lastActivityAt: "t" },
    { contactId: "y", lastActivityAt: "2026-01-02T00:00:00Z" },
  ]);
});

it("converts a conversation into the history of the person", () => {
  mocks.virtual.mockImplementation((entry: { id: string }) => ({
    id: `v${entry.id}`,
  }));
  mocks.defer.mockImplementation((messages: unknown) => messages);

  const result = conversationHistory(
    view("c", { messages: [{ id: "1" }] }),
    user(),
  );

  expect(result).toEqual([{ id: "v1" }]);
  expect(mocks.defer).toHaveBeenCalledWith(expect.anything(), {
    conversationId: "c",
  });
});

function questionsOf(
  views: ReturnType<typeof vi.fn>,
): Pick<AgentChatQuestionService, "views"> {
  return { views } as unknown as Pick<AgentChatQuestionService, "views">;
}

const contact: ChatContactEntry = {
  contactId: "u1",
  lastActivityAt: "2026-01-01",
};

it("builds a participant with its live state", () => {
  const participant = directoryParticipant(
    facts({ isAgent: true, avatarColor: "blue" }),
    contact,
    {
      isWorking: true,
      view: view("c"),
      agentChat: view("w", { messages: [{ id: "m1" }] }),
      accessLevel: "standard" as never,
      session: { id: "s" } as unknown as AgentChatSessionBrief,
    },
  );

  expect(participant).toMatchObject({
    kind: "agent",
    role: "Coder",
    color: "blue",
    status: "working",
    canChat: true,
    lastActivityAt: "2026-01-02T00:00:00Z",
    agentChat: { conversationId: "w", newestMessageId: "m1" },
    accessLevel: "standard",
    session: { id: "s" },
  });
});

it("builds plain participants", () => {
  const idle = directoryParticipant(facts(), contact, {
    isWorking: true,
    view: undefined,
  });
  const off = directoryParticipant(facts({ isActive: false }), contact, {
    isWorking: true,
    view: undefined,
  });
  const blocked = directoryParticipant(
    facts({}, { isChoosable: false }),
    contact,
    { isWorking: false, view: undefined },
  );

  expect(idle).toMatchObject({
    status: "working",
    role: "",
    canChat: true,
    lastActivityAt: "2026-01-01",
  });
  expect(idle).not.toHaveProperty("agentChat");
  expect(idle).not.toHaveProperty("accessLevel");
  expect(idle).not.toHaveProperty("session");
  expect(off).toMatchObject({ status: "off", canChat: false });
  expect(blocked).toMatchObject({ status: "active", canChat: false });
});

it("names group members even without an account", () => {
  const accounts = new Map([["m1", facts({ id: "m1" })]]);
  const stored = view("g", {}, { members: [{ id: "m2", kind: "agent" }] });

  const known = groupMemberProfiles(["m1", "m2", "m3"], accounts, stored);
  const bare = groupMemberProfiles(["m3"], accounts, undefined);

  expect(
    known.map((profile: VirtualParticipant) => [
      profile.id,
      profile.kind,
      profile.name,
    ]),
  ).toEqual([
    ["m1", "human", "Uli"],
    ["m2", "agent", ""],
    ["m3", "human", ""],
  ]);
  expect(bare[0]).toMatchObject({
    lastActivityAt: "",
    status: "off",
    canChat: false,
  });
});

it("adds the questions of agents to their messages", async () => {
  const views = vi.fn().mockResolvedValue(new Map([["m2", { text: "q" }]]));
  const histories = { c: [message("m1", undefined), message("m2", undefined)] };

  const result = await addConversationQuestions(
    questionsOf(views),
    user(),
    histories,
  );

  expect(views).toHaveBeenCalledWith(expect.anything(), ["m1", "m2"]);
  expect(result["c"]?.[1]).toMatchObject({ question: { text: "q" } });
  expect(result["c"]?.[0]).not.toHaveProperty("question");
});

it("copies the histories without questions", async () => {
  const histories = { c: [message("m1", undefined)] };
  const empty = vi.fn().mockResolvedValue(new Map());

  const none = await addConversationQuestions(undefined, user(), histories);
  const unanswered = await addConversationQuestions(
    questionsOf(empty),
    user(),
    histories,
  );

  expect(none).toEqual(histories);
  expect(none).not.toBe(histories);
  expect(unanswered).toEqual(histories);
});
