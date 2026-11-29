import { beforeEach, expect, it, vi } from "vitest";

import { CONVERSATION_DEFAULT_REPLY_MODE } from "@/definition/ConversationDecision";
import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";
import { ConversationError } from "@/backend/error/ConversationError";

import { ChatDirectoryService } from "./ChatDirectoryService";

import type { ChatDirectoryDependencies } from "./ChatDirectoryService";
import type { ToolDetailsQuery } from "./ChatToolDetails";
import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => ({
  addAnswerDetails: vi.fn(),
  historyRead: vi.fn(),
  toolRead: vi.fn(),
  digestRead: vi.fn(),
  splitConversations: vi.fn(),
  agentWrittenConversations: vi.fn(),
  groupEntries: vi.fn(),
  queued: vi.fn(),
  steered: vi.fn(),
}));

vi.mock("./ChatAnswerModels", () => ({
  addAnswerDetails: mocks.addAnswerDetails,
}));
vi.mock("./ChatAgentHistory", () => ({
  ChatAgentHistories: class {
    public read = mocks.historyRead;
  },
}));
vi.mock("./ChatToolDetails", () => ({
  ChatToolDetails: class {
    public read = mocks.toolRead;
  },
  deferToolDetails: (messages: unknown[]) => messages,
}));
vi.mock("./ChatNotificationDigest", () => ({
  ChatNotificationDigestReader: class {
    public read = mocks.digestRead;
  },
}));
vi.mock("./ChatMessageQueues", () => ({
  markQueuedMessages: mocks.queued,
  markSteeredMessages: mocks.steered,
}));
vi.mock("./ChatConversationView", () => ({
  splitConversations: mocks.splitConversations,
  agentWrittenConversations: mocks.agentWrittenConversations,
  toVirtualMessage: (message: { id: string }) => ({ id: message.id }),
}));
vi.mock("./ChatDirectoryView", () => ({
  contactChoice: (facts: { user: { id: string } }) => ({ id: facts.user.id }),
  conversationHistory: (view: { id: string }) => [`history-${view.id}`],
  directoryParticipant: (
    facts: { user: { id: string; isAgent?: boolean } },
    contact: { contactId: string },
    extra: { isWorking: boolean },
  ) => ({
    id: contact.contactId,
    name: facts.user.id,
    kind: facts.user.isAgent === true ? "agent" : "human",
    isWorking: extra.isWorking,
  }),
  groupsOfDirectory: mocks.groupEntries,
  olderHistoryIds: () => ["older-main"],
  withConfidentiality: (participants: unknown[], confidential: unknown) => ({
    participants,
    confidential,
  }),
  withConversationPartners: (contacts: unknown[]) => contacts,
}));

/** Casts a partial test double to the type the code under test expects. */
function stub<T>(value: unknown): T {
  return value as T;
}

const person = { id: "me" } as unknown as User;

function user(id: string, extra: Record<string, unknown> = {}): User {
  return {
    id,
    displayName: id.toUpperCase(),
    isActive: true,
    ...extra,
  } as unknown as User;
}

const users = [
  user("me"),
  user("u1"),
  user("u2", { isActive: false }),
  user("a1", { isAgent: true }),
  user("a2", { isAgent: true }),
];

const replace = vi.fn(async () => undefined);

function build(
  overrides: Record<string, unknown> = {},
  contacts: { contactId: string }[] = [],
): ChatDirectoryService {
  return new ChatDirectoryService({
    users: { findAll: async () => users, findById: async () => null },
    lookups: { listActiveUsers: async () => [{ id: "u1" }, { id: "a1" }] },
    store: {
      contacts: () => ({ list: async () => contacts, replace }),
      groups: () => ({ list: async () => [] }),
      chats: () => ({
        confidentialAgents: async () => new Set(["a1"]),
        confidentialConversations: async () => new Set(["g1"]),
      }),
      identities: () => ({ jobTitles: async () => new Map([["u1", "Boss"]]) }),
    },
    conversations: {
      views: async () => [],
      history: async () => ({
        conversationId: "c1",
        messages: [{ id: "m1" }],
        hasMore: true,
      }),
    },
    ...overrides,
  } as unknown as ChatDirectoryDependencies);
}

