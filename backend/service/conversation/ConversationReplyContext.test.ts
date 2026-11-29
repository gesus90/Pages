import { expect, it, vi } from "vitest";

import { ConversationDeliveryRepository } from "@/backend/database/repositories/conversation/ConversationDeliveryRepository";
import { ConversationError } from "@/backend/error/ConversationError";

import { ConversationAccounts } from "./ConversationDirectory";
import { ConversationReplyContext } from "./ConversationReplyContext";

import type { StoredGroupContext } from "@/backend/database/repositories/conversation/ConversationGroupContextRepository";
import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type { ConversationKind } from "@/definition/Conversation";
import type { ConversationGroupContextView } from "@/definition/ConversationObserver";
import type { User } from "@/definition/User";
import type { ConversationAccount } from "./ConversationDirectory";
import type {
  ConversationReplyJob,
  ConversationReplyRunnerDependencies,
} from "./ConversationReplyTypes";

const TIME = "2026-02-03T04:05:06.000Z";

function user(id: string, isAgent: boolean): User {
  return {
    id,
    username: id,
    displayName: id.toUpperCase(),
    role: "employee",
    isActive: true,
    mustChangePassword: false,
    ...(isAgent ? { isAgent: true } : {}),
  };
}

function account(id: string, isAgent: boolean): ConversationAccount {
  return {
    user: user(id, isAgent),
    participant: {
      id,
      kind: isAgent ? "agent" : "human",
      name: `Name ${id}`,
      color: null,
    },
    role: "",
    isAvailable: true,
  };
}

const ACCOUNTS = new ConversationAccounts(
  new Map([
    ["u1", account("u1", false)],
    ["a1", account("a1", true)],
  ]),
);

function message(sequence: number): StoredConversationMessage {
  return {
    id: `m${String(sequence)}`,
    sequence,
    conversationId: "c1",
    senderId: "u1",
    clientMessageId: `m${String(sequence)}`,
    text: `text ${String(sequence)}`,
    mentions: [],
    createdAt: TIME,
    voice: null,
    notice: null,
  };
}

function job(kind: ConversationKind): ConversationReplyJob {
  return {
    round: {
      originMessageId: "m3",
      conversation: {
        id: "c1",
        kind,
        name: "Team",
        lastActivityAt: TIME,
        isMuted: false,
        unreadCount: 0,
      },
      memberIds: ["u1", "a1"],
      person: user("u1", false),
    },
    agentId: "a1",
    trigger: "mention",
    triggerMessageId: "m3",
    reason: "reason",
  };
}

function groupContext(throughSequence: number): StoredGroupContext {
  return {
    conversationId: "c1",
    summary: "the summary",
    decisions: [],
    openItems: [],
    responsibilities: [],
    sources: [],
    throughSequence,
    hasExcerpts: false,
    status: "current",
    errorCode: null,
    revision: 1,
    updatedAt: TIME,
    attemptedAt: null,
  };
}

function idleDatabase(): {
  readonly query: ReturnType<typeof vi.fn<() => Promise<never[]>>>;
  readonly execute: ReturnType<typeof vi.fn<() => Promise<undefined>>>;
} {
  return {
    query: vi.fn(async () => []),
    execute: vi.fn(async () => undefined),
  };
}

function setup(
  options: {
    readonly isMember?: boolean;
    readonly pages?: readonly (readonly StoredConversationMessage[])[];
    readonly context?: StoredGroupContext | null;
  } = {},
): {
  readonly reader: ConversationReplyContext;
  readonly dependencies: ConversationReplyRunnerDependencies;
  readonly history: ReturnType<typeof vi.fn>;
} {
  const pages = [...(options.pages ?? [[message(3), message(2), message(1)]])];
  const history = vi.fn(async (): Promise<StoredConversationMessage[]> => [
    ...(pages.shift() ?? []),
  ]);
  const view: ConversationGroupContextView = {
    conversationId: "c1",
    status: "unavailable",
    summary: "",
    decisions: [],
    openItems: [],
    responsibilities: [],
    updatedAt: null,
    throughSequence: 0,
    pendingMessages: 0,
    hasExcerpts: false,
    sources: [],
    errorCode: null,
  };
  const dependencies: ConversationReplyRunnerDependencies = {
    conversations: {
      findForMember: vi.fn(async () =>
        options.isMember === false ? null : job("group").round.conversation,
      ),
    },
    messages: {
      find: vi.fn(),
      history,
      insert: vi.fn(),
      contextCount: vi.fn(async () => 7),
    },
    directory: { read: vi.fn(async () => ACCOUNTS) },
    runner: { answer: vi.fn() },
    rounds: {
      setTargetState: vi.fn(),
      deliveries: new ConversationDeliveryRepository(idleDatabase()),
    },
    contexts: {
      promptContext: vi.fn(async () => ({
        context: options.context ?? null,
        view,
      })),
    },
    events: { publish: vi.fn() },
    publisher: { publish: vi.fn() },
    agentFiles: { select: vi.fn(), open: vi.fn() },
    attachments: {
      stage: vi.fn(),
      bind: vi.fn(),
      release: vi.fn(),
      open: vi.fn(),
    },
    content: { describe: vi.fn(async () => new Map()) },
  };
  return {
    reader: new ConversationReplyContext(dependencies),
    dependencies,
    history,
  };
}

