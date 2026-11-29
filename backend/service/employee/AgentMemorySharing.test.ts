import { beforeEach, expect, it, vi } from "vitest";

import { AgentKnowledgeAccess, AgentMemorySharing } from "./AgentMemorySharing";

import type { AgentMemoryAudience } from "./AgentMemorySharing";
import type { AgentMemorySource } from "@/definition/AgentMemory";

/** A partial double of a collaborator, typed as the collaborator. */
function double<T>(partial: object): T {
  return partial as T;
}

const mocks = vi.hoisted(() => ({ logged: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));

beforeEach(() => {
  mocks.logged.mockClear();
});

const person = { id: "p", isActive: true };

it("sees a ticket the service returns", async () => {
  const access = new AgentKnowledgeAccess({
    users: double({ findById: async () => person }),
    tickets: double({ getByKey: async () => ({}) }),
    wiki: double({ canView: async () => true }),
  });

  expect(await access.canSeeTicket("p", "A-1")).toBe(true);
});

it("refuses an inactive or unknown person", async () => {
  const users = vi.fn(async () => ({ id: "p", isActive: false }));
  const access = new AgentKnowledgeAccess({
    users: double({ findById: users }),
    tickets: double({ getByKey: vi.fn() }),
    wiki: double({ canView: vi.fn() }),
  });

  expect(await access.canSeeTicket("p", "A-1")).toBe(false);
  expect(await access.canSeeWikiPage("p", "w")).toBe(false);
  users.mockResolvedValue(null as never);
  expect(await access.canSeeTicket("p", "A-1")).toBe(false);
});

it("counts a refused ticket as not visible", async () => {
  const getByKey = vi.fn(async () => {
    throw new Error("forbidden");
  });
  const access = new AgentKnowledgeAccess({
    users: double({ findById: async () => person }),
    tickets: double({ getByKey }),
    wiki: double({ canView: vi.fn() }),
  });

  expect(await access.canSeeTicket("p", "A-1")).toBe(false);

  getByKey.mockImplementation(async () => {
    throw "odd";
  });
  await expect(access.canSeeTicket("p", "A-1")).rejects.toBe("odd");
});

it("asks the wiki and logs its failures", async () => {
  const canView = vi.fn(async () => true);
  const access = new AgentKnowledgeAccess({
    users: double({ findById: async () => person }),
    tickets: double({ getByKey: vi.fn() }),
    wiki: double({ canView }),
  });

  expect(await access.canSeeWikiPage("p", "w")).toBe(true);

  canView.mockRejectedValue(new Error("down"));
  expect(await access.canSeeWikiPage("p", "w")).toBe(false);
  expect(mocks.logged).toHaveBeenCalledTimes(1);
});

interface Setup {
  readonly sharing: AgentMemorySharing;
  readonly isConfidential: ReturnType<typeof vi.fn>;
  readonly conversationPeople: ReturnType<typeof vi.fn>;
  readonly canSeeTicket: ReturnType<typeof vi.fn>;
  readonly canSeeWikiPage: ReturnType<typeof vi.fn>;
}

function setup(withVisibility = true): Setup {
  const isConfidential = vi.fn(
    async (_: string, chat: { kind: string }) => chat.kind === "never",
  );
  const conversationPeople = vi.fn(async () => ["a", "b"]);
  const canSeeTicket = vi.fn(async () => true);
  const canSeeWikiPage = vi.fn(async () => true);
  const sharing = new AgentMemorySharing({
    store: double({
      chats: () => ({ isConfidential, conversationPeople }),
    }),
    visibility: withVisibility ? { canSeeTicket, canSeeWikiPage } : undefined,
  });
  return {
    sharing,
    isConfidential,
    conversationPeople,
    canSeeTicket,
    canSeeWikiPage,
  };
}

function audience(
  people: string[],
  chat: AgentMemoryAudience["chat"] = {
    kind: "conversation",
    conversationId: "here",
  },
): AgentMemoryAudience {
  return { agentId: "agent", chat, people };
}

function item(source: AgentMemorySource | null): {
  source: AgentMemorySource | null;
} {
  return { source };
}

const noRefs = { tickets: [], wikiPages: [] };

it("uses a sourceless item only for a single person", async () => {
  const { sharing } = setup();
  const items = [item(null)];

  expect(await sharing.filter(audience(["a"]), items)).toEqual(items);
  expect(await sharing.filter(audience(["a", "b"]), items)).toEqual([]);
});

it("uses knowledge of the same chat", async () => {
  const { sharing, isConfidential } = setup();
  const items = [
    item({ chat: { kind: "conversation", conversationId: "here" }, ...noRefs }),
  ];

  expect(await sharing.filter(audience(["a", "b"]), items)).toEqual(items);
  expect(isConfidential).not.toHaveBeenCalled();
});

it("holds back a confidential chat, remembering the answer", async () => {
  const { sharing, isConfidential } = setup();
  isConfidential.mockResolvedValue(true);
  const source = {
    chat: { kind: "person", personId: "a" },
    ...noRefs,
  } as const;

  expect(
    await sharing.filter(audience(["a"]), [item(source), item(source)]),
  ).toEqual([]);
  expect(isConfidential).toHaveBeenCalledTimes(1);
});

it("shares between chats of the same people", async () => {
  const { sharing, conversationPeople } = setup();
  const source = {
    chat: { kind: "conversation", conversationId: "other" },
    ...noRefs,
  } as const;
  const items = [item(source), item(source)];

  expect(await sharing.filter(audience(["a", "b"]), items)).toEqual(items);
  expect(conversationPeople).toHaveBeenCalledTimes(1);
  expect(await sharing.filter(audience(["a", "c"]), items)).toEqual([]);
  expect(await sharing.filter(audience([]), items)).toEqual([]);
});

it("shares a direct chat with its person only", async () => {
  const { sharing } = setup();
  const items = [item({ chat: { kind: "person", personId: "a" }, ...noRefs })];

  expect(await sharing.filter(audience(["a"], null), items)).toEqual(items);
  expect(await sharing.filter(audience(["a", "b"], null), items)).toEqual([]);
});

it("shares by references every person may see", async () => {
  const { sharing, canSeeTicket, canSeeWikiPage } = setup();
  const items = [
    item({ chat: null, tickets: ["A-1"], wikiPages: ["w"] }),
    item({ chat: null, tickets: ["A-1"], wikiPages: [] }),
  ];

  expect(await sharing.filter(audience(["a", "b"]), items)).toEqual(items);
  expect(canSeeTicket).toHaveBeenCalledTimes(2);
  expect(canSeeWikiPage).toHaveBeenCalledTimes(2);
});

it("holds back references a person may not see", async () => {
  const { sharing, canSeeTicket, canSeeWikiPage } = setup();
  canSeeTicket.mockResolvedValue(false);
  const ticket = item({ chat: null, tickets: ["A-1"], wikiPages: [] });
  const wiki = item({ chat: null, tickets: [], wikiPages: ["w"] });

  expect(await sharing.filter(audience(["a"]), [ticket])).toEqual([]);

  canSeeWikiPage.mockResolvedValue(false);
  expect(await sharing.filter(audience(["a"]), [wiki])).toEqual([]);
});

it("falls back to references of a chat that does not match", async () => {
  const { sharing } = setup();
  const other = {
    chat: { kind: "conversation", conversationId: "other" },
    tickets: ["A-1"],
    wikiPages: [],
  } as const;

  expect(await sharing.filter(audience(["a", "c"]), [item(other)])).toEqual([
    item(other),
  ]);
});

it("shares no reference without visibility or people", async () => {
  const items = [item({ chat: null, tickets: ["A-1"], wikiPages: [] })];

  expect(await setup(false).sharing.filter(audience(["a"]), items)).toEqual([]);
  expect(await setup().sharing.filter(audience([]), items)).toEqual([]);
});