function direct(
  entries: [string, unknown][] = [],
  groups: [string, unknown][] = [],
  written: [string, unknown][] = [],
): void {
  mocks.splitConversations.mockReturnValue({
    direct: new Map(entries),
    groups: new Map(groups),
  });
  mocks.agentWrittenConversations.mockReturnValue(new Map(written));
}

beforeEach(() => {
  vi.clearAllMocks();
  direct();
  mocks.addAnswerDetails.mockImplementation(
    async (...args: unknown[]) => args[2],
  );
  mocks.historyRead.mockResolvedValue(null);
  mocks.groupEntries.mockReturnValue([]);
  mocks.queued.mockImplementation((messages: unknown) => messages);
  mocks.steered.mockImplementation((messages: unknown) => messages);
});

it("reads an empty directory without optional parts", async () => {
  const result = await build().directory(person);

  expect(result).toMatchObject({
    participants: { participants: [], confidential: new Set(["a1"]) },
    groups: [],
    histories: {},
    liveToolUses: {},
    olderHistoryIds: ["older-main"],
  });
  expect(result).not.toHaveProperty("loadedHistoryIds");
  expect(result.contactChoices).toEqual([
    { id: "u1" },
    { id: "a1" },
    { id: "a2" },
  ]);
});

it("collects participants, histories and live tools", async () => {
  direct(
    [["u1", { id: "v1" }]],
    [["g1", { id: "gv" }]],
    [["a1", { id: "w1" }]],
  );
  mocks.historyRead.mockImplementation(
    async (...args: unknown[]): Promise<unknown> => {
      const { id } = args[1] as User;
      if (id === "a1")
        return {
          messages: ["a1-history"],
          isWorking: true,
          liveTools: ["tool"],
          accessLevel: "x",
          session: "s",
        };
      if (id === "a2")
        return { messages: ["a2-history"], isWorking: false, liveTools: [] };
      return null;
    },
  );
  const service = build({ queuedMessages: undefined }, [
    { contactId: "u1" },
    { contactId: "ghost" },
    { contactId: "a1" },
    { contactId: "a2" },
    { contactId: "u2" },
  ]);

  const result = await service.directory(person);

  expect(result.histories).toMatchObject({
    u1: ["history-v1"],
    a1: ["a1-history"],
    a2: ["a2-history"],
  });
  expect(result.liveToolUses).toEqual({ a1: ["tool"] });
  expect(mocks.queued).toHaveBeenCalledWith(["history-gv"], new Map());
  expect(mocks.steered).toHaveBeenCalledWith(["history-gv"], new Map());
  expect(result.participants).toMatchObject({
    participants: [
      { id: "u1", isWorking: false },
      { id: "a1", isWorking: true },
      { id: "a2", isWorking: false },
      { id: "u2", isWorking: false },
    ],
  });
});

it("reads only the histories of the scope", async () => {
  direct(
    [["u1", { id: "v1" }]],
    [
      ["g1", { id: "gv" }],
      ["g2", { id: "gw" }],
    ],
  );
  mocks.historyRead.mockResolvedValue({
    messages: ["x"],
    isWorking: true,
    liveTools: [],
  });
  const service = build(
    {
      queuedMessages: () => new Map([["q", 1]]),
      steeredMessages: () => new Map([["s", ["a"]]]),
    },
    [{ contactId: "u1" }, { contactId: "a1" }],
  );

  const result = await service.directory(person, {
    historyIds: ["g1", "g1"],
  });

  expect(result.loadedHistoryIds).toEqual(["g1"]);
  expect(Object.keys(result.histories)).toEqual(["g1"]);
  expect(result.liveToolUses).toEqual({});
  expect(mocks.queued).toHaveBeenCalledWith(
    ["history-gv"],
    new Map([["q", 1]]),
  );
  expect(mocks.historyRead).toHaveBeenCalledWith(
    person,
    expect.anything(),
    expect.objectContaining({ withMessages: false }),
  );
});

