import { beforeEach, expect, it, vi } from "vitest";

import { ConversationObserverError } from "@/backend/error/ConversationObserverError";
import { logCaughtError } from "@/backend/logging/Logger";
import { CONVERSATION_SUMMARY_LIMITS } from "@/definition/ConversationObserver";

import { ConversationGroupSummaries } from "./ConversationGroupSummaries";

import type { Mock } from "vitest";
import type { ConversationGroupSummariesDependencies } from "./ConversationGroupSummaries";
import type { ConversationAccount } from "./ConversationDirectory";
import type { StoredGroupContext } from "@/backend/database/repositories/conversation/ConversationGroupContextRepository";
import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type { ConversationSummarySource } from "@/definition/ConversationObserver";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const NOW = new Date("2026-03-04T12:00:00.000Z");
const ANSWER = JSON.stringify({
  summary: "Stand",
  decisions: ["d"],
  openItems: [],
  responsibilities: [],
});

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function messageOf(
  sequence: number,
  overrides: Record<string, unknown> = {},
): StoredConversationMessage {
  return doubleOf<StoredConversationMessage>({
    id: `m${String(sequence)}`,
    sequence,
    senderId: "p1",
    createdAt: "2026-03-04T05:06:07.000Z",
    text: `text ${String(sequence)}`,
    notice: null,
    voice: null,
    ...overrides,
  });
}

function storedOf(overrides: Record<string, unknown> = {}): StoredGroupContext {
  return doubleOf<StoredGroupContext>({
    conversationId: "c1",
    summary: "old",
    decisions: [],
    openItems: [],
    responsibilities: [],
    sources: [],
    throughSequence: 5,
    hasExcerpts: false,
    status: "current",
    errorCode: null,
    revision: 3,
    updatedAt: "2026-03-04T10:00:00.000Z",
    attemptedAt: "2026-03-04T10:00:00.000Z",
    ...overrides,
  });
}

function accountOf(
  id: string,
  overrides: { isAgent?: boolean; isAvailable?: boolean } = {},
): ConversationAccount {
  return doubleOf<ConversationAccount>({
    user: { id, isAgent: overrides.isAgent },
    participant: {
      id,
      kind: overrides.isAgent === true ? "agent" : "human",
      name: id,
      color: null,
    },
    isAvailable: overrides.isAvailable ?? true,
  });
}

interface Options {
  stored?: StoredGroupContext | null;
  page?: StoredConversationMessage[];
  answer?: string | Error;
  accounts?: Record<string, ConversationAccount>;
  conversationKind?: "group" | "direct" | null;
  pending?: number;
  isSaved?: boolean;
  candidates?: string[];
  changed?: string[];
  hasNow?: boolean;
}

type Dependencies = ConversationGroupSummariesDependencies;
type Mocked<Dependency> = {
  readonly [Key in keyof Dependency]: Dependency[Key] extends (
    ...args: infer Args
  ) => infer Result
    ? Mock<(...args: Args) => Result>
    : never;
};

interface Harness {
  readonly summaries: ConversationGroupSummaries;
  readonly contexts: Mocked<Dependencies["contexts"]>;
  readonly messages: Mocked<Dependencies["messages"]>;
  readonly rounds: Mocked<Dependencies["rounds"]>;
  readonly model: Mocked<Dependencies["model"]>;
}

function contextsOf(options: Options): Mocked<Dependencies["contexts"]> {
  return {
    find: vi.fn<Dependencies["contexts"]["find"]>(
      async () => ("stored" in options ? options.stored : null) ?? null,
    ),
    saveSummary: vi.fn<Dependencies["contexts"]["saveSummary"]>(
      async () => options.isSaved ?? true,
    ),
    recordFailure: vi.fn<Dependencies["contexts"]["recordFailure"]>(
      async () => undefined,
    ),
    invalidate: vi.fn<Dependencies["contexts"]["invalidate"]>(
      async () => undefined,
    ),
    candidates: vi.fn<Dependencies["contexts"]["candidates"]>(async () =>
      (options.candidates ?? ["c1"]).map((conversationId) =>
        doubleOf<
          Awaited<ReturnType<Dependencies["contexts"]["candidates"]>>[number]
        >({ conversationId }),
      ),
    ),
    changedSources: vi.fn<Dependencies["contexts"]["changedSources"]>(
      async () => options.changed ?? [],
    ),
    pendingCount: vi.fn<Dependencies["contexts"]["pendingCount"]>(
      async () => options.pending ?? 0,
    ),
  };
}

