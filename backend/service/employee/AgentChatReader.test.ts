import { expect, it, vi } from "vitest";

import { CHAT_READ_LIMITS } from "@/definition/AgentChatSession";

import { AgentChatReader } from "./AgentChatReader";

import type { AgentChatReaderDependencies } from "./AgentChatReader";

function setup(options: {
  readonly group?: readonly {
    sequence: number;
    senderId: string;
    createdAt: string;
    text: string;
  }[];
  readonly direct?: readonly {
    role: "user" | "assistant";
    createdAt: string;
    content: string;
  }[];
}): {
  reader: AgentChatReader;
  contentAfter: ReturnType<typeof vi.fn>;
} {
  const contentAfter = vi.fn(() => Promise.resolve(options.group ?? []));
  const dependencies = {
    messages: { messages: vi.fn(() => Promise.resolve(options.direct ?? [])) },
    conversationMessages: { contentAfter },
    directory: {
      read: vi.fn(() =>
        Promise.resolve({
          participant: (id: string) => ({ name: `Name ${id}` }),
        }),
      ),
    },
  } as unknown as AgentChatReaderDependencies;
  return { reader: new AgentChatReader(dependencies), contentAfter };
}

const group = { sessionId: "s", kind: "group", chatId: "c" } as const;
const direct = { sessionId: "s", kind: "direct", chatId: "c" } as const;

function groupMessage(
  sequence: number,
  text = "hi",
): {
  sequence: number;
  senderId: string;
  createdAt: string;
  text: string;
} {
  return { sequence, senderId: "u", createdAt: "2026-01-01", text };
}

it("reads a page of a group and names the next one", async () => {
  const { reader, contentAfter } = setup({
    group: [groupMessage(5), groupMessage(6), groupMessage(7)],
  });

  const page = await reader.read(group, "Agent", { ab: 4, limit: 2 });

  expect(contentAfter).toHaveBeenCalledWith("c", 4, 3);
  expect(page.messages.map((m) => m.nr)).toEqual([5, 6]);
  expect(page.messages[0]).toMatchObject({ from: "Name u", text: "hi" });
  expect(page.next).toBe(6);
});

it("ends a group at its last page", async () => {
  const { reader } = setup({ group: [groupMessage(5)] });

  const page = await reader.read(group, "Agent", { ab: 4, limit: 2 });

  expect(page.next).toBeNull();
});

it("takes absent or invalid paging as the defaults", async () => {
  const { reader, contentAfter } = setup({});

  await reader.read(group, "Agent", null);
  await reader.read(group, "Agent", { ab: -1, limit: 0 });
  await reader.read(group, "Agent", { ab: "x", limit: 1.5 });
  await reader.read(group, "Agent", { ab: 1, limit: 100_000 });

  expect(contentAfter.mock.calls.map((call) => call.slice(1))).toEqual([
    [0, CHAT_READ_LIMITS.messages + 1],
    [0, CHAT_READ_LIMITS.messages + 1],
    [0, CHAT_READ_LIMITS.messages + 1],
    [1, CHAT_READ_LIMITS.messages + 1],
  ]);
});

it("reads a direct chat from a position with the roles named", async () => {
  const { reader } = setup({
    direct: [
      { role: "user", createdAt: "t1", content: "a" },
      { role: "assistant", createdAt: "t2", content: "b" },
      { role: "user", createdAt: "t3", content: "c" },
    ],
  });

  const first = await reader.read(direct, "Agent", { ab: 0, limit: 2 });
  const last = await reader.read(direct, "Agent", { ab: 2, limit: 2 });

  expect(first.messages.map((m) => [m.nr, m.from])).toEqual([
    [1, "person"],
    [2, "Agent"],
  ]);
  expect(first.next).toBe(2);
  expect(last.messages.map((m) => m.nr)).toEqual([3]);
  expect(last.next).toBeNull();
});

it("redacts credentials and shortens long texts", async () => {
  const long = "x".repeat(CHAT_READ_LIMITS.characters + 5);
  const { reader } = setup({
    direct: [
      { role: "user", createdAt: "t", content: long },
      {
        role: "user",
        createdAt: "t",
        content: "y".repeat(CHAT_READ_LIMITS.characters),
      },
    ],
  });

  const page = await reader.read(direct, "Agent", {});

  expect(page.messages[0]?.text).toBe(
    `${"x".repeat(CHAT_READ_LIMITS.characters)}\n[gekürzt]`,
  );
  expect(page.messages[1]?.text).toHaveLength(CHAT_READ_LIMITS.characters);
});

it("ends the paging when the last message of a full page has no sequence", async () => {
  const unnumbered = { ...groupMessage(1), sequence: undefined };
  const { reader } = setup({
    group: [unnumbered, groupMessage(2)] as unknown as ReturnType<
      typeof groupMessage
    >[],
  });

  const page = await reader.read(group, "Agent", { limit: 1 });

  expect(page.next).toBeNull();
});
