import { beforeEach, expect, it, vi } from "vitest";

import { ChatContextService } from "./ChatContextService";

import type { StoredChatContext } from "@/backend/database/repositories/chat/ChatContextRepository";
import type { StoredChatMessage } from "@/backend/database/repositories/chat/ChatSessionRepository";
import type { ChatContextUsage } from "@/definition/ChatJob";
import type { User } from "@/definition/User";

const logCaughtError = vi.hoisted(() => vi.fn());

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError }));
vi.mock("./ChatPrompt", () => ({
  selectChatHistory: (messages: readonly unknown[]) => messages,
}));
vi.mock("./ChatSessionService", () => ({
  readChatSessionId: (input: unknown) => {
    if (typeof input !== "string") throw new Error("invalid");
    return input;
  },
  requireChatActor: (actor: { isActive: boolean }) => {
    if (!actor.isActive) throw new Error("denied");
  },
}));
vi.mock("@/definition/AgentModelConsumers", () => ({
  hasChatAdapter: (provider: string) => provider === "codex",
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const actor = doubleOf<User>({ id: "u1", isActive: true });

function messageOf(id: string, size = 400): StoredChatMessage {
  return doubleOf<StoredChatMessage>({ id, content: "x".repeat(size) });
}

function messagesOf(count: number, size = 400): StoredChatMessage[] {
  return Array.from({ length: count }, (entry, index) => {
    void entry;
    return messageOf(`m${index}`, size);
  });
}

interface Setup {
  readonly service: ChatContextService;
  readonly sessions: { require: ReturnType<typeof vi.fn> };
  readonly contexts: {
    read: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
  };
  readonly messages: { messages: ReturnType<typeof vi.fn> };
  readonly agents: { resolve: ReturnType<typeof vi.fn> };
  readonly catalogs: { find: ReturnType<typeof vi.fn> };
  readonly execution: { run: ReturnType<typeof vi.fn> };
}

interface SetupOptions {
  readonly stored?: StoredChatContext | null;
  readonly messages?: readonly StoredChatMessage[];
  readonly provider?: string;
  readonly contextWindow?: unknown;
  readonly adapterContext?: (
    userId: string,
    sessionId: string,
  ) => Promise<ChatContextUsage | null>;
}

function setup(options: SetupOptions = {}): Setup {
  const stored =
    options.stored === undefined
      ? { summary: null, throughId: null, revision: 3 }
      : options.stored;
  const sessions = { require: vi.fn(async () => undefined) };
  const contexts = {
    read: vi.fn(async () => stored),
    save: vi.fn(async () => true),
  };
  const messages = {
    messages: vi.fn(async () => options.messages ?? []),
  };
  const agents = {
    resolve: vi.fn(async () => ({
      connection: { id: "c1", provider: options.provider ?? "openrouter" },
      model: "m",
    })),
  };
  const catalogs = {
    find: vi.fn(async () => ({
      models: [{ id: "m", contextWindow: options.contextWindow }],
    })),
  };
  const execution = { run: vi.fn(async () => " Zusammenfassung ") };
  const requests = {
    run: vi.fn(
      async (
        userId: string,
        id: string,
        work: (signal: AbortSignal) => Promise<unknown>,
      ) => {
        void userId;
        void id;
        return work(new AbortController().signal);
      },
    ),
  };
  const service = new ChatContextService(
    doubleOf({
      sessions,
      messages,
      contexts,
      agents,
      catalogs,
      execution,
      requests,
      adapterContext: options.adapterContext,
    }),
  );
  return { service, sessions, contexts, messages, agents, catalogs, execution };
}

beforeEach(() => {
  logCaughtError.mockReset();
});

it("returns the whole transcript without a summary boundary", async () => {
  const messages = messagesOf(2);
  const { service } = setup({ messages });
  expect(await service.history(actor, "s1")).toEqual({
    summary: null,
    messages,
  });
});

it("returns the messages after the summary boundary", async () => {
  const messages = messagesOf(3);
  const { service } = setup({
    messages,
    stored: { summary: "S", throughId: "m0", revision: 1 },
  });
  expect(await service.history(actor, "s1")).toEqual({
    summary: "S",
    messages: messages.slice(1),
  });
});

it("ignores a stale boundary and a boundary without summary", async () => {
  const messages = messagesOf(2);
  const stale = setup({
    messages,
    stored: { summary: "S", throughId: "gone", revision: 1 },
  });
  expect((await stale.service.history(actor, "s1")).summary).toBeNull();
  const unsummarized = setup({
    messages,
    stored: { summary: null, throughId: "m0", revision: 1 },
  });
  expect((await unsummarized.service.history(actor, "s1")).messages).toBe(
    messages,
  );
});

it("fails for a session without stored context", async () => {
  const { service } = setup({ stored: null });
  await expect(service.history(actor, "s1")).rejects.toMatchObject({
    code: "sessionMissing",
  });
});

it("estimates the size with the model's context window", async () => {
  const { service } = setup({ contextWindow: 8000, messages: messagesOf(2) });
  const size = await service.size(actor, "s1");
  expect(size.isEstimated).toBe(true);
  expect(size.limit).toBe(8000);
  expect(size.tokens).toBeGreaterThan(0);
});

it("estimates an empty conversation as zero tokens", async () => {
  const { service } = setup({ contextWindow: 8000 });
  expect(await service.size(actor, "s1")).toEqual({
    tokens: 0,
    limit: 8000,
    isEstimated: true,
  });
});

it("leaves the limit unknown for unusable context windows", async () => {
  for (const contextWindow of [undefined, 1.5, 0, "big"]) {
    const { service } = setup({ contextWindow });
    expect((await service.size(actor, "s1")).limit).toBeNull();
  }
});

it("leaves the limit unknown when the catalog cannot be read", async () => {
  const { service, catalogs } = setup();
  catalogs.find.mockRejectedValue(new Error("no catalog"));
  expect((await service.size(actor, "s1")).limit).toBeNull();
  expect(logCaughtError).toHaveBeenCalledWith(
    "ChatContextService",
    expect.any(Error),
  );
});

it("leaves the limit unknown for a model that the catalog lacks", async () => {
  const { service, catalogs } = setup();
  catalogs.find.mockResolvedValue({ models: [] });
  expect((await service.size(actor, "s1")).limit).toBeNull();
});

it("shows only what the adapter reported for an ACP agent", async () => {
  const reported = setup({
    provider: "codex",
    adapterContext: async () => ({ used: 10, size: 100 }),
  });
  expect(await reported.service.size(actor, "s1")).toEqual({
    tokens: 10,
    limit: 100,
    isEstimated: false,
    source: "adapter",
  });
  const silent = setup({
    provider: "codex",
    adapterContext: async () => null,
  });
  expect(await silent.service.size(actor, "s1")).toEqual({
    tokens: null,
    limit: null,
    isEstimated: false,
    source: "adapter",
  });
});

it("estimates when the adapter agent cannot be resolved or is no ACP agent", async () => {
  const adapterContext = vi.fn(async () => null);
  const plain = setup({ adapterContext });
  expect((await plain.service.size(actor, "s1")).isEstimated).toBe(true);
  expect(adapterContext).not.toHaveBeenCalled();

  const failing = setup({ adapterContext });
  failing.agents.resolve.mockRejectedValue(new Error("none"));
  const size = await failing.service.size(actor, "s1");
  expect(size).toEqual({ tokens: 0, limit: null, isEstimated: true });
  expect(logCaughtError).toHaveBeenCalledTimes(2);
});

it("rejects invalid input and inactive actors for compaction", async () => {
  const { service } = setup();
  await expect(service.compact(actor, 5)).rejects.toThrow("invalid");
  await expect(
    service.compact(doubleOf<User>({ id: "u1", isActive: false }), "s1"),
  ).rejects.toThrow("denied");
});

it("leaves the context of an ACP agent to its native session", async () => {
  const { service } = setup({ provider: "codex" });
  await expect(service.compact(actor, "s1")).rejects.toMatchObject({
    code: "nativeContextManaged",
  });
});

it("fails compaction for a session without stored context", async () => {
  const { service } = setup({ stored: null });
  await expect(service.compact(actor, "s1")).rejects.toMatchObject({
    code: "sessionMissing",
  });
});

it("needs no compaction without older or large enough messages", async () => {
  for (const messages of [[], messagesOf(3), messagesOf(6, 10)]) {
    const { service, execution } = setup({ messages, contextWindow: 100 });
    const result = await service.compact(actor, "s1");
    expect(result.status).toBe("notNeeded");
    expect(execution.run).not.toHaveBeenCalled();
  }
});

it("compacts older messages into a summary", async () => {
  const { service, contexts, execution } = setup({
    messages: messagesOf(8),
    contextWindow: 1000,
  });
  const result = await service.compact(actor, "s1");
  expect(result.status).toBe("compacted");
  expect(execution.run).toHaveBeenCalledTimes(1);
  expect(contexts.save).toHaveBeenCalledWith("u1", "s1", {
    summary: "Zusammenfassung",
    throughId: "m3",
    expectedRevision: 3,
    latestId: "m7",
  });
});

it("fails when the summary is empty or too long", async () => {
  for (const output of ["  ", "y".repeat(4001)]) {
    const { service, execution } = setup({ messages: messagesOf(8) });
    execution.run.mockResolvedValue(output);
    await expect(service.compact(actor, "s1")).rejects.toMatchObject({
      code: "compactionFailed",
    });
  }
});

it("needs no compaction when the summary is not shorter", async () => {
  const { service, execution, contexts } = setup({
    messages: messagesOf(6, 600),
  });
  execution.run.mockResolvedValue("y".repeat(4000));
  expect((await service.compact(actor, "s1")).status).toBe("notNeeded");
  expect(contexts.save).not.toHaveBeenCalled();
});

it("fails when the context changed meanwhile", async () => {
  const { service, contexts } = setup({ messages: messagesOf(8) });
  contexts.save.mockResolvedValue(false);
  await expect(service.compact(actor, "s1")).rejects.toMatchObject({
    code: "contextChanged",
  });
});