function directoryOf(
  accounts: Record<string, ConversationAccount>,
): Dependencies["directory"] {
  return {
    read: async () =>
      doubleOf<Awaited<ReturnType<Dependencies["directory"]["read"]>>>({
        find: (id: string) => accounts[id],
        participant: (id: string) =>
          accounts[id]?.participant ?? {
            id,
            kind: "human",
            name: "—",
            color: null,
          },
      }),
  };
}

function setup(options: Options = {}): Harness {
  const contexts = contextsOf(options);
  const messages: Mocked<Dependencies["messages"]> = {
    contentAfter: vi.fn<Dependencies["messages"]["contentAfter"]>(
      async () => options.page ?? [messageOf(6), messageOf(7)],
    ),
  };
  const kind =
    options.conversationKind === undefined ? "group" : options.conversationKind;
  const rounds: Mocked<Dependencies["rounds"]> = {
    findByReply: vi.fn<Dependencies["rounds"]["findByReply"]>(async () =>
      doubleOf<Awaited<ReturnType<Dependencies["rounds"]["findByReply"]>>>({
        personId: "p2",
      }),
    ),
  };
  const answer = options.answer ?? ANSWER;
  const model: Mocked<Dependencies["model"]> = {
    ask: vi.fn<Dependencies["model"]["ask"]>(async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  };
  const summaries = new ConversationGroupSummaries({
    contexts,
    messages,
    conversations: {
      findForMember: async () =>
        kind === null
          ? null
          : doubleOf<
              Awaited<
                ReturnType<Dependencies["conversations"]["findForMember"]>
              >
            >({ kind, name: "Team" }),
    },
    rounds,
    directory: directoryOf(
      options.accounts ?? {
        p1: accountOf("p1"),
        p2: accountOf("p2"),
        bot: accountOf("bot", { isAgent: true }),
      },
    ),
    model,
    ...(options.hasNow === false ? {} : { now: () => NOW }),
  });
  return { summaries, contexts, messages, rounds, model };
}

beforeEach(() => {
  vi.clearAllMocks();
});

it("drops the changed summaries and summarizes a waiting group", async () => {
  const { summaries, contexts, model } = setup({
    stored: storedOf(),
    changed: ["x1", "x2"],
  });

  await summaries.runDue();

  expect(contexts.invalidate).toHaveBeenCalledWith("x1", NOW.toISOString());
  expect(contexts.invalidate).toHaveBeenCalledWith("x2", NOW.toISOString());
  expect(contexts.candidates).toHaveBeenCalledWith(20);
  expect(model.ask.mock.calls[0]?.[0]).toMatchObject({
    conversationId: "c1",
    personIds: ["p1"],
    trigger: "summary:6-7",
  });
  expect(contexts.saveSummary).toHaveBeenCalledWith(
    "c1",
    expect.objectContaining({
      summary: "Stand",
      throughSequence: 7,
      status: "current",
      sources: [{ fromSequence: 6, toSequence: 7, messageIds: ["m6", "m7"] }],
    }),
    3,
  );
});

it("builds a first summary of a group without a stored context", async () => {
  const { summaries, contexts, messages } = setup({ pending: 2 });

  await summaries.invalidateChanged();
  await summaries.runDue();

  expect(messages.contentAfter).toHaveBeenCalledWith("c1", 0, 20);
  expect(contexts.saveSummary).toHaveBeenCalledTimes(
    CONVERSATION_SUMMARY_LIMITS.windowsPerTick,
  );
  expect(contexts.saveSummary).toHaveBeenCalledWith(
    "c1",
    expect.objectContaining({ status: "behind" }),
    0,
  );
});

it("stops the windows of a group when the stored context changed meanwhile", async () => {
  const { summaries, contexts } = setup({ pending: 2, isSaved: false });

  await summaries.runDue();

  expect(contexts.saveSummary).toHaveBeenCalledTimes(1);
});

it("logs a group that fails and goes on with the next", async () => {
  const failure = new Error("model down");
  const { summaries, contexts } = setup({
    answer: failure,
    candidates: ["c1", "c2"],
  });

  await summaries.runDue();

  expect(logCaughtError).toHaveBeenCalledTimes(2);
  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationGroupSummaries",
    failure,
  );
  expect(contexts.saveSummary).not.toHaveBeenCalled();
});

