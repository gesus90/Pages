import { beforeEach, expect, it, vi } from "vitest";

import { AgentMemoryRecorder } from "./AgentMemoryRecorder";

import type {
  AgentAnswerRecord,
  AgentMemoryRecorderDependencies,
} from "./AgentMemoryRecorder";
import type { AgentMemoryDocument } from "./AgentMemoryDocument";
import type { AgentTopicUpdate } from "./AgentMemoryPrompt";
import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => ({
  logged: vi.fn(),
  event: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logged,
  logEvent: mocks.event,
}));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: (origin: string, work: () => Promise<unknown>) =>
    work(),
}));

const agent = { id: "a1", displayName: "Pia" } as unknown as User;
const chat = { kind: "person", personId: "p1" } as const;

function entry(title: string, chatId: string): string {
  return `## ${title}\n- Worum es geht: x\n- Stand: y\n- Nächster Schritt: z\n- Quelle: [Chat](chat:person/${chatId})\n- Datum: 2026-01-01`;
}

function record(overrides: Partial<AgentAnswerRecord> = {}): AgentAnswerRecord {
  return {
    agent,
    chat,
    chatLabel: "Chat mit Olaf",
    personName: "Olaf",
    message: "hi",
    answer: "hello",
    sessionId: null,
    ...overrides,
  };
}

function topic(title: string, isDone: boolean): AgentTopicUpdate {
  return {
    title,
    about: "a",
    status: "s",
    nextStep: "n",
    tickets: ["T-1"],
    wikiPages: [],
    isDone,
  };
}

interface Doubles {
  recorder: AgentMemoryRecorder;
  topics: ReturnType<typeof vi.fn>;
  summarize: ReturnType<typeof vi.fn>;
  updateMemory: ReturnType<typeof vi.fn>;
  saveSummary: ReturnType<typeof vi.fn>;
  documents: AgentMemoryDocument[];
}

function setup(options: {
  confidential?: boolean;
  employee?: { memory: string } | null;
  updates?: AgentTopicUpdate[] | null;
  transcript?: { id: string; role: string; content: string }[];
  stored?: { summary: string; throughId: string } | null;
  summary?: string | null;
  archived?: number | undefined;
  today?: () => string;
  current?: AgentMemoryDocument;
  trace?: string[];
}): Doubles {
  const documents: AgentMemoryDocument[] = [];
  const topics = vi.fn(() => {
    options.trace?.push("start");
    return Promise.resolve().then(() => {
      options.trace?.push("end");
      return options.updates ?? null;
    });
  });
  const summarize = vi.fn().mockResolvedValue(options.summary ?? null);
  const updateMemory = vi.fn(
    async (
      id: string,
      change: (current: AgentMemoryDocument) => {
        document: AgentMemoryDocument;
      },
    ) => {
      documents.push(
        change(options.current ?? { preamble: "pre", entries: [] }).document,
      );
      return options.archived;
    },
  );
  const saveSummary = vi.fn().mockResolvedValue(undefined);
  const employee =
    options.employee === undefined ? { memory: "" } : options.employee;
  const dependencies = {
    store: {
      chats: () => ({
        isConfidential: async () => options.confidential ?? false,
        summary: async () => options.stored ?? null,
        saveSummary,
      }),
      employees: () => ({ find: async () => employee }),
    },
    messages: { messages: async () => options.transcript ?? [] },
    memory: { updateMemory },
    model: { topics, summarize },
    ...(options.today ? { today: options.today } : {}),
  } as unknown as AgentMemoryRecorderDependencies;
  return {
    recorder: new AgentMemoryRecorder(dependencies),
    topics,
    summarize,
    updateMemory,
    saveSummary,
    documents,
  };
}

beforeEach(() => {
  mocks.logged.mockReset();
  mocks.event.mockReset();
});

it("skips confidential chats, missing agents and empty answers", async () => {
  const confidential = setup({ confidential: true });
  const missing = setup({ employee: null });
  const empty = setup({});

  await confidential.recorder.record(record());
  await missing.recorder.record(record());
  await empty.recorder.record(record({ answer: "  " }));

  expect(confidential.topics).not.toHaveBeenCalled();
  expect(missing.topics).not.toHaveBeenCalled();
  expect(empty.topics).not.toHaveBeenCalled();
});

