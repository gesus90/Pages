import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  AgentChatQuestionService,
  AgentQuestionWaiters,
} from "./AgentChatQuestionService";

import type { StoredAgentQuestion } from "@/backend/database/repositories/conversation/AgentChatQuestionRepository";
import type { AgentQuestionRequest } from "@/definition/AgentChatQuestion";
import type { User } from "@/definition/User";
import type { AgentChatQuestionDependencies } from "./AgentChatQuestionService";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const NOW = new Date("2026-01-01T12:00:00.000Z");
const agent = doubleOf<User>({
  id: "a1",
  isAgent: true,
  isActive: true,
  displayName: "Agent",
});
const ann = doubleOf<User>({ id: "ann", displayName: "Ann" });

const request: AgentQuestionRequest = {
  items: [
    {
      text: "Which?",
      options: ["A", "B"],
      recommended: 0,
      isMultipleChoice: false,
    },
  ],
  timeoutMinutes: 2,
  confirmation: null,
};

function openQuestion(
  overrides: Partial<StoredAgentQuestion> = {},
): StoredAgentQuestion {
  return {
    id: "q",
    messageId: "m1",
    conversationId: "c1",
    agentId: "a1",
    items: [
      {
        id: "q1",
        text: "Which?",
        isMultipleChoice: false,
        options: [{ id: "o1", label: "A", isRecommended: true }],
      },
    ],
    responderId: null,
    confirmsTool: null,
    status: "open",
    answers: [],
    answeredBy: null,
    answeredAt: null,
    expiresAt: "2026-01-01T13:00:00.000Z",
    createdAt: "2026-01-01T11:00:00.000Z",
    ...overrides,
  };
}

const goodAnswers = [{ questionId: "q1", optionIds: ["o1"] }];

function setup(
  options: {
    wait?: "abort" | "immediate" | "default";
    users?: Record<string, User>;
    events?: AgentChatQuestionDependencies["events"];
  } = {},
): {
  service: AgentChatQuestionService;
  waiters: AgentQuestionWaiters;
  publish: ReturnType<typeof vi.fn>;
  send: ReturnType<typeof vi.fn>;
  openDirect: ReturnType<typeof vi.fn>;
  insert: ReturnType<typeof vi.fn>;
  find: ReturnType<typeof vi.fn>;
  answer: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  memberIds: ReturnType<typeof vi.fn>;
  findByMessageIds: ReturnType<typeof vi.fn>;
} {
  const users = options.users ?? { a1: agent, ann };
  const waiters = new AgentQuestionWaiters();
  const publish = vi.fn();
  const send = vi.fn(async () => ({ id: "m1" }));
  const openDirect = vi.fn(async () => ({ id: "direct1" }));
  const insert = vi.fn(async () => undefined);
  const find = vi.fn(async () => openQuestion());
  const answer = vi.fn(async () => true);
  const close = vi.fn(async () => undefined);
  const memberIds = vi.fn(async () => ["ann", "a1"]);
  const findByMessageIds = vi.fn(async () => []);
  const dependencies: AgentChatQuestionDependencies = {
    users: doubleOf({ findById: async (id: string) => users[id] ?? null }),
    service: doubleOf({ send, openDirect }),
    reader: doubleOf({ memberIds }),
    questions: doubleOf({ insert, find, findByMessageIds, answer, close }),
    publisher: { publish },
    events: options.events,
    waiters,
    now: () => NOW,
    createId: () => "id1",
    ...(options.wait === "default"
      ? {}
      : {
          wait: (milliseconds, signal) =>
            new Promise<void>((resolve) => {
              if (options.wait === "immediate" || signal.aborted) resolve();
              signal.addEventListener("abort", () => {
                resolve();
              });
            }),
        }),
  };
  return {
    service: new AgentChatQuestionService(dependencies),
    waiters,
    publish,
    send,
    openDirect,
    insert,
    find,
    answer,
    close,
    memberIds,
    findByMessageIds,
  };
}

const group = {
  kind: "conversation",
  conversationId: "c1",
  askerId: "ann",
} as const;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
});

it("tracks waits by agent and conversation", () => {
  const waiters = new AgentQuestionWaiters();
  const resolve = vi.fn();
  waiters.add("q", { agentId: "a1", conversationId: "c1", resolve });

  expect(waiters.isWaiting("a1")).toBe(true);
  expect(waiters.isWaiting("a1", "c1")).toBe(true);
  expect(waiters.isWaiting("a1", "c2")).toBe(false);
  expect(waiters.isWaiting("a2")).toBe(false);
  waiters.resolve("none", { answers: [], answeredBy: "x" });
  waiters.resolve("q", { answers: [], answeredBy: "x" });
  expect(resolve).toHaveBeenCalledTimes(1);
  waiters.add("q", { agentId: "a1", conversationId: "c1", resolve });
  waiters.remove("q");
  expect(waiters.isWaiting("a1")).toBe(false);
});

