import { expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";
import { CONVERSATION_CONTEXT_READ_LIMITS } from "@/definition/ConversationObserver";
import { ROLE } from "@/definition/Role";

import { ConversationContextReader } from "./ConversationContextReader";
import { ConversationAccounts } from "./ConversationDirectory";

import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type { StoredGroupContext } from "@/backend/database/repositories/conversation/ConversationGroupContextRepository";
import type { ConversationRecord } from "@/backend/database/repositories/conversation/ConversationRepository";
import type { ConversationContextReaderDependencies } from "./ConversationContextReader";
import type { ConversationAccount } from "./ConversationDirectory";
import type { ConversationObserverStatus } from "@/definition/ConversationObserver";
import type { User } from "@/definition/User";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
  logEvent: vi.fn(),
}));

const NOW = "2026-01-01T00:00:00.000Z";

function userOf(id: string, isAgent: boolean, isActive = true): User {
  return {
    id,
    username: id,
    displayName: id,
    role: ROLE.EMPLOYEE,
    isActive,
    mustChangePassword: false,
    isAgent,
  };
}

function accountOf(user: User): readonly [string, ConversationAccount] {
  return [
    user.id,
    {
      user,
      participant: {
        id: user.id,
        kind: user.isAgent === true ? ("agent" as const) : ("human" as const),
        name: `Name ${user.id}`,
        color: null,
      },
      role: "",
      isAvailable: true,
    },
  ];
}

const accounts = new ConversationAccounts(
  new Map([
    accountOf(userOf("alice", false)),
    accountOf(userOf("agent", true)),
    accountOf(userOf("sleeper", true, false)),
  ]),
);

const group: ConversationRecord = {
  id: "c1",
  kind: "group",
  name: "Team",
  lastActivityAt: NOW,
  isMuted: false,
  unreadCount: 0,
};

function contextOf(
  overrides: Partial<StoredGroupContext> = {},
): StoredGroupContext {
  return {
    conversationId: "c1",
    summary: "Summary",
    decisions: ["d"],
    openItems: ["o"],
    responsibilities: ["r"],
    sources: [{ fromSequence: 1, toSequence: 5, messageIds: ["m1"] }],
    throughSequence: 5,
    hasExcerpts: true,
    status: "current",
    errorCode: null,
    revision: 1,
    updatedAt: NOW,
    attemptedAt: NOW,
    ...overrides,
  };
}

function messageOf(
  sequence: number,
  text: string,
  senderId = "alice",
): StoredConversationMessage {
  return {
    id: `m${String(sequence)}`,
    sequence,
    conversationId: "c1",
    senderId,
    clientMessageId: "x",
    text,
    mentions: [],
    createdAt: NOW,
    voice: null,
    notice: null,
  };
}

interface Setup {
  readonly conversation?: ConversationRecord | null;
  readonly context?: StoredGroupContext | null;
  readonly isSourceCurrent?: boolean;
  readonly pending?: number;
  readonly page?: readonly StoredConversationMessage[];
  readonly observer?: () => Promise<ConversationObserverStatus>;
}

interface ReaderSetup {
  readonly reader: ConversationContextReader;
  readonly dependencies: ConversationContextReaderDependencies;
}

function setup(options: Setup = {}): ReaderSetup {
  const dependencies: ConversationContextReaderDependencies = {
    conversations: {
      findForMember: vi.fn(() =>
        Promise.resolve(
          options.conversation === undefined ? group : options.conversation,
        ),
      ),
    },
    messages: {
      contentAfter: vi.fn(() => Promise.resolve([...(options.page ?? [])])),
    },
    contexts: {
      find: vi.fn(() =>
        Promise.resolve(
          options.context === undefined ? contextOf() : options.context,
        ),
      ),
      pendingCount: vi.fn(() => Promise.resolve(options.pending ?? 0)),
      isSourceCurrent: vi.fn(() =>
        Promise.resolve(options.isSourceCurrent ?? true),
      ),
    },
    directory: { read: vi.fn(() => Promise.resolve(accounts)) },
    ...(options.observer === undefined
      ? {}
      : { observer: { status: vi.fn(options.observer) } }),
  };
  return { reader: new ConversationContextReader(dependencies), dependencies };
}

const person = userOf("alice", false);

it("refuses an ID that is no non-empty string", async () => {
  const { reader } = setup();

  await expect(reader.forMember(person, 7)).rejects.toMatchObject({
    code: "invalid",
  });
  await expect(reader.forMember(person, "")).rejects.toMatchObject({
    code: "invalid",
  });
});