it("records the code of an observer failure and keeps a previous summary", async () => {
  const withPrevious = setup({
    stored: storedOf(),
    answer: new ConversationObserverError("timeout"),
  });
  const without = setup({
    stored: storedOf({ status: "unavailable" }),
    answer: "not json",
  });

  await withPrevious.summaries.runDue();
  await without.summaries.runDue();

  expect(withPrevious.contexts.recordFailure).toHaveBeenCalledWith("c1", {
    status: "behind",
    errorCode: "timeout",
    attemptedAt: NOW.toISOString(),
  });
  expect(without.contexts.recordFailure).toHaveBeenCalledWith("c1", {
    status: "unavailable",
    errorCode: "observer_output_invalid",
    attemptedAt: NOW.toISOString(),
  });
});

it("rebuilds from nothing when the stored sequence is not a valid summary", async () => {
  for (const stored of [
    storedOf({ throughSequence: 0 }),
    storedOf({ status: "rebuilding" }),
  ]) {
    const { summaries, messages } = setup({ stored });

    await summaries.runDue();

    expect(messages.contentAfter).toHaveBeenCalledWith("c1", 0, 20);
  }
});

it("does nothing for a group without new messages", async () => {
  const { summaries, model } = setup({ page: [] });

  await summaries.runDue();

  expect(model.ask).not.toHaveBeenCalled();
});

it("records that nobody is left to call for", async () => {
  const cases: Options[] = [
    { accounts: {}, page: [messageOf(6)] },
    { page: [messageOf(6, { senderId: "bot" })], conversationKind: "direct" },
    { conversationKind: null },
    { accounts: { p1: accountOf("p1", { isAvailable: false }) } },
    {
      page: [messageOf(6, { senderId: "bot" })],
      accounts: { bot: accountOf("bot", { isAgent: true }) },
    },
  ];
  for (const options of cases) {
    const { summaries, contexts, model } = setup(options);

    await summaries.runDue();

    expect(model.ask).not.toHaveBeenCalled();
    expect(contexts.recordFailure).toHaveBeenCalledWith(
      "c1",
      expect.objectContaining({
        status: "unavailable",
        errorCode: "observer_no_person",
      }),
    );
  }
});

it("takes the person of the round for an answer of an agent, newest first", async () => {
  const { summaries, model, rounds } = setup({
    page: [
      messageOf(6, { senderId: "p1" }),
      messageOf(7, { senderId: "bot" }),
      messageOf(8, { senderId: "p1" }),
    ],
  });

  await summaries.runDue();

  expect(rounds.findByReply).toHaveBeenCalledWith("m7");
  expect(model.ask.mock.calls[0]?.[0].personIds).toEqual(["p1", "p2"]);
});

it("skips a round whose person is an agent", async () => {
  const { summaries, rounds, model } = setup({
    page: [messageOf(6, { senderId: "bot" })],
  });
  rounds.findByReply.mockResolvedValue(doubleOf<never>({ personId: "bot" }));

  await summaries.runDue();

  expect(model.ask).not.toHaveBeenCalled();
});

it("skips an answer of an agent without a round", async () => {
  const { summaries, rounds, model } = setup({
    page: [messageOf(6, { senderId: "bot" })],
  });
  rounds.findByReply.mockResolvedValue(doubleOf<never>(null));

  await summaries.runDue();

  expect(model.ask).not.toHaveBeenCalled();
});

