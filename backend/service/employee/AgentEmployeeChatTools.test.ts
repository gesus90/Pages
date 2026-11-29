import { expect, it, vi } from "vitest";

import {
  answerFileToolOf,
  attachmentToolOf,
  chatToolsOf,
  imageToolOf,
  mediaToolOf,
} from "./AgentEmployeeChatTools";

import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => ({
  image: vi.fn(() => "image-tool"),
  media: vi.fn(() => "media-tool"),
  attachment: vi.fn(() => "attachment-tool"),
}));

vi.mock("./AgentImageTool", () => ({ agentImageTool: mocks.image }));
vi.mock("./AgentMediaTool", () => ({ agentMediaTool: mocks.media }));
vi.mock("./AgentAttachmentTool", () => ({
  agentAttachmentTool: mocks.attachment,
}));
vi.mock(
  "@/backend/service/conversation/content/ConversationAnswerFiles",
  () => ({
    ConversationAnswerFiles: class {
      public readonly values: unknown[];

      public constructor(...values: unknown[]) {
        this.values = values;
      }
    },
  }),
);

const agent = { id: "agent", displayName: "Pica" } as unknown as User;
const ownChat = { sessionId: "s1" };

type Dependencies = Parameters<typeof chatToolsOf>[0];
type Scope = Parameters<typeof chatToolsOf>[2];

function dependencies(overrides: Record<string, unknown> = {}): Dependencies {
  return overrides;
}

function scope(own?: { sessionId: string }): Scope {
  return { scope: "scope", own } as unknown as Scope;
}

it("offers no chat tools without dependencies", () => {
  expect(chatToolsOf(dependencies(), agent, scope())).toEqual({});
  expect(chatToolsOf(dependencies(), agent, scope(ownChat))).toEqual({});
});

it("offers the plain tools without a guard", () => {
  const chat = { name: "chat" };
  const readForAgent = vi.fn().mockResolvedValue("context");

  const tools = chatToolsOf(
    dependencies({
      agentChat: () => chat,
      conversationContext: { readForAgent },
    }),
    agent,
    scope(),
  );

  expect(tools.agentChat).toBe(chat);
  void tools.readConversationContext?.("in");
  expect(readForAgent).toHaveBeenCalledWith("agent", "in");
});

it("routes the tools through the guard", async () => {
  const chat = { name: "chat" };
  const guarded = { name: "guarded" };
  const toolGuard = {
    tools: vi.fn().mockReturnValue(guarded),
    contextReader: vi.fn().mockReturnValue("reader"),
  };

  const tools = chatToolsOf(
    dependencies({
      agentChat: () => chat,
      conversationContext: { readForAgent: vi.fn() },
      toolGuard,
    }),
    agent,
    scope(),
  );

  expect(tools).toEqual({
    agentChat: guarded,
    readConversationContext: "reader",
  });
  expect(toolGuard.tools).toHaveBeenCalledWith(chat, "scope");
});

it("offers the own chat tools when the turn owns the chat", async () => {
  const read = vi.fn().mockResolvedValue("read");
  const logbook = { tools: vi.fn().mockReturnValue("logbook-tools") };
  const recipes = { tools: vi.fn().mockReturnValue("recipe-tools") };

  const tools = chatToolsOf(
    dependencies({
      chatReader: { read },
      logbook: () => logbook,
      recipes,
    }),
    agent,
    scope(ownChat),
  );

  expect(tools.logbook).toBe("logbook-tools");
  expect(tools.recipes).toBe("recipe-tools");
  expect(await tools.readOwnChat?.("q")).toBe("read");
  expect(read).toHaveBeenCalledWith(ownChat, "Pica", "q");
  expect(logbook.tools).toHaveBeenCalledWith({
    agentId: "agent",
    sessionId: "s1",
  });
});

it("offers no own chat tools without an own chat", () => {
  const tools = chatToolsOf(
    dependencies({
      chatReader: { read: vi.fn() },
      logbook: () => ({ tools: vi.fn() }),
    }),
    agent,
    scope(),
  );

  expect(tools).toEqual({});
});

const turn = { agent, model: "m" } as unknown as Parameters<
  typeof imageToolOf
>[1];

it("offers the image tool only inside a conversation", () => {
  const images = {} as unknown as Parameters<typeof imageToolOf>[0];

  expect(imageToolOf(undefined, { ...turn, conversationId: "c" })).toEqual({});
  expect(imageToolOf(images, { ...turn, conversationId: null })).toEqual({});
  expect(imageToolOf(images, { ...turn, conversationId: "c" })).toEqual({
    generateImages: "image-tool",
  });
});

it("offers the media tool only inside a conversation", () => {
  const media = {} as unknown as Parameters<typeof mediaToolOf>[0];

  expect(mediaToolOf(undefined, { ...turn, conversationId: "c" })).toEqual({});
  expect(mediaToolOf(media, { ...turn, conversationId: null })).toEqual({});
  expect(mediaToolOf(media, { ...turn, conversationId: "c" })).toEqual({
    generateMedia: "media-tool",
  });
});

it("offers the attachment tool with the image ability of the model", () => {
  const attachments = {} as unknown as Parameters<typeof attachmentToolOf>[0];
  const base = { agentId: "agent", conversationId: "c" };

  expect(
    attachmentToolOf(undefined, {
      ...base,
      assignment: { supportsImages: true },
    }),
  ).toEqual({});
  expect(
    attachmentToolOf(attachments, {
      ...base,
      conversationId: null,
      assignment: { supportsImages: true },
    }),
  ).toEqual({});
  expect(
    attachmentToolOf(attachments, {
      ...base,
      assignment: { supportsImages: false },
    }),
  ).toEqual({ readAttachments: "attachment-tool" });
  expect(mocks.attachment).toHaveBeenLastCalledWith(attachments, {
    agentId: "agent",
    conversationId: "c",
    canSeeImages: false,
  });
  attachmentToolOf(attachments, {
    ...base,
    assignment: { supportsImages: undefined },
  });
  expect(mocks.attachment).toHaveBeenLastCalledWith(
    attachments,
    expect.objectContaining({ canSeeImages: true }),
  );
});

it("offers answer files by conversation", () => {
  const files = {} as unknown as Parameters<typeof answerFileToolOf>[0];

  expect(
    answerFileToolOf(files, { agentId: "a", conversationId: null }),
  ).toEqual({});
  expect(
    answerFileToolOf(undefined, { agentId: "a", conversationId: "c" }),
  ).toEqual({ answerFiles: null });
  expect(
    answerFileToolOf(files, { agentId: "a", conversationId: "c" }),
  ).toMatchObject({
    answerFiles: { values: [files, { agentId: "a", conversationId: "c" }] },
  });
});