it("passes the message filter of the shown chats to the views", async () => {
  const views = vi.fn(async () => []);
  const service = build({ conversations: { views } });

  await service.directory(person, { historyIds: ["u1", "g1"] });

  const filter = (
    views.mock.calls[0] as unknown as [
      User,
      { withMessages: (summary: unknown) => boolean },
    ]
  )[1].withMessages;
  const member = (id: string, kind: string): Record<string, string> => ({
    id,
    kind,
  });
  expect(filter({ kind: "group", id: "g1" })).toBe(true);
  expect(filter({ kind: "group", id: "g9" })).toBe(false);
  expect(
    filter({
      kind: "direct",
      members: [member("me", "human"), member("u1", "human")],
    }),
  ).toBe(true);
  expect(
    filter({
      kind: "direct",
      members: [member("me", "human"), member("u9", "human")],
    }),
  ).toBe(false);
  expect(
    filter({
      kind: "direct",
      members: [member("me", "human"), member("a9", "agent")],
    }),
  ).toBe(true);
  expect(filter({ kind: "direct", members: [member("me", "human")] })).toBe(
    false,
  );
});

it("adds live status, control and sessions to the group entries", async () => {
  const lastMessage = (kind: string): { sender: { kind: string } } => ({
    sender: { kind },
  });
  direct(
    [],
    [
      ["g1", { summary: { lastMessage: lastMessage("agent") } }],
      ["g2", { summary: { lastMessage: lastMessage("human") } }],
      ["g3", { summary: {} }],
    ],
  );
  mocks.groupEntries.mockReturnValue([
    { id: "g1", memberIds: ["a1", "u1", "nobody"] },
    { id: "g2", memberIds: [] },
  ]);
  const groupBriefs = vi.fn(
    (
      groupId: string,
      brief: (agentId: string) => {
        isWorking: boolean;
        waitingMessages: number;
      },
    ) => (groupId === "g1" ? [brief("a1"), brief("a2")] : []),
  );
  const modelLabels = vi.fn(async () => ({ a1: "label" }));
  const service = build({
    workingJobs: (groupId: string) =>
      groupId === "g1"
        ? new Map([
            ["a1", { job: 1 }],
            ["ghost", { job: 2 }],
          ])
        : undefined,
    replyModes: async () => new Map([["g1", "mode"]]),
    guard: { isPaused: async (id: string) => id === "g1" },
    agentSessions: { groupBriefs },
    queuedFor: () => 3,
    chatControl: {
      modelLabels,
      groupRights: async () => ({ isOwner: true, canControl: false }),
    },
  });

  const result = await service.directory(person);

  expect(result.groups).toEqual([
    {
      id: "g1",
      memberIds: ["a1", "u1", "nobody"],
      workingAgentNames: ["A1"],
      workingAgents: [{ id: "a1", name: "A1", job: { job: 1 } }],
      isConfidential: true,
      replyMode: "mode",
      isAgentPaused: true,
      agentSessions: [
        { isWorking: true, waitingMessages: 3 },
        { isWorking: false, waitingMessages: 3 },
      ],
      agentModels: { a1: "label" },
      isOwner: true,
      canControlSessions: false,
    },
    {
      id: "g2",
      memberIds: [],
      workingAgentNames: [],
      workingAgents: [],
      isConfidential: false,
      replyMode: CONVERSATION_DEFAULT_REPLY_MODE,
      agentModels: { a1: "label" },
      isOwner: true,
      canControlSessions: false,
    },
  ]);
  expect(modelLabels).toHaveBeenCalledWith({
    kind: "group",
    chatId: "g1",
    agentIds: ["a1"],
  });
});