it("sends an interim message into the conversation or the direct chat", async () => {
  const { service, send, openDirect } = setup();

  const first = await service.bind("a1", group).say("hi");
  const second = await service
    .bind("a1", { kind: "direct", personId: "ann" })
    .say("yo");

  expect(first).toEqual({ messageId: "m1" });
  expect(second).toEqual({ messageId: "m1" });
  expect(send).toHaveBeenNthCalledWith(1, agent, {
    conversationId: "c1",
    clientMessageId: "agent-interim-id1",
    text: "hi",
  });
  expect(openDirect).toHaveBeenCalledWith(agent, "ann");
  expect(send.mock.calls[1]?.[1]).toMatchObject({ conversationId: "direct1" });
});

it("refuses an agent that is unknown, no agent or inactive", async () => {
  for (const user of [
    undefined,
    doubleOf<User>({ id: "a1", isAgent: false, isActive: true }),
    doubleOf<User>({ id: "a1", isAgent: true, isActive: false }),
  ]) {
    const { service } = setup({ users: user ? { a1: user } : {} });
    await expect(service.bind("a1", group).say("x")).rejects.toMatchObject({
      code: "forbidden",
    });
  }
});

it("asks a question and returns the answer of the person", async () => {
  const context = setup();
  const pending = context.service
    .bind("a1", group)
    .ask(request, new AbortController().signal);
  await vi.waitFor(() => {
    expect(context.service.isWaiting("a1", "c1")).toBe(true);
  });

  context.find.mockResolvedValueOnce(openQuestion({ id: "id1" }));
  const view = await context.service.answer(ann, {
    questionId: "id1",
    answers: goodAnswers,
  });
  const outcome = await pending;

  expect(view).toMatchObject({ status: "answered", canAnswer: false });
  expect(outcome).toMatchObject({
    status: "answered",
    questionId: "id1",
    answeredBy: "Ann",
  });
  expect(context.insert).toHaveBeenCalledWith(
    expect.objectContaining({
      id: "id1",
      responderId: "ann",
      confirmsTool: null,
      expiresAt: "2026-01-01T12:02:00.000Z",
    }),
  );
  expect(context.service.isWaiting("a1")).toBe(false);
});

it("asks in a direct chat for a confirmation and for every member", async () => {
  const direct = setup();
  const pending = direct.service
    .bind("a1", { kind: "direct", personId: "p" })
    .ask(
      { ...request, confirmation: { tool: "agents_delete", parameters: {} } },
      new AbortController().signal,
    );
  await vi.waitFor(() => {
    expect(direct.insert).toHaveBeenCalled();
  });
  expect(direct.insert.mock.calls[0]?.[0]).toMatchObject({
    conversationId: "direct1",
    responderId: "p",
    confirmsTool: "agents_delete",
  });
  await vi.waitFor(() => {
    expect(direct.service.isWaiting("a1")).toBe(true);
  });
  direct.waiters.resolve("id1", { answers: [], answeredBy: "P" });
  expect(await pending).toMatchObject({ status: "answered", answeredBy: "P" });

  const open = setup();
  const second = open.service
    .bind("a1", { ...group, askerId: null })
    .ask(request, AbortSignal.abort());
  expect(await second).toEqual({ status: "cancelled", questionId: "id1" });
  expect(open.insert.mock.calls[0]?.[0]).toMatchObject({ responderId: null });
});

it("cancels a question whose round ended and expires an unanswered one", async () => {
  const { service, close, publish } = setup({ wait: "immediate" });

  const outcome = await service
    .bind("a1", group)
    .ask(request, new AbortController().signal);

  expect(outcome).toEqual({ status: "expired", questionId: "id1" });
  expect(close).toHaveBeenCalledWith("id1", "expired");
  expect(publish).toHaveBeenCalledTimes(2);
});

