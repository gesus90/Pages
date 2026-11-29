import { expect, it, vi } from "vitest";

import { ChatNotificationDigestReader } from "./ChatNotificationDigest";

import type { User } from "@/definition/User";

/** A partial double of a collaborator, typed as the collaborator. */
function double<T>(partial: object): T {
  return partial as T;
}

const viewer = { id: "me" } as unknown as User;

function user(id: string, overrides: object = {}): User {
  return { id, displayName: `N-${id}`, ...overrides } as unknown as User;
}

function message(id: string, senderId: string, overrides: object = {}): object {
  return {
    id,
    sender: { id: senderId, name: `S-${senderId}`, kind: "human" },
    createdAt: "2026-01-01 10:00:00",
    text: "  hello \n  world  ",
    clientMessageId: "x",
    ...overrides,
  };
}

function view(
  id: string,
  kind: "direct" | "group",
  members: { id: string; kind: string }[],
  overrides: object = {},
): object {
  return {
    summary: {
      id,
      kind,
      name: `C-${id}`,
      members,
      isMuted: false,
      unreadCount: 0,
      lastMessage: null,
      lastActivityAt: "t",
      ...overrides,
    },
  };
}

interface Options {
  users?: User[];
  contacts?: { contactId: string }[];
  groups?: { id: string; name: string }[];
  views?: object[];
  session?: { sessionId: string } | null;
  newest?: object[];
}

async function read(options: Options): Promise<unknown> {
  const reader = new ChatNotificationDigestReader({
    store: double({
      contacts: () => ({ list: async () => options.contacts ?? [] }),
      groups: () => ({ list: async () => options.groups ?? [] }),
      conversations: () => ({ find: async () => options.session ?? null }),
    }),
    users: double({ findAll: async () => options.users ?? [] }),
    messages: double({
      newestMessages: vi.fn(async () => options.newest ?? []),
    }),
    conversations: double({
      views: async (_: User, filter: { withMessages: () => boolean }) => {
        expect(filter.withMessages()).toBe(false);
        return options.views ?? [];
      },
    }),
  });
  return reader.read(viewer);
}

it("reads an empty digest", async () => {
  expect(await read({})).toEqual({ entries: [] });
});

it("describes a person with and without a conversation", async () => {
  const digest = await read({
    users: [
      viewer,
      user("p1", { avatarType: "image", avatarImageUrl: "/a.png" }),
      user("p2"),
    ],
    contacts: [{ contactId: "p1" }, { contactId: "p2" }, { contactId: "gone" }],
    views: [
      view(
        "c1",
        "direct",
        [
          { id: "me", kind: "human" },
          { id: "p1", kind: "human" },
        ],
        {
          isMuted: true,
          unreadCount: 3,
          lastMessage: message("m1", "p1", { voice: {}, notice: "n" }),
        },
      ),
    ],
  });

  expect(digest).toEqual({
    entries: [
      {
        chat: { kind: "participant", id: "p1" },
        name: "N-p1",
        avatarImageUrl: "/a.png",
        isMuted: true,
        conversationId: "c1",
        unreadCount: 3,
        latest: {
          id: "m1",
          authorId: "p1",
          author: { name: "S-p1", kind: "human" },
          createdAt: "2026-01-01T10:00:00.000Z",
          preview: "hello world",
          isVoice: true,
          isNotice: true,
        },
      },
      {
        chat: { kind: "participant", id: "p2" },
        name: "N-p2",
        avatarImageUrl: null,
        isMuted: false,
        conversationId: null,
        unreadCount: 0,
        latest: null,
      },
    ],
  });
});

it("shows the own message without an author and keeps unreadable times", async () => {
  const digest = (await read({
    users: [user("p1")],
    views: [
      view(
        "c1",
        "direct",
        [
          { id: "me", kind: "human" },
          { id: "p1", kind: "human" },
        ],
        { lastMessage: message("m1", "me", { createdAt: "garbage" }) },
      ),
    ],
  })) as { entries: { latest: object }[] };

  expect(digest.entries[0]?.latest).toMatchObject({
    authorId: null,
    author: null,
    createdAt: "garbage",
    isVoice: false,
    isNotice: false,
  });
});

