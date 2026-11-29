import { expect, it, vi } from "vitest";

import { AgentChatError } from "@/backend/error/AgentChatError";

import { registerPicaChatTools } from "./PicaChatTools";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type { PicaChatToolParts } from "./PicaChatTools";
import type { Mock } from "vitest";

interface ReachOptions {
  reachability: {
    canReach: (target: {
      id: string;
      name: string;
      type: string;
    }) => Promise<boolean>;
  };
}

type Send = (
  userId: string,
  input: unknown,
  options: ReachOptions,
) => Promise<unknown>;

interface RegisteredTool {
  readonly id: string;
  readonly execute: (
    input: unknown,
    context: RuntimeExecutionContext,
  ) => Promise<unknown>;
}

function setup(isBudgetLeft = true): {
  call: (id: string, input: unknown) => Promise<unknown>;
  chat: {
    list: Mock<() => Promise<unknown>>;
    read: Mock<() => Promise<unknown>>;
    send: Mock<Send>;
  };
  searchTargets: ReturnType<typeof vi.fn>;
  authorize: Mock<() => Promise<void>>;
  tools: Map<string, RegisteredTool>;
} {
  const tools = new Map<string, RegisteredTool>();
  const registry = {
    register: vi.fn((tool: RegisteredTool) => tools.set(tool.id, tool)),
  } as unknown as RuntimeToolRegistry;
  const chat = {
    list: vi.fn(async (): Promise<unknown> => ({ chats: [] })),
    read: vi.fn(async (): Promise<unknown> => ({ messages: [] })),
    send: vi.fn<Send>(async () => ({ status: "sent" })),
  };
  const searchTargets = vi.fn();
  const authorize = vi.fn(async () => undefined);
  registerPicaChatTools(registry, {
    chat,
    searchTargets,
    authorize,
    spend: () => isBudgetLeft,
  } as unknown as PicaChatToolParts);
  const signal = new AbortController().signal;
  const context: RuntimeExecutionContext = {
    userId: "u1",
    sessionId: "s1",
    runId: "r1",
    signal,
    authorize,
  };
  const call = (id: string, input: unknown): Promise<unknown> => {
    const tool = tools.get(id);
    if (!tool) throw new Error(`Missing tool: ${id}`);
    return tool.execute(input, context);
  };
  return { call, chat, searchTargets, authorize, tools };
}

it("lists and reads chats as the account of the job", async () => {
  const { call, chat, authorize } = setup();

  await expect(call("chats_list", {})).resolves.toEqual({
    ok: true,
    result: '{"chats":[]}',
    error: null,
  });
  await call("chats_list", { cursor: "c" });
  await call("chat_read", { chatId: "c1" });
  await call("chat_read", { chatId: "c1", beforeMessageId: "m1" });

  expect(chat.list).toHaveBeenNthCalledWith(1, "u1", { cursor: null });
  expect(chat.list).toHaveBeenNthCalledWith(2, "u1", { cursor: "c" });
  expect(chat.read).toHaveBeenNthCalledWith(1, "u1", {
    chatId: "c1",
    beforeMessageId: null,
  });
  expect(chat.read).toHaveBeenNthCalledWith(2, "u1", {
    chatId: "c1",
    beforeMessageId: "m1",
  });
  expect(authorize).toHaveBeenCalledTimes(4);
});

it("sends with the defaults of waiting", async () => {
  const { call, chat } = setup();

  await call("chat_send", { chatId: "c1", text: "hi" });
  await call("chat_send", {
    chatId: "c1",
    text: "hi",
    waitForReply: true,
    timeoutSeconds: 7,
  });

  expect(chat.send).toHaveBeenNthCalledWith(
    1,
    "u1",
    {
      chatId: "c1",
      target: undefined,
      text: "hi",
      waitForReply: false,
      timeoutSeconds: 50,
    },
    expect.anything(),
  );
  expect(chat.send.mock.calls[0]?.[2]).toHaveProperty("reachability");
  expect(chat.send).toHaveBeenNthCalledWith(
    2,
    "u1",
    expect.objectContaining({ waitForReply: true, timeoutSeconds: 7 }),
    expect.anything(),
  );
});

it("stops at the step limit", async () => {
  const { call, chat } = setup(false);

  await expect(call("chats_list", {})).resolves.toEqual({
    ok: false,
    result: null,
    error: "STEP_LIMIT",
  });
  expect(chat.list).not.toHaveBeenCalled();
});

it("reports a chat refusal with its details and rethrows other errors", async () => {
  const { call, chat } = setup();
  chat.list.mockRejectedValueOnce(
    new AgentChatError("chat_paused" as never, { limit: 10 }),
  );
  chat.list.mockRejectedValueOnce(new AgentChatError("chat_paused" as never));
  chat.list.mockRejectedValueOnce(new Error("boom"));

  await expect(call("chats_list", {})).resolves.toEqual({
    ok: false,
    result: '{"details":{"limit":10}}',
    error: "CHAT_PAUSED",
  });
  await expect(call("chats_list", {})).resolves.toMatchObject({
    result: null,
  });
  await expect(call("chats_list", {})).rejects.toThrow("boom");
});

async function reachOf(
  searchTargets: ReturnType<typeof setup>["searchTargets"],
  chat: ReturnType<typeof setup>["chat"],
  call: ReturnType<typeof setup>["call"],
): Promise<boolean> {
  let isReachable = false;
  chat.send.mockImplementationOnce(
    async (userId: string, input: unknown, options: ReachOptions) => {
      void userId;
      void input;
      isReachable = await options.reachability.canReach({
        id: "p1",
        name: "Pia",
        type: "person",
      });
      return {};
    },
  );
  await call("chat_send", { chatId: "c", text: "x" });
  void searchTargets;
  return isReachable;
}

it("finds a reachable target on a later page", async () => {
  const { call, chat, searchTargets } = setup();
  searchTargets
    .mockResolvedValueOnce({
      ok: true,
      result: { targets: [], nextCursor: "n" },
    })
    .mockResolvedValueOnce({
      ok: true,
      result: {
        targets: [{ id: "p1", targetType: "person" }],
        nextCursor: null,
      },
    });

  await expect(reachOf(searchTargets, chat, call)).resolves.toBe(true);
  expect(searchTargets).toHaveBeenNthCalledWith(
    2,
    "u1",
    expect.objectContaining({ cursor: "n", text: "Pia", targetType: "person" }),
  );
});

it("does not reach a target a failed or malformed search lists", async () => {
  const failed = setup();
  failed.searchTargets.mockResolvedValueOnce({ ok: false, result: null });
  await expect(
    reachOf(failed.searchTargets, failed.chat, failed.call),
  ).resolves.toBe(false);

  const malformed = setup();
  malformed.searchTargets.mockResolvedValueOnce({ ok: true, result: 5 });
  await expect(
    reachOf(malformed.searchTargets, malformed.chat, malformed.call),
  ).resolves.toBe(false);
});

it("gives up at the end of the pages or after the page limit", async () => {
  const ended = setup();
  ended.searchTargets.mockResolvedValueOnce({
    ok: true,
    result: { targets: [], nextCursor: null },
  });
  await expect(
    reachOf(ended.searchTargets, ended.chat, ended.call),
  ).resolves.toBe(false);

  const endless = setup();
  endless.searchTargets.mockResolvedValue({
    ok: true,
    result: { targets: [], nextCursor: "more" },
  });
  await expect(
    reachOf(endless.searchTargets, endless.chat, endless.call),
  ).resolves.toBe(false);
  expect(endless.searchTargets).toHaveBeenCalledTimes(5);
});
