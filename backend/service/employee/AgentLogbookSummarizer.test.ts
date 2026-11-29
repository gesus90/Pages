import { expect, it, vi } from "vitest";

import { AgentLogbookSummarizer } from "./AgentLogbookSummarizer";

import type { AgentLogbookSummarizerDependencies } from "./AgentLogbookSummarizer";

import type { PendingLogbookSession } from "@/backend/database/repositories/employee/AgentLogbookSessionRepository";

const NOW = new Date("2026-01-01T12:00:00.000Z");

const session = {
  sessionId: "s1",
  agentId: "a1",
  kind: "group",
  chatId: "c1",
  chatName: "Team",
  lastActivityAt: "x",
  through: 4,
  quietMinutes: 2,
} as unknown as PendingLogbookSession;

type Mock = ReturnType<typeof vi.fn>;

interface Setup {
  readonly summarizer: AgentLogbookSummarizer;
  readonly saveProgress: Mock;
  readonly settings: Mock;
  readonly findById: Mock;
  readonly find: Mock;
  readonly read: Mock;
  readonly logbookModel: Mock;
  readonly record: Mock;
  readonly instanceModel: Mock;
  readonly ofChat: Mock;
}

function setup(options: { now?: boolean } = {}): Setup {
  const saveProgress = vi.fn().mockResolvedValue(undefined);
  const settings = vi.fn().mockResolvedValue(null);
  const ofChat = vi.fn().mockResolvedValue([{ text: "old" }]);
  const findById = vi.fn().mockResolvedValue({
    id: "a1",
    displayName: "Pica",
    isAgent: true,
    isActive: true,
  });
  const find = vi.fn().mockResolvedValue({ id: "a1" });
  const read = vi.fn().mockResolvedValue({ messages: [], next: null });
  const logbookModel = vi.fn().mockResolvedValue([{ text: "draft" }]);
  const record = vi.fn().mockResolvedValue({ saved: 2 });
  const instanceModel = vi.fn().mockResolvedValue(null);
  const summarizer = new AgentLogbookSummarizer({
    store: {
      logbook: () => ({ ofChat, settings }),
      logbookSessions: () => ({ saveProgress }),
      employees: () => ({ find }),
    },
    users: { findById },
    reader: { read },
    model: () => ({ logbook: logbookModel }),
    logbook: { record },
    instanceModel,
    ...(options.now ? { now: () => NOW } : {}),
  } as unknown as AgentLogbookSummarizerDependencies);
  return {
    summarizer,
    saveProgress,
    settings,
    findById,
    find,
    read,
    logbookModel,
    record,
    instanceModel,
    ofChat,
  };
}

it("finishes without reading for a missing or inactive agent", async () => {
  const { summarizer, findById, find, saveProgress, read } = setup({
    now: true,
  });
  findById.mockResolvedValueOnce(null);
  expect(await summarizer.summarize(session)).toEqual({
    status: "done",
    saved: 0,
  });
  findById.mockResolvedValueOnce({ isAgent: false, isActive: true });
  await summarizer.summarize(session);
  findById.mockResolvedValueOnce({ isAgent: true, isActive: false });
  await summarizer.summarize(session);
  find.mockResolvedValueOnce(null);
  await summarizer.summarize(session);

  expect(read).not.toHaveBeenCalled();
  expect(saveProgress).toHaveBeenCalledTimes(4);
  expect(saveProgress).toHaveBeenCalledWith("s1", {
    through: 4,
    processedAt: NOW.toISOString(),
  });
});

it("finishes when there is nothing new", async () => {
  const { summarizer, saveProgress, logbookModel } = setup({ now: true });

  expect(await summarizer.summarize(session)).toEqual({
    status: "done",
    saved: 0,
  });
  expect(logbookModel).not.toHaveBeenCalled();
  expect(saveProgress).toHaveBeenCalledWith("s1", {
    through: 4,
    processedAt: NOW.toISOString(),
  });
});