it("counts no waiting messages without a queue reader", async () => {
  mocks.groupEntries.mockReturnValue([{ id: "g1", memberIds: [] }]);
  const groupBriefs = vi.fn((_: string, brief: (id: string) => unknown) => [
    brief("a1"),
  ]);

  const result = await build({ agentSessions: { groupBriefs } }).directory(
    person,
  );

  expect(result.groups[0]).toMatchObject({
    agentSessions: [{ isWorking: false, waitingMessages: 0 }],
  });
});

it("labels the models of the agents in the participant list", async () => {
  direct([], [], [["a1", {}]]);
  const modelLabels = vi.fn(async () => ({ a1: "label" }));
  const service = build(
    { chatControl: { modelLabels, groupRights: vi.fn() } },
    [{ contactId: "a1" }, { contactId: "u1" }],
  );

  const result = await service.directory(person);

  expect(result.participants).toMatchObject({
    participants: [{ id: "a1", chatModel: "label" }, { id: "u1" }],
  });
  expect(modelLabels).toHaveBeenCalledWith({
    kind: "direct",
    chatId: "me",
    agentIds: ["a1"],
  });
});

function oversightViews(): unknown[] {
  return [
    {
      summary: {
        id: "og",
        kind: "group",
        name: "Overseen",
        lastActivityAt: "t",
        members: [{ id: "a1" }, { id: "unknown" }],
      },
      hasMore: true,
    },
    {
      summary: {
        id: "od",
        kind: "direct",
        name: "",
        lastActivityAt: "t",
        members: [{ id: "a1" }, { id: "a2" }],
      },
      hasMore: false,
    },
    {
      summary: {
        id: "g1",
        kind: "group",
        name: "Dup",
        lastActivityAt: "t",
        members: [],
      },
      hasMore: false,
    },
  ];
}

it("adds the conversations of agents only that the person oversees", async () => {
  direct([], [["g1", { summary: {} }]]);
  const views = vi.fn(async () => oversightViews());
  const service = build({
    oversight: { views },
    guard: { isPaused: async (id: string) => id === "od" },
  });

  const result = await service.directory(person, { historyIds: ["og"] });

  expect(result.groups.map((group) => group.id)).toEqual(["og", "od"]);
  expect(result.groups[0]).toMatchObject({
    name: "Overseen",
    memberIds: ["a1"],
    isAgentConversation: true,
  });
  expect(result.groups[0]).not.toHaveProperty("isAgentPaused");
  expect(result.groups[1]).toMatchObject({
    name: "a1 ↔ a2",
    isAgentPaused: true,
  });
  expect(Object.keys(result.histories)).toEqual(["og"]);
  expect(result.olderHistoryIds).toEqual(["older-main", "og"]);
  const filter = (
    views.mock.calls[0] as unknown as [
      User,
      { withMessages: (summary: { id: string }) => boolean },
    ]
  )[1].withMessages;
  expect(filter({ id: "og" })).toBe(true);
  expect(filter({ id: "x" })).toBe(false);
});

it("reads oversight conversations without a guard", async () => {
  const result = await build({
    oversight: { views: async () => oversightViews().slice(0, 1) },
  }).directory(person);

  expect(result.groups).toHaveLength(1);
  expect(result.groups[0]).not.toHaveProperty("isAgentPaused");
});

it("rejects malformed arguments for older messages", async () => {
  const service = build();

  await expect(
    service.olderMessages(person, { conversationId: 1, beforeId: "b" }),
  ).rejects.toBeInstanceOf(ConversationError);
  await expect(
    service.olderMessages(person, { conversationId: "c", beforeId: null }),
  ).rejects.toBeInstanceOf(ConversationError);
});

it("reads an older page with answer details", async () => {
  mocks.addAnswerDetails.mockImplementation(async (...args: unknown[]) => ({
    page: [{ id: "shown" }, ...(args[2] as { page: unknown[] }).page],
  }));

  const result = await build().olderMessages(person, {
    conversationId: "c1",
    beforeId: "b",
  });

  expect(result).toEqual({
    conversationId: "c1",
    messages: [{ id: "shown" }, { id: "m1" }],
    hasMore: true,
  });
});

