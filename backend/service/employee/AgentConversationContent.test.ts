import { expect, it, vi } from "vitest";

import { conversationTurnPreparation } from "./AgentConversationContent";

import type { ConversationAgentRequest } from "@/backend/service/conversation/ConversationAgentReplies";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

async function* chunks(...parts: Uint8Array[]): AsyncIterable<Uint8Array> {
  for (const part of parts) yield part;
  await Promise.resolve();
}

function requestOf(
  overrides: Record<string, unknown>,
): ConversationAgentRequest {
  return {
    conversation: { id: "conv" },
    ...overrides,
  } as unknown as ConversationAgentRequest;
}

function setup(): {
  prepare: NonNullable<ReturnType<typeof conversationTurnPreparation>>;
  prepareTurn: ReturnType<typeof vi.fn>;
} {
  const prepareTurn = vi.fn(async () => ({
    prompt: "prompt",
    throughSequence: 7,
    attachments: [
      { id: "f1", name: "a.txt", mimeType: "text/plain", sizeBytes: 3 },
    ],
  }));
  const prepare = conversationTurnPreparation(
    requestOf({
      prepareTurn,
      openAttachment: () => chunks(bytes("ab"), bytes("cdef")),
    }),
  );
  if (!prepare) throw new Error("expected a preparation");
  return { prepare, prepareTurn };
}

it("prepares nothing without turn or attachment access", () => {
  expect(conversationTurnPreparation(requestOf({}))).toBeUndefined();
  expect(
    conversationTurnPreparation(requestOf({ prepareTurn: vi.fn() })),
  ).toBeUndefined();
});

it("maps the turn and passes the resume flag", async () => {
  const { prepare, prepareTurn } = setup();

  const first = await prepare(null);
  const resumed = await prepare(4, true);

  expect(prepareTurn).toHaveBeenNthCalledWith(1, null);
  expect(prepareTurn).toHaveBeenNthCalledWith(2, 4, true);
  expect(first.text).toBe("prompt");
  expect(first.throughSequence).toBe(7);
  expect(first.attachments).toEqual([
    {
      id: "f1",
      fileName: "a.txt",
      contentType: "text/plain",
      size: 3,
      sessionId: "conv",
      messageId: null,
      storageName: "f1",
    },
  ]);
  expect(resumed.attachments).toHaveLength(1);
});

it("reads bytes within the limit and refuses a larger file", async () => {
  const { prepare } = setup();
  const turn = await prepare(null);
  const [file] = turn.attachments;
  if (!file || !turn.attachmentReader) throw new Error("expected a reader");

  expect(await turn.attachmentReader.readBytes(file, 10)).toEqual(
    Buffer.from("abcdef"),
  );
  expect(await turn.attachmentReader.readBytes(file, 3)).toBeNull();
});

it("reads text truncated to the maximum", async () => {
  const { prepare } = setup();
  const turn = await prepare(null);
  const [file] = turn.attachments;
  if (!file || !turn.attachmentReader) throw new Error("expected a reader");

  expect(await turn.attachmentReader.readText(file, 3)).toBe("abc");
  expect(await turn.attachmentReader.readText(file, 100)).toBe("abcdef");
});

it("rejects files outside the turn", async () => {
  const { prepare } = setup();
  const turn = await prepare(null);
  const [file] = turn.attachments;
  if (!file || !turn.attachmentReader) throw new Error("expected a reader");

  await expect(
    turn.attachmentReader.readBytes({ ...file, id: "other" }, 10),
  ).rejects.toThrow("outside this turn");
});