it("hides a conversation that is no group of the member", async () => {
  await expect(
    setup({ conversation: null }).reader.forMember(person, "c1"),
  ).rejects.toMatchObject({ code: "not_found" });
  await expect(
    setup({ conversation: { ...group, kind: "direct" } }).reader.forMember(
      person,
      "c1",
    ),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("shows a current summary to a member", async () => {
  const { reader } = setup();

  await expect(reader.forMember(person, "c1")).resolves.toEqual({
    conversationId: "c1",
    status: "current",
    summary: "Summary",
    decisions: ["d"],
    openItems: ["o"],
    responsibilities: ["r"],
    updatedAt: NOW,
    throughSequence: 5,
    pendingMessages: 0,
    hasExcerpts: true,
    sources: [{ fromSequence: 1, toSequence: 5, messageIds: ["m1"] }],
    errorCode: null,
  });
});

it("marks a summary behind while messages are pending", async () => {
  const { reader, dependencies } = setup({
    context: contextOf({ status: "behind" }),
    pending: 3,
  });

  await expect(reader.view("c1")).resolves.toMatchObject({
    status: "behind",
    pendingMessages: 3,
  });
  expect(dependencies.contexts.pendingCount).toHaveBeenCalledWith("c1", 5);
});

it("voids a summary whose source changed", async () => {
  const { reader } = setup({ isSourceCurrent: false, pending: 2 });
  const prompt = await reader.promptContext("c1");

  expect(prompt.context).toBeNull();
  expect(prompt.view).toMatchObject({
    status: "rebuilding",
    summary: "",
    errorCode: "source_changed",
    pendingMessages: 2,
  });
});

it("reports no context as unavailable", async () => {
  const { reader, dependencies } = setup({ context: null, pending: 4 });
  const prompt = await reader.promptContext("c1");

  expect(prompt.context).toBeNull();
  expect(prompt.view).toMatchObject({
    status: "unavailable",
    errorCode: null,
    pendingMessages: 4,
    throughSequence: 0,
  });
  expect(dependencies.contexts.pendingCount).toHaveBeenCalledWith("c1", 0);
  expect(dependencies.contexts.isSourceCurrent).not.toHaveBeenCalled();
});

it("keeps the status and error of a stored context without a summary", async () => {
  const rebuilding = await setup({
    context: contextOf({ status: "rebuilding", throughSequence: 0 }),
  }).reader.view("c1");
  const failed = await setup({
    context: contextOf({
      status: "unavailable",
      errorCode: "model_failed",
    }),
  }).reader.view("c1");
  const empty = await setup({
    context: contextOf({ status: "current", throughSequence: 0 }),
  }).reader.view("c1");

  expect(rebuilding.status).toBe("rebuilding");
  expect(failed).toMatchObject({
    status: "unavailable",
    errorCode: "model_failed",
    summary: "",
  });
  expect(empty.status).toBe("unavailable");
});

it("adds the status of the observer to the view of a member", async () => {
  const status: ConversationObserverStatus = {
    consecutiveFailures: 2,
    lastFailure: null,
  };
  const { reader } = setup({ observer: () => Promise.resolve(status) });

  await expect(reader.forMember(person, "c1")).resolves.toMatchObject({
    observer: status,
  });
});

it("leaves the observer out where none records it", async () => {
  const view = await setup().reader.forMember(person, "c1");

  expect(view).not.toHaveProperty("observer");
});

it("stays readable when the observer status cannot be read", async () => {
  const failure = new Error("down");
  const { reader } = setup({ observer: () => Promise.reject(failure) });

  await expect(reader.forMember(person, "c1")).resolves.not.toHaveProperty(
    "observer",
  );
  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationContextReader",
    failure,
  );
});

it("refuses a malformed read of an agent", async () => {
  const { reader } = setup();

  for (const input of [
    null,
    {},
    { conversationId: "c1", extra: true },
    { conversationId: "c1", limit: 0 },
    { conversationId: "c1", afterSequence: -1 },
  ])
    await expect(reader.readForAgent("agent", input)).rejects.toMatchObject({
      code: "invalid",
    });
});

it("refuses an unknown, inactive or non-agent account", async () => {
  const { reader } = setup();

  for (const agentId of ["ghost", "sleeper", "alice"])
    await expect(
      reader.readForAgent(agentId, { conversationId: "c1" }),
    ).rejects.toMatchObject({ code: "forbidden" });
});

it("hides a conversation the agent is no group member of", async () => {
  await expect(
    setup({ conversation: null }).reader.readForAgent("agent", {
      conversationId: "c1",
    }),
  ).rejects.toMatchObject({ code: "not_found" });
  await expect(
    setup({ conversation: { ...group, kind: "direct" } }).reader.readForAgent(
      "agent",
      { conversationId: "c1" },
    ),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("reads the messages after the summary with the default page", async () => {
  const { reader, dependencies } = setup({
    page: [messageOf(6, "hello"), messageOf(7, "Bearer abc", "agent")],
  });

  const result = await reader.readForAgent("agent", { conversationId: "c1" });

  expect(dependencies.messages.contentAfter).toHaveBeenCalledWith(
    "c1",
    5,
    CONVERSATION_CONTEXT_READ_LIMITS.messages + 1,
  );
  expect(result).toMatchObject({
    conversationId: "c1",
    groupName: "Team",
    nextAfterSequence: 7,
    hasMore: false,
    messages: [
      { sequence: 6, author: "Name alice", authorKind: "human", text: "hello" },
      { sequence: 7, authorKind: "agent", isExcerpt: false },
    ],
  });
});

it("honors the cursor and limit and tells that more follow", async () => {
  const { reader, dependencies } = setup({
    page: [messageOf(11, "a"), messageOf(12, "b")],
  });

  const result = await reader.readForAgent("agent", {
    conversationId: "c1",
    afterSequence: 10,
    limit: 1,
  });

  expect(dependencies.messages.contentAfter).toHaveBeenCalledWith("c1", 10, 2);
  expect(result).toMatchObject({ nextAfterSequence: 11, hasMore: true });
});

it("keeps the cursor when no message follows", async () => {
  const result = await setup().reader.readForAgent("agent", {
    conversationId: "c1",
    afterSequence: 9,
  });

  expect(result).toMatchObject({ messages: [], nextAfterSequence: 9 });
});

it("cuts a page at the character budget", async () => {
  const limit = CONVERSATION_CONTEXT_READ_LIMITS.characters;
  const { reader } = setup({
    page: [messageOf(6, "x".repeat(limit + 5)), messageOf(7, "second")],
  });

  const result = await reader.readForAgent("agent", { conversationId: "c1" });

  expect(result).toMatchObject({
    messages: [{ sequence: 6, isExcerpt: true }],
    nextAfterSequence: 6,
    hasMore: true,
  });
});