it("falls back to the messages when no answer details come back", async () => {
  mocks.addAnswerDetails.mockResolvedValue({});

  const result = await build().olderMessages(person, {
    conversationId: "c1",
    beforeId: "b",
  });

  expect(result.messages).toEqual([{ id: "m1" }]);
});

it("reads an older page of an overseen conversation", async () => {
  const history = vi.fn(async () => ({
    conversationId: "oc",
    messages: [],
    hasMore: false,
  }));
  const missing = async (): Promise<never> => {
    throw new ConversationError("not_found");
  };

  const result = await build({
    conversations: { views: async () => [], history: missing },
    oversight: { history },
  }).olderMessages(person, { conversationId: "oc", beforeId: "b" });

  expect(result.conversationId).toBe("oc");
  expect(history).toHaveBeenCalledWith(person, "oc", "b");
});

it("rethrows history errors it cannot answer for", async () => {
  const thrower = (error: Error) => async (): Promise<never> => {
    throw error;
  };
  const target = { conversationId: "c", beforeId: "b" };
  const oversight = { history: vi.fn() };

  await expect(
    build({
      conversations: {
        views: async () => [],
        history: thrower(new ConversationError("not_found")),
      },
    }).olderMessages(person, target),
  ).rejects.toBeInstanceOf(ConversationError);
  await expect(
    build({
      oversight,
      conversations: {
        views: async () => [],
        history: thrower(new Error("x")),
      },
    }).olderMessages(person, target),
  ).rejects.toThrow("x");
  await expect(
    build({
      oversight,
      conversations: {
        views: async () => [],
        history: thrower(new ConversationError("invalid")),
      },
    }).olderMessages(person, target),
  ).rejects.toBeInstanceOf(ConversationError);
  expect(oversight.history).not.toHaveBeenCalled();
});

it("delegates tool details and the notification digest", async () => {
  mocks.toolRead.mockResolvedValue("details");
  mocks.digestRead.mockResolvedValue("digest");
  const service = build();

  expect(await service.toolDetails(person, stub<ToolDetailsQuery>({}))).toBe(
    "details",
  );
  expect(await service.notificationDigest(person)).toBe("digest");
});

it("rejects a malformed contact list", async () => {
  const service = build();

  for (const input of ["x", Array.from({ length: 501 }, () => "u1"), ["u1", 3]])
    await expect(service.saveContacts(person, input)).rejects.toBeInstanceOf(
      AgentEmployeeError,
    );
});

it("rejects new contacts that cannot be chosen", async () => {
  const service = build({}, [{ contactId: "old" }]);

  await expect(service.saveContacts(person, ["u2"])).rejects.toBeInstanceOf(
    AgentEmployeeError,
  );
  await expect(service.saveContacts(person, ["me"])).rejects.toBeInstanceOf(
    AgentEmployeeError,
  );
});

it("saves new contacts in order and keeps the old ones", async () => {
  const fixed = new Date("2026-01-01T00:00:00.000Z");
  const service = build({ now: () => fixed }, [{ contactId: "a1" }]);

  await service.saveContacts(person, ["u1", "a1", "u1"]);

  expect(replace).toHaveBeenCalledWith(
    "me",
    new Map([["u1", "2026-01-01T00:00:00.000Z"]]),
    ["a1"],
  );
});

it("saves contacts with the real clock by default", async () => {
  await build().saveContacts(person, ["u1", "a1"]);

  const additions = (
    replace.mock.calls[0] as unknown as [string, Map<string, string>]
  )[1];
  expect([...additions.keys()]).toEqual(["u1", "a1"]);
});

it("lists groups without sessions when no session reader exists", async () => {
  mocks.groupEntries.mockReturnValue([{ id: "g2", memberIds: [] }]);

  const result = await build().directory(person);

  expect(result.groups[0]).not.toHaveProperty("agentSessions");
  expect(result.groups[0]).not.toHaveProperty("replyMode");
});