it("ends the window before a voice message still being recognized", async () => {
  const { summaries, contexts } = setup({
    page: [
      messageOf(6),
      messageOf(7, { voice: { transcriptionState: "pending" } }),
      messageOf(8),
    ],
  });

  await summaries.runDue();

  expect(contexts.saveSummary).toHaveBeenCalledWith(
    "c1",
    expect.objectContaining({ throughSequence: 6 }),
    0,
  );
});

it("ends the window at the character limit and keeps the first message", async () => {
  const long = "x".repeat(CONVERSATION_SUMMARY_LIMITS.messageExcerptCharacters);
  const { summaries, contexts } = setup({
    page: Array.from({ length: 7 }, (entry, index) =>
      messageOf(index + 6, { text: long }),
    ),
  });

  await summaries.runDue();

  expect(contexts.saveSummary).toHaveBeenCalledWith(
    "c1",
    expect.objectContaining({ throughSequence: 11, hasExcerpts: false }),
    0,
  );
});

it("keeps the marker of excerpts of earlier windows", async () => {
  const { summaries, contexts } = setup({
    stored: storedOf({ hasExcerpts: true }),
  });

  await summaries.runDue();

  expect(contexts.saveSummary).toHaveBeenCalledWith(
    "c1",
    expect.objectContaining({ hasExcerpts: true }),
    3,
  );
});

it("merges the oldest sources beyond the limit into one range", async () => {
  const sources: ConversationSummarySource[] = Array.from(
    { length: CONVERSATION_SUMMARY_LIMITS.sourceRanges },
    (entry, index) => ({
      fromSequence: index * 10,
      toSequence: index * 10 + 9,
      messageIds: [`s${String(index)}`],
    }),
  );
  const { summaries, contexts } = setup({
    stored: storedOf({ sources, throughSequence: 500 }),
    page: [messageOf(501)],
  });

  await summaries.runDue();

  const saved = contexts.saveSummary.mock.calls[0]?.[1];
  expect(saved?.sources).toHaveLength(CONVERSATION_SUMMARY_LIMITS.sourceRanges);
  expect(saved?.sources[0]).toEqual({
    fromSequence: 0,
    toSequence: 19,
    messageIds: [],
  });
  expect(saved?.sources.at(-1)).toEqual({
    fromSequence: 501,
    toSequence: 501,
    messageIds: ["m501"],
  });
});

it("waits after a failed attempt and tries again later", async () => {
  const attempted = (minutesAgo: number): string =>
    new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();
  const paused: Array<[StoredGroupContext, boolean]> = [
    [storedOf({ errorCode: "x", attemptedAt: attempted(10) }), true],
    [storedOf({ errorCode: "x", attemptedAt: attempted(31) }), false],
    [
      storedOf({
        errorCode: "provider_quota_exhausted",
        attemptedAt: attempted(4),
      }),
      true,
    ],
    [
      storedOf({
        errorCode: "provider_quota_exhausted",
        attemptedAt: attempted(6),
      }),
      false,
    ],
    [storedOf({ errorCode: "x", attemptedAt: attempted(-5) }), false],
    [storedOf({ errorCode: "x", attemptedAt: null }), false],
    [storedOf({ errorCode: null, attemptedAt: attempted(1) }), false],
    [
      storedOf({
        errorCode: "source_changed",
        status: "rebuilding",
        attemptedAt: attempted(1),
      }),
      false,
    ],
    [
      storedOf({
        errorCode: "source_changed",
        status: "behind",
        attemptedAt: attempted(1),
      }),
      true,
    ],
  ];
  for (const [stored, isPaused] of paused) {
    const { summaries, model } = setup({ stored });

    await summaries.runDue();

    expect(model.ask.mock.calls.length > 0).toBe(!isPaused);
  }
});

it("uses the clock of the process without a given one", async () => {
  const old = storedOf({
    errorCode: "x",
    attemptedAt: "2020-01-01T00:00:00.000Z",
  });
  const { summaries, contexts } = setup({
    stored: old,
    hasNow: false,
    answer: "not json",
  });

  await summaries.runDue();

  const failure = contexts.recordFailure.mock.calls[0]?.[1];
  expect(Date.parse(failure?.attemptedAt ?? "")).toBeGreaterThan(
    Date.now() - 60_000,
  );
});