it("summarizes the new messages and names the person's messages after the chat", async () => {
  const {
    summarizer,
    read,
    logbookModel,
    record,
    saveProgress,
    instanceModel,
  } = setup({ now: true });
  instanceModel.mockResolvedValue({ connectionId: "ic", model: "im" });
  read.mockResolvedValue({
    messages: [
      { from: "person", at: "t1", text: "hi", nr: 5 },
      { from: "Anna", at: "t2", text: "yo", nr: 6 },
    ],
    next: null,
  });

  const result = await summarizer.summarize(session);

  expect(result).toEqual({ status: "done", saved: 2 });
  expect(logbookModel).toHaveBeenCalledWith(
    expect.objectContaining({ model: { connectionId: "ic", model: "im" } }),
    {
      chat: "Gruppe „Team“",
      existing: ["old"],
      messages: [
        { from: "Team", at: "t1", text: "hi" },
        { from: "Anna", at: "t2", text: "yo" },
      ],
    },
  );
  expect(record).toHaveBeenCalledWith(
    "a1",
    { kind: "group", id: "c1", name: "Team" },
    [{ text: "draft" }],
    "background",
  );
  expect(saveProgress).toHaveBeenCalledWith("s1", {
    through: 6,
    processedAt: NOW.toISOString(),
  });
});

it("asks for a retry without a usable answer", async () => {
  const { summarizer, read, logbookModel, saveProgress } = setup();
  read.mockResolvedValue({
    messages: [{ from: "a", at: "t", text: "x", nr: 5 }],
    next: null,
  });
  logbookModel.mockResolvedValue(null);

  expect(await summarizer.summarize(session)).toEqual({ status: "retry" });
  expect(saveProgress).not.toHaveBeenCalled();
});

it("uses the model of the agent when it names one", async () => {
  const { summarizer, read, logbookModel, settings } = setup();
  settings.mockResolvedValue({ connectionId: "c", model: "m" });
  read.mockResolvedValue({
    messages: [{ from: "a", at: "t", text: "x", nr: 5 }],
    next: null,
  });

  await summarizer.summarize(session);

  expect(logbookModel.mock.calls[0]?.[0]).toMatchObject({
    model: { connectionId: "c", model: "m" },
  });
});

it("falls back when the agent names half a model or the instance none", async () => {
  const { summarizer, read, logbookModel, settings } = setup();
  read.mockResolvedValue({
    messages: [{ from: "a", at: "t", text: "x", nr: 5 }],
    next: null,
  });
  settings.mockResolvedValueOnce({ connectionId: "c", model: "" });
  await summarizer.summarize(session);
  settings.mockResolvedValueOnce({ connectionId: "", model: "m" });
  await summarizer.summarize(session);

  expect(logbookModel.mock.calls[0]?.[0].model).toBeUndefined();
  expect(logbookModel.mock.calls[1]?.[0].model).toBeUndefined();
});

it("works off a backlog over several pages and leaves it incomplete", async () => {
  const { summarizer, read, saveProgress } = setup();
  for (let nr = 11; nr <= 15; nr += 1)
    read.mockResolvedValueOnce({
      messages: [{ from: "a", at: "t", text: "x", nr }],
      next: "more",
    });

  await summarizer.summarize(session);

  expect(read).toHaveBeenCalledTimes(5);
  expect(read.mock.calls[1]?.[2]).toEqual({ ab: 11 });
  expect(saveProgress).toHaveBeenCalledWith("s1", {
    through: 15,
    processedAt: null,
  });
});

it("keeps the position when a page has no messages", async () => {
  const { summarizer, read } = setup();
  read
    .mockResolvedValueOnce({
      messages: [{ from: "a", at: "t", text: "x", nr: 9 }],
      next: "more",
    })
    .mockResolvedValueOnce({ messages: [], next: null });

  await summarizer.summarize(session);

  expect(read).toHaveBeenCalledTimes(2);
});