function round(
  kind: ConversationKind,
  afterSequence: number | null,
  deliveredThrough = 0,
): Parameters<ConversationReplyContext["forTurn"]>[0] {
  return {
    job: job(kind),
    agent: user("a1", true),
    accounts: ACCOUNTS,
    answered: message(3),
    origin: message(3),
    afterSequence,
    deliveredThrough,
  };
}

it("refuses a turn when the agent is no member any more", async () => {
  const { reader } = setup({ isMember: false });

  await expect(reader.forTurn(round("group", null))).rejects.toThrow(
    new ConversationError("not_found"),
  );
});

it("opens a direct conversation with its bounded history", async () => {
  const { reader, dependencies } = setup();

  const turn = await reader.forTurn(round("direct", null));

  expect(turn.throughSequence).toBe(3);
  expect(turn.attachments).toEqual([]);
  expect(turn.prompt).toContain("text 3");
  expect(dependencies.contexts.promptContext).not.toHaveBeenCalled();
  expect(dependencies.messages.contextCount).toHaveBeenCalledWith("c1", {
    afterSequence: 0,
    throughSequence: 3,
  });
});

it("opens a group with its stored context when the context is not newer", async () => {
  const { reader, dependencies } = setup({ context: groupContext(2) });

  const turn = await reader.forTurn(round("group", null));

  expect(turn.prompt).toContain("the summary");
  expect(dependencies.messages.contextCount).toHaveBeenCalledWith("c1", {
    afterSequence: 2,
    throughSequence: 3,
  });
});

it("ignores a stored context that is newer than the messages", async () => {
  const { reader, dependencies } = setup({ context: groupContext(9) });

  const turn = await reader.forTurn(round("group", null));

  expect(turn.prompt).not.toContain("the summary");
  expect(dependencies.messages.contextCount).toHaveBeenCalledWith("c1", {
    afterSequence: 0,
    throughSequence: 3,
  });
});

it("counts a context less group as opening with no earlier context", async () => {
  const { reader, dependencies } = setup({ context: null, pages: [[]] });

  const turn = await reader.forTurn(round("group", null));

  expect(turn.throughSequence).toBe(3);
  expect(dependencies.messages.contextCount).toHaveBeenCalledWith("c1", {
    afterSequence: 0,
    throughSequence: 3,
  });
});

it("delivers only the news to a continued session and skips the stored context", async () => {
  const { reader, dependencies, history } = setup({
    pages: [[message(5), message(4), message(3)]],
    context: groupContext(1),
  });

  const turn = await reader.forTurn(round("group", 3));

  expect(turn.throughSequence).toBe(5);
  expect(turn.prompt).toContain("text 4");
  expect(dependencies.contexts.promptContext).not.toHaveBeenCalled();
  expect(dependencies.messages.contextCount).not.toHaveBeenCalled();
  expect(history).toHaveBeenCalledTimes(1);
});

it("hands a kept session the inbox of the messages it did not receive", async () => {
  const { reader, dependencies } = setup({
    pages: [[message(5), message(4), message(3)]],
  });

  const turn = await reader.forTurn(round("group", null, 3));

  expect(turn.prompt).toContain("text 4");
  expect(dependencies.contexts.promptContext).not.toHaveBeenCalled();
  expect(dependencies.messages.contextCount).not.toHaveBeenCalled();
});

it("reads further pages until the position of the session is reached", async () => {
  const first = Array.from({ length: 20 }, (_, index) => message(40 - index));
  const second = Array.from({ length: 20 }, (_, index) => message(20 - index));
  const { reader, history } = setup({ pages: [first, second] });

  const turn = await reader.forTurn(round("group", 10));

  expect(turn.throughSequence).toBe(40);
  expect(history).toHaveBeenNthCalledWith(1, "c1", null, 20);
  expect(history).toHaveBeenNthCalledWith(2, "c1", 21, 20);
  expect(history).toHaveBeenCalledTimes(2);
});

it("stops reading when a page ends before the position of the session", async () => {
  const first = Array.from({ length: 20 }, (_, index) => message(40 - index));
  const second = [message(20), message(19)];
  const { reader, history } = setup({ pages: [first, second] });

  await reader.forTurn(round("group", 10));

  expect(history).toHaveBeenCalledTimes(2);
});

it("stops reading when the history is exhausted", async () => {
  const first = Array.from({ length: 20 }, (_, index) => message(40 - index));
  const { reader, history } = setup({ pages: [first, []] });

  const turn = await reader.forTurn(round("group", 10));

  expect(turn.throughSequence).toBe(40);
  expect(history).toHaveBeenCalledTimes(2);
});

it("stops reading at the position of the session", async () => {
  const first = Array.from({ length: 20 }, (_, index) => message(40 - index));
  const { reader, history } = setup({ pages: [first] });

  await reader.forTurn(round("group", 21));

  expect(history).toHaveBeenCalledTimes(1);
});