it("lists groups with the name of the own list", async () => {
  const digest = (await read({
    groups: [{ id: "g1", name: "Mine" }],
    views: [
      view("g1", "group", [], { unreadCount: 2, isMuted: true }),
      view("g2", "group", []),
    ],
  })) as { entries: { name: string; latest: null }[] };

  expect(digest.entries.map((entry) => entry.name)).toEqual(["Mine", "C-g2"]);
  expect(digest.entries[0]?.latest).toBeNull();
});

it("ignores conversations of unknown or odd partners", async () => {
  const digest = await read({
    users: [user("p1")],
    views: [
      view("c1", "direct", [{ id: "me", kind: "human" }]),
      view("c2", "direct", [
        { id: "me", kind: "human" },
        { id: "x", kind: "agent" },
      ]),
    ],
  });

  expect(digest).toEqual({ entries: [] });
});

const agent = user("ag", { isAgent: true });

it("describes an agent without any conversation", async () => {
  const digest = (await read({
    users: [agent],
    contacts: [{ contactId: "ag" }],
  })) as {
    entries: object[];
  };

  expect(digest.entries[0]).toMatchObject({
    isMuted: false,
    conversationId: null,
    unreadCount: 0,
    latest: null,
  });
});

it("reads the newest session message of an agent", async () => {
  const base = {
    users: [agent],
    contacts: [{ contactId: "ag" }],
    session: { sessionId: "s" },
  };
  const answer = (await read({
    ...base,
    newest: [
      {
        id: "n1",
        role: "assistant",
        createdAt: "2026-01-01 10:00:00",
        content: "Hi\n there",
      },
    ],
  })) as { entries: { latest: object }[] };
  const own = (await read({
    ...base,
    newest: [
      {
        id: "n2",
        role: "user",
        createdAt: "2026-01-01 10:00:00",
        content: "Q",
      },
    ],
  })) as { entries: { latest: object }[] };

  expect(answer.entries[0]?.latest).toEqual({
    id: "n1",
    authorId: "ag",
    author: { name: "N-ag", kind: "agent" },
    createdAt: "2026-01-01T10:00:00.000Z",
    preview: "Hi there",
    isVoice: false,
    isNotice: false,
  });
  expect(own.entries[0]?.latest).toMatchObject({
    authorId: null,
    author: null,
  });
  expect(
    ((await read({ ...base, newest: [] })) as { entries: { latest: null }[] })
      .entries[0]?.latest,
  ).toBeNull();
});

it("prefers the later of the session and the written message", async () => {
  const agentView = (lastMessage: object): object =>
    view(
      "c",
      "direct",
      [
        { id: "me", kind: "human" },
        { id: "ag", kind: "agent" },
      ],
      { unreadCount: 4, lastMessage },
    );
  const base = {
    users: [agent],
    session: { sessionId: "s" },
    newest: [
      {
        id: "n",
        role: "assistant",
        createdAt: "2026-01-01 10:00:00",
        content: "s",
      },
    ],
  };
  const later = (await read({
    ...base,
    views: [
      agentView(
        message("w", "ag", {
          createdAt: "2026-01-01 11:00:00",
          notice: "session_event",
        }),
      ),
    ],
  })) as { entries: { latest: { id: string }; unreadCount: number }[] };
  const earlier = (await read({
    ...base,
    views: [
      agentView(
        message("w", "ag", {
          createdAt: "2026-01-01 09:00:00",
          notice: "session_event",
        }),
      ),
    ],
  })) as { entries: { latest: { id: string } }[] };
  const hidden = (await read({
    ...base,
    views: [agentView(message("w", "ag"))],
  })) as { entries: { latest: { id: string } }[] };
  const only = (await read({
    users: [agent],
    views: [agentView(message("w", "ag", { notice: "session_event" }))],
  })) as { entries: { latest: { id: string } }[] };

  expect(later.entries[0]?.latest.id).toBe("w");
  expect(later.entries[0]?.unreadCount).toBe(4);
  expect(earlier.entries[0]?.latest.id).toBe("n");
  expect(hidden.entries[0]?.latest.id).toBe("n");
  expect(only.entries[0]?.latest.id).toBe("w");
});

it("ignores a direct conversation with an agent that wrote nothing", async () => {
  const digest = (await read({
    users: [agent],
    views: [
      view("c", "direct", [
        { id: "me", kind: "human" },
        { id: "ag", kind: "agent" },
      ]),
    ],
  })) as { entries: unknown[] };

  expect(digest.entries).toEqual([]);
});