it("writes the updated topics into the memory", async () => {
  const memory = [entry("Own", "p1"), entry("Other", "p2")].join("\n\n");
  const doubles = setup({
    employee: { memory },
    updates: [topic("New", false), topic("Gone", true)],
    archived: 2,
    today: () => "2026-02-02",
  });

  await doubles.recorder.record(record());

  expect(doubles.topics).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      topics: [expect.objectContaining({ title: "Own" })],
    }),
  );
  expect(doubles.documents[0]?.entries.map((item) => item.title)).toEqual([
    "New",
  ]);
  expect(mocks.event).toHaveBeenCalledWith(
    expect.objectContaining({ metadata: { count: 2, deleted: 2 } }),
  );
});

function existing(...titles: string[]): AgentMemoryDocument {
  return {
    preamble: "pre",
    entries: titles.map((title) => ({
      title,
      text: "",
      date: null,
      source: { chat, tickets: [], wikiPages: [] },
    })),
  };
}

it("replaces existing topics when applying updates", async () => {
  const doubles = setup({
    updates: [topic("Same", false)],
    current: existing("Same", "Other"),
    archived: 0,
  });

  await doubles.recorder.record(record());

  expect(doubles.documents[0]?.entries.map((item) => item.title)).toEqual([
    "Same",
    "Other",
  ]);
  expect(doubles.documents[0]?.entries[0]?.text).toContain("Worum es geht: a");
});

it("removes a finished topic that exists", async () => {
  const doubles = setup({
    updates: [topic("Done", true), topic("Missing", true)],
    current: existing("Done"),
    archived: 0,
  });

  await doubles.recorder.record(record());

  expect(doubles.documents[0]?.entries).toEqual([]);
});

it("does not touch the memory without updates", async () => {
  const none = setup({ updates: null });
  const empty = setup({ updates: [] });

  await none.recorder.record(record());
  await empty.recorder.record(record());

  expect(none.updateMemory).not.toHaveBeenCalled();
  expect(empty.updateMemory).not.toHaveBeenCalled();
  expect(mocks.event).toHaveBeenCalledWith(
    expect.objectContaining({ metadata: { count: 0, deleted: 0 } }),
  );
});

it("logs a failure and keeps the queue running", async () => {
  const doubles = setup({ updates: [topic("T", false)] });
  doubles.topics.mockRejectedValueOnce(new Error("model"));

  await doubles.recorder.record(record());
  await doubles.recorder.record(record());

  expect(mocks.logged).toHaveBeenCalledTimes(1);
  expect(doubles.topics).toHaveBeenCalledTimes(2);
});

it("queues updates of one agent", async () => {
  const order: string[] = [];
  const doubles = setup({ trace: order });

  await Promise.all([
    doubles.recorder.record(record()),
    doubles.recorder.record(record()),
  ]);

  expect(order).toEqual(["start", "end", "start", "end"]);
});

function messages(
  count: number,
): { id: string; role: string; content: string }[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `m${index}`,
    role: index % 2 === 0 ? "user" : "assistant",
    content: `c${index}`,
  }));
}

it("summarizes the older part of a long session", async () => {
  const doubles = setup({ transcript: messages(30), summary: "sum" });

  await doubles.recorder.record(record({ sessionId: "s1" }));

  const input = doubles.summarize.mock.calls[0]?.[1] as {
    previous: string | null;
    messages: { from: string }[];
  };
  expect(input.previous).toBeNull();
  expect(input.messages).toHaveLength(20);
  expect(input.messages.map((item) => item.from)).toContain("Pia");
  expect(doubles.saveSummary).toHaveBeenCalledWith("s1", {
    summary: "sum",
    throughId: "m19",
  });
});

it("continues after the stored summary and handles short or empty ranges", async () => {
  const stored = { summary: "old", throughId: "m9" };
  const continued = setup({ transcript: messages(30), stored, summary: "new" });
  const short = setup({ transcript: messages(5) });
  const done = setup({
    transcript: messages(30),
    stored: { summary: "old", throughId: "m19" },
  });
  const unreadable = setup({ transcript: messages(30), summary: null });

  await continued.recorder.record(record({ sessionId: "s1" }));
  await short.recorder.record(record({ sessionId: "s1" }));
  await done.recorder.record(record({ sessionId: "s1" }));
  await unreadable.recorder.record(record({ sessionId: "s1" }));

  const input = continued.summarize.mock.calls[0]?.[1] as {
    previous: string;
    messages: unknown[];
  };
  expect(input.previous).toBe("old");
  expect(input.messages).toHaveLength(10);
  expect(short.summarize).not.toHaveBeenCalled();
  expect(done.summarize).not.toHaveBeenCalled();
  expect(unreadable.saveSummary).not.toHaveBeenCalled();
});
