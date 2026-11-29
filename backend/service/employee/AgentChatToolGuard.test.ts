import { expect, it, vi } from "vitest";

import { AgentChatToolGuard } from "./AgentChatToolGuard";

import type { Mock } from "vitest";
import type { EmployeeStore } from "@/backend/database/repositories/employee/EmployeeStore";
import type { AgentChatTools } from "@/definition/AgentChat";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const scope = { agentId: "a1", conversationId: "own" };

interface Doubles {
  readonly guard: AgentChatToolGuard;
  readonly guarded: AgentChatTools;
  readonly tools: Record<"list" | "read" | "send", Mock>;
}

function setup(confidential: readonly string[] = ["secret"]): Doubles {
  const isConfidentialConversation = vi.fn(
    async (chat: string, id: string) =>
      chat === "a1" && confidential.includes(id),
  );
  const store = {
    chats: () => ({ isConfidentialConversation }),
  } as unknown as EmployeeStore;
  const tools = {
    list: vi.fn(),
    read: vi.fn(async () => "read"),
    send: vi.fn(),
  };
  const guarded = new AgentChatToolGuard({ store }).tools(
    tools as unknown as AgentChatTools,
    scope,
  );
  return { guard: new AgentChatToolGuard({ store }), guarded, tools };
}

it("hides the last message of foreign confidential chats", async () => {
  const { guarded, tools } = setup();
  tools.list.mockResolvedValue({
    next: 1,
    chats: [
      { id: "secret", lastMessage: "x" },
      { id: "own", lastMessage: "y" },
      { id: "open", lastMessage: "z" },
      { id: "secret", lastMessage: null },
    ],
  });

  const page = await guarded.list("a1", stub({}));

  expect(page).toEqual({
    next: 1,
    chats: [
      { id: "secret", lastMessage: null },
      { id: "own", lastMessage: "y" },
      { id: "open", lastMessage: "z" },
      { id: "secret", lastMessage: null },
    ],
  });
});

it("reads only chats that are readable", async () => {
  const { guarded, tools } = setup();

  expect(await guarded.read("a1", stub({ chatId: "open" }))).toBe("read");
  await expect(
    guarded.read("a1", stub({ chatId: "secret" })),
  ).rejects.toMatchObject({ code: "chat_not_found" });
  expect(tools.read).toHaveBeenCalledTimes(1);
});

it("sends without waiting into a foreign confidential chat", async () => {
  const { guarded, tools } = setup();
  tools.send.mockResolvedValue({
    chatId: "secret",
    messageId: "m",
    status: "replied",
    reply: "r",
  });

  const result = await guarded.send(
    "a1",
    stub({ chatId: "secret", waitForReply: true }),
    stub({ extra: 1 }),
  );

  expect(tools.send).toHaveBeenCalledWith(
    "a1",
    { chatId: "secret", waitForReply: false },
    { extra: 1 },
  );
  expect(result).toEqual({ chatId: "secret", messageId: "m", status: "sent" });
});

it("returns the result of an open chat and of a new chat", async () => {
  const { guarded, tools } = setup();
  const replied = { chatId: "open", messageId: "m", reply: "r" };
  tools.send.mockResolvedValueOnce(replied);
  tools.send.mockResolvedValueOnce({ chatId: "open", messageId: "n" });

  expect(await guarded.send("a1", stub({ chatId: "open" }), stub({}))).toBe(
    replied,
  );
  expect(await guarded.send("a1", stub({}), stub({}))).toEqual({
    chatId: "open",
    messageId: "n",
  });
  expect(tools.send).toHaveBeenLastCalledWith("a1", {}, {});
});

it("reveals no reply of a chat that turns out confidential", async () => {
  const { guarded, tools } = setup();
  tools.send.mockResolvedValue({
    chatId: "secret",
    messageId: "m",
    reply: "r",
  });

  expect(await guarded.send("a1", stub({}), stub({}))).toEqual({
    chatId: "secret",
    messageId: "m",
    status: "sent",
  });
});

it("guards the context reader of a group", async () => {
  const { guard } = setup();
  const read = vi.fn(async () => "ctx");
  const reader = guard.contextReader(read, scope);

  expect(await reader({ conversationId: "own" })).toBe("ctx");
  expect(await reader({ conversationId: "open" })).toBe("ctx");
  expect(await reader({ conversationId: 5 })).toBe("ctx");
  expect(await reader("text")).toBe("ctx");
  expect(await reader(null)).toBe("ctx");
  await expect(reader({ conversationId: "secret" })).rejects.toMatchObject({
    code: "not_found",
  });
  expect(read).toHaveBeenCalledTimes(5);
});