it("marks the question expired when the limit ends the wait", async () => {
  const { service, close } = setup({ wait: "default" });
  const pending = service
    .bind("a1", group)
    .ask(request, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(2 * 60_000);

  expect(await pending).toEqual({ status: "expired", questionId: "id1" });
  expect(close).toHaveBeenCalledWith("id1", "expired");
});

it("ends the default wait when the round is aborted", async () => {
  const { service, close } = setup({ wait: "default" });
  const abort = new AbortController();
  const pending = service.bind("a1", group).ask(request, abort.signal);
  await vi.advanceTimersByTimeAsync(10);
  abort.abort();

  expect(await pending).toEqual({ status: "cancelled", questionId: "id1" });
  expect(close).toHaveBeenCalledWith("id1", "cancelled");
});

it("refuses an answer in the wrong state", async () => {
  const { service, find, memberIds } = setup();

  await expect(
    service.answer(ann, { questionId: 5, answers: [] }),
  ).rejects.toMatchObject({ code: "invalid" });
  find.mockResolvedValueOnce(null);
  await expect(
    service.answer(ann, { questionId: "q", answers: [] }),
  ).rejects.toMatchObject({ code: "not_found" });
  memberIds.mockResolvedValueOnce(["other"]);
  await expect(
    service.answer(ann, { questionId: "q", answers: [] }),
  ).rejects.toMatchObject({ code: "not_found" });
  find.mockResolvedValueOnce(openQuestion({ status: "answered" }));
  await expect(
    service.answer(ann, { questionId: "q", answers: [] }),
  ).rejects.toMatchObject({ code: "invalid" });
});

it("refuses a person who may not answer", async () => {
  const { service, find } = setup();
  const stale = openQuestion({ expiresAt: "2026-01-01T12:00:00.000Z" });
  const restricted = openQuestion({ responderId: "other" });
  const answering = (person: User): Promise<unknown> =>
    service.answer(person, { questionId: "q", answers: goodAnswers });

  find.mockResolvedValueOnce(stale);
  await expect(answering(ann)).rejects.toMatchObject({ code: "forbidden" });
  find.mockResolvedValueOnce(restricted);
  await expect(answering(ann)).rejects.toMatchObject({ code: "forbidden" });
  find.mockResolvedValueOnce(openQuestion());
  await expect(
    answering(doubleOf<User>({ id: "ann", isAgent: true })),
  ).rejects.toMatchObject({ code: "forbidden" });
  find.mockResolvedValueOnce(openQuestion({ responderId: "ann" }));
  await expect(answering(ann)).resolves.toBeDefined();
});

it("refuses a malformed answer and a lost race", async () => {
  const { service, answer } = setup();

  await expect(
    service.answer(ann, { questionId: "q", answers: "x" }),
  ).rejects.toMatchObject({ code: "invalid" });
  answer.mockResolvedValueOnce(false);
  await expect(
    service.answer(ann, { questionId: "q", answers: goodAnswers }),
  ).rejects.toMatchObject({ code: "invalid" });
});

it("shows the cards of stored questions", async () => {
  const { service, findByMessageIds } = setup({
    users: { a1: agent, ann, bob: doubleOf<User>({ displayName: "Bob" }) },
  });
  findByMessageIds.mockResolvedValueOnce([
    openQuestion(),
    openQuestion({
      id: "q2",
      messageId: "m2",
      status: "answered",
      answeredBy: "bob",
      answeredAt: "2026-01-01T11:30:00.000Z",
    }),
    openQuestion({
      id: "q3",
      messageId: "m3",
      status: "answered",
      answeredBy: "gone",
    }),
    openQuestion({
      id: "q4",
      messageId: "m4",
      expiresAt: "2026-01-01T11:59:00.000Z",
    }),
  ]);

  const views = await service.views(ann, ["m1", "m2", "m3", "m4"]);

  expect(views.get("m1")).toMatchObject({
    status: "open",
    answeredBy: null,
    canAnswer: true,
  });
  expect(views.get("m2")?.answeredBy).toEqual({ id: "bob", name: "Bob" });
  expect(views.get("m3")?.answeredBy).toEqual({ id: "gone", name: "gone" });
  expect(views.get("m4")).toMatchObject({
    status: "expired",
    canAnswer: false,
  });
});

it("uses the process waiters, the clock and random IDs by default", async () => {
  vi.setSystemTime(NOW);
  const send = vi.fn<
    (
      sender: User,
      input: { clientMessageId: string },
    ) => Promise<{ id: string }>
  >(async () => ({ id: "m1" }));
  const service = new AgentChatQuestionService({
    users: doubleOf({ findById: async () => agent }),
    service: doubleOf({ send, openDirect: vi.fn() }),
    reader: doubleOf({ memberIds: vi.fn() }),
    questions: doubleOf({ insert: vi.fn(), close: vi.fn() }),
    publisher: { publish: vi.fn() },
  });

  await service.bind("a1", group).say("hi");
  expect(send.mock.calls[0]?.[1].clientMessageId).toMatch(
    /^agent-interim-[0-9a-f-]{36}$/u,
  );
  const abort = new AbortController();
  const pending = service.bind("a1", group).ask(request, abort.signal);
  await vi.advanceTimersByTimeAsync(10);
  abort.abort();
  expect(await pending).toMatchObject({ status: "cancelled" });
  expect(service.isWaiting("a1")).toBe(false);
});

it("tells Pica Mobile about asked, answered and closed cards", async () => {
  const published = vi.fn();
  const context = setup({
    wait: "immediate",
    events: { publish: published },
  });
  context.memberIds.mockRejectedValueOnce(new Error("members unavailable"));

  const outcome = await context.service
    .bind("a1", group)
    .ask(request, new AbortController().signal);
  await context.service.answer(
    ann,
    { questionId: "q", answers: goodAnswers },
    { originId: "phone" },
  );
  await context.service.answer(ann, {
    questionId: "q",
    answers: goodAnswers,
  });

  // The first notice fails without ending the question.
  expect(outcome).toEqual({ status: "expired", questionId: "id1" });
  const card = {
    kind: "question",
    conversationId: "c1",
    messageId: "m1",
    recipientIds: ["ann", "a1"],
  };
  expect(published.mock.calls).toEqual([
    [card],
    [{ ...card, originId: "phone" }],
    [card],
  ]);
});
