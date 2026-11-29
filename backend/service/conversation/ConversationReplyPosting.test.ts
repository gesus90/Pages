import { beforeEach, expect, it, vi } from "vitest";

import { ConversationDeliveryRepository } from "@/backend/database/repositories/conversation/ConversationDeliveryRepository";
import { logCaughtError } from "@/backend/logging/Logger";
import { CONVERSATION_TEXT_MAXIMUM_LENGTH } from "@/definition/Conversation";

import { ConversationAccounts } from "./ConversationDirectory";
import { postConversationReply } from "./ConversationReplyPosting";

import type {
  NewConversationMessage,
  StoredConversationMessage,
} from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type { ConversationNotice } from "@/definition/Conversation";
import type { ConversationKind } from "@/definition/Conversation";
import type { ConversationWebPackageManifest } from "@/definition/ConversationInteractiveContent";
import type { User } from "@/definition/User";
import type { AgentFile } from "./content/ConversationAgentFiles";
import type { ConversationAccount } from "./ConversationDirectory";
import type { LiveAnswerSink } from "./ConversationLiveAnswer";
import type { ReplyPostHost } from "./ConversationReplyPosting";
import type {
  ConversationReplyJob,
  ConversationReplyRunnerDependencies,
} from "./ConversationReplyTypes";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const TIME = "2026-02-03T04:05:06.000Z";

function user(id: string, isAgent: boolean): User {
  return {
    id,
    username: `user-${id}`,
    displayName: id.toUpperCase(),
    role: "employee",
    isActive: true,
    mustChangePassword: false,
    ...(isAgent ? { isAgent: true } : {}),
  };
}

function account(id: string, isAgent: boolean): ConversationAccount {
  return {
    user: user(id, isAgent),
    participant: {
      id,
      kind: isAgent ? "agent" : "human",
      name: `Name ${id}`,
      color: null,
    },
    role: "",
    isAvailable: true,
  };
}

const ACCOUNTS = new ConversationAccounts(
  new Map([
    ["u1", account("u1", false)],
    ["u2", account("u2", false)],
    ["a1", account("a1", true)],
  ]),
);

function job(
  kind: ConversationKind = "group",
  triggerMessageId = "o1",
): ConversationReplyJob {
  return {
    round: {
      originMessageId: "o1",
      conversation: {
        id: "c1",
        kind,
        name: "Team",
        lastActivityAt: TIME,
        isMuted: false,
        unreadCount: 0,
      },
      memberIds: ["u1", "u2", "a1"],
      person: user("u1", false),
    },
    agentId: "a1",
    trigger: "mention",
    triggerMessageId,
    reason: "reason",
  };
}

function storedMessage(): StoredConversationMessage {
  return {
    id: "answer-1",
    sequence: 9,
    conversationId: "c1",
    senderId: "a1",
    clientMessageId: "reply-o1",
    text: "stored",
    mentions: [],
    createdAt: TIME,
    voice: null,
    notice: null,
  };
}

function file(name: string, overrides: Partial<AgentFile> = {}): AgentFile {
  return {
    path: `/work/${name}`,
    name,
    mimeType: "text/plain",
    sizeBytes: 1,
    lineIndex: 0,
    ...overrides,
  };
}

const MANIFEST: ConversationWebPackageManifest = {
  format: "pages-web-package",
  version: 1,
  engine: { name: "godot", version: "4.3" },
  renderer: "compatibility",
  threads: false,
  executable: "index",
  files: [
    { path: "index.js", sizeBytes: 1, sha256: "a".repeat(64) },
    { path: "index.wasm", sizeBytes: 1, sha256: "b".repeat(64) },
    { path: "index.pck", sizeBytes: 1, sha256: "c".repeat(64) },
  ],
};

function sink(answer?: object): LiveAnswerSink {
  return {
    start: vi.fn(),
    complete: vi.fn(() =>
      answer ? { answerId: "live", durationMs: 1, tools: [] } : undefined,
    ),
    journaled: vi.fn(),
    thought: vi.fn(),
    cancelTools: vi.fn(),
    useModel: vi.fn(),
    finish: vi.fn(),
  };
}

type InsertMessage = (
  message: NewConversationMessage,
  ...rest: unknown[]
) => Promise<{ message: StoredConversationMessage; isNew: boolean }>;

interface Setup {
  readonly host: ReplyPostHost;
  readonly dependencies: ConversationReplyRunnerDependencies;
  readonly insert: ReturnType<typeof vi.fn<InsertMessage>>;
  readonly setState: ReturnType<typeof vi.fn>;
  readonly select: ReturnType<typeof vi.fn>;
  readonly stage: ReturnType<typeof vi.fn>;
  readonly bind: ReturnType<typeof vi.fn>;
  readonly release: ReturnType<typeof vi.fn>;
  readonly describe: ReturnType<typeof vi.fn>;
}

function setup(
  extra: Partial<ConversationReplyRunnerDependencies> = {},
): Setup {
  const insert = vi.fn<InsertMessage>(async () => ({
    message: storedMessage(),
    isNew: true,
  }));
  const select = vi.fn(async (text: string) => ({
    text,
    files: [],
    lines: text.split("\n"),
  }));
  const stage = vi.fn().mockResolvedValue({ id: "att-1" });
  const bind = vi.fn(async () => undefined);
  const release = vi.fn(async () => undefined);
  const describe = vi.fn(async () => new Map());
  const setState = vi.fn(async () => undefined);
  const dependencies: ConversationReplyRunnerDependencies = {
    conversations: { findForMember: vi.fn() },
    messages: {
      find: vi.fn(),
      history: vi.fn(),
      insert,
      contextCount: vi.fn(),
    },
    directory: { read: vi.fn() },
    runner: { answer: vi.fn() },
    rounds: {
      setTargetState: vi.fn(),
      deliveries: new ConversationDeliveryRepository({
        query: vi.fn(async () => []),
        execute: vi.fn(async () => undefined),
      }),
    },
    contexts: { promptContext: vi.fn() },
    events: { publish: vi.fn() },
    publisher: { publish: vi.fn() },
    agentFiles: { select, open: vi.fn(() => (async function* () {})()) },
    attachments: { stage, bind, release, open: vi.fn() },
    content: { describe },
    ...extra,
  };
  return {
    host: { dependencies, now: () => TIME, setState },
    dependencies,
    insert,
    setState,
    select,
    stage,
    bind,
    release,
    describe,
  };
}

function reply(
  text: string,
  notice: ConversationNotice | null = null,
  liveAnswer?: LiveAnswerSink,
): Parameters<typeof postConversationReply>[3] {
  return { text, notice, ...(liveAnswer ? { liveAnswer } : {}) };
}

beforeEach(() => {
  vi.mocked(logCaughtError).mockClear();
});

it("stores the answer, announces it and returns the message", async () => {
  const { host, insert, setState, dependencies } = setup();
  const live = sink(undefined);

  const message = await postConversationReply(
    host,
    job(),
    ACCOUNTS,
    reply("Hallo @user-u2", null, live),
  );

  expect(message).toMatchObject({ id: "answer-1", sender: { id: "a1" } });
  expect(insert).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: "c1",
      senderId: "a1",
      clientMessageId: "reply-o1",
      text: "Hallo @user-u2",
      mentions: ["u2"],
      createdAt: TIME,
      notice: null,
    }),
    { type: "conversation.changed", id: "c1" },
  );
  expect(insert.mock.calls[0]?.[0]).not.toHaveProperty("agentAnswer");
  expect(live.finish).toHaveBeenCalledWith({
    messageId: "answer-1",
    state: "answered",
  });
  expect(setState).toHaveBeenCalledWith(job(), "answered", {
    replyMessageId: "answer-1",
    notice: null,
  });
  expect(dependencies.publisher.publish).toHaveBeenCalledWith({
    type: "conversation.changed",
    id: "c1",
  });
  expect(dependencies.events.publish).toHaveBeenCalledWith({
    kind: "message",
    message,
    recipientIds: ["u1", "u2", "a1"],
  });
});

it("keys the answer to a later message by that message and keeps its agent answer", async () => {
  const { host, insert } = setup();

  await postConversationReply(
    host,
    job("group", "t2"),
    ACCOUNTS,
    reply("text", null, sink({})),
  );

  expect(insert).toHaveBeenCalledWith(
    expect.objectContaining({
      clientMessageId: "reply-o1:t2",
      agentAnswer: { answerId: "live", durationMs: 1, tools: [] },
    }),
    expect.anything(),
  );
});

it("shortens the text and finds no mentions in a direct conversation", async () => {
  const { host, insert } = setup();

  await postConversationReply(
    host,
    job("direct"),
    ACCOUNTS,
    reply(`@user-u2${"x".repeat(CONVERSATION_TEXT_MAXIMUM_LENGTH)}`),
  );

  const stored = insert.mock.calls[0]?.[0];
  expect(Array.from(stored.text)).toHaveLength(
    CONVERSATION_TEXT_MAXIMUM_LENGTH,
  );
  expect(stored.mentions).toEqual([]);
});

it("stores a hint without reading files and returns no message", async () => {
  const { host, dependencies, select, setState } = setup({
    references: { select: vi.fn(), bind: vi.fn() },
  });
  const live = sink();

  const message = await postConversationReply(
    host,
    job(),
    ACCOUNTS,
    reply("@user-u2 hint", "agent_failed", live),
  );

  expect(message).toBeNull();
  expect(select).not.toHaveBeenCalled();
  expect(dependencies.references?.select).not.toHaveBeenCalled();
  expect(live.finish).not.toHaveBeenCalled();
  expect(setState).toHaveBeenCalledWith(job(), "failed", {
    replyMessageId: "answer-1",
    notice: "agent_failed",
  });
  expect(dependencies.events.publish).toHaveBeenCalledTimes(1);
});

it("falls back to an empty content for a message without described content", async () => {
  const { host, describe } = setup();
  describe.mockResolvedValue(
    new Map([["answer-1", { attachments: [], links: [] }]]),
  );

  const message = await postConversationReply(
    host,
    job(),
    ACCOUNTS,
    reply("x"),
  );

  expect(message?.attachments).toEqual([]);
});

it("keeps the first answer of a repeated store and releases the copies", async () => {
  const { host, insert, stage, release, select, setState, dependencies } =
    setup();
  insert.mockResolvedValue({ message: storedMessage(), isNew: false });
  select.mockResolvedValue({
    text: "x",
    files: [file("a.txt")],
    lines: ["x"],
  });

  const message = await postConversationReply(
    host,
    job(),
    ACCOUNTS,
    reply("x", null, sink()),
  );

  expect(message).toBeNull();
  expect(stage).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledWith("a1", ["att-1"]);
  expect(setState).toHaveBeenCalledTimes(1);
  expect(dependencies.events.publish).not.toHaveBeenCalled();
});

it("does not release anything for a repeated store without files", async () => {
  const { host, insert, release } = setup();
  insert.mockResolvedValue({ message: storedMessage(), isNew: false });

  await postConversationReply(host, job(), ACCOUNTS, reply("x"));

  expect(release).not.toHaveBeenCalled();
});

it("releases the staged files and rethrows when the message cannot be stored", async () => {
  const { host, insert, release, select } = setup();
  const error = new Error("down");
  insert.mockRejectedValue(error);
  select.mockResolvedValue({ text: "x", files: [file("a.txt")], lines: ["x"] });

  await expect(
    postConversationReply(host, job(), ACCOUNTS, reply("x")),
  ).rejects.toBe(error);
  expect(release).toHaveBeenCalledWith("a1", ["att-1"]);
});

it("logs a release that fails", async () => {
  const { host, insert, release, select } = setup();
  const error = new Error("release");
  insert.mockRejectedValue(new Error("down"));
  release.mockRejectedValue(error);
  select.mockResolvedValue({ text: "x", files: [file("a.txt")], lines: ["x"] });

  await expect(
    postConversationReply(host, job(), ACCOUNTS, reply("x")),
  ).rejects.toThrow("down");
  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationAgentReplies",
    error,
  );
});

it("stores files, packages and start images and binds them to the answer", async () => {
  const webPackages = {
    stage: vi.fn().mockResolvedValue({ id: "pkg-1" }),
  };
  const { host, stage, bind, select } = setup({ webPackages });
  const webPackage = {
    manifest: MANIFEST,
    manifestBytes: Buffer.from("{}"),
    files: [],
    directoryName: "export",
  };
  select.mockResolvedValue({
    text: "ignored",
    files: [
      file("plain.txt"),
      file("model.glb", { posterPath: "/work/model.png" }),
      file("pages-web-export.json", { webPackage, lineIndex: 2 }),
    ],
    lines: ["plain.txt", "model.glb", "pages-web-export.json", "rest"],
  });

  const message = await postConversationReply(
    host,
    job(),
    ACCOUNTS,
    reply("x"),
  );

  expect(stage).toHaveBeenCalledTimes(2);
  expect(stage.mock.calls[1]?.[1]).toMatchObject({
    name: "model.glb",
    thumbnail: { mimeType: "image/png" },
  });
  expect(webPackages.stage).toHaveBeenCalledWith(
    { conversationId: "c1", senderId: "a1" },
    webPackage,
  );
  expect(bind).toHaveBeenCalledWith(
    { id: "answer-1", conversationId: "c1", senderId: "a1" },
    ["att-1", "att-1", "pkg-1"],
  );
  expect(message).not.toBeNull();
});

it("attaches a manifest as plain JSON without the package store", async () => {
  const { host, stage, select } = setup();
  select.mockResolvedValue({
    text: "x",
    files: [
      file("pages-web-export.json", {
        webPackage: {
          manifest: MANIFEST,
          manifestBytes: Buffer.from("{}"),
          files: [],
          directoryName: "export",
        },
      }),
    ],
    lines: ["x"],
  });

  await postConversationReply(host, job(), ACCOUNTS, reply("x"));

  expect(stage).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ mimeType: "application/json" }),
  );
});

it("keeps the line of a file that cannot be stored with the reason", async () => {
  const { host, stage, insert, select } = setup();
  const error = new Error("disk");
  stage.mockRejectedValue(error);
  select.mockResolvedValue({
    text: "x",
    files: [file("a.txt")],
    lines: ["line of a.txt", "other"],
  });

  await postConversationReply(host, job(), ACCOUNTS, reply("x"));

  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationAgentReplies",
    error,
  );
  expect(insert.mock.calls[0]?.[0].text).toContain("other");
  expect(insert.mock.calls[0]?.[0].text).not.toBe("other");
});

it("logs a failed binding and releases the files", async () => {
  const { host, bind, release, select } = setup();
  const error = new Error("bind");
  bind.mockRejectedValue(error);
  select.mockResolvedValue({ text: "x", files: [file("a.txt")], lines: ["x"] });

  const message = await postConversationReply(
    host,
    job(),
    ACCOUNTS,
    reply("x"),
  );

  expect(message).not.toBeNull();
  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationAgentReplies",
    error,
  );
  expect(release).toHaveBeenCalledWith("a1", ["att-1"]);
});

it("shows the references of an answer and binds them", async () => {
  const reference = {
    attachmentId: "old",
    name: "old.txt",
    mimeType: "text/plain",
    sourceMessageId: "m0",
    sourceSenderId: "u1",
  };
  const references = {
    select: vi.fn(async () => ({
      text: "without lines",
      references: [reference],
    })),
    bind: vi.fn(async () => undefined),
  };
  const { host, select } = setup({ references });

  await postConversationReply(host, job(), ACCOUNTS, reply("anhang: old"));

  expect(references.select).toHaveBeenCalledWith("c1", "a1", "anhang: old");
  expect(select).toHaveBeenCalledWith("without lines");
  expect(references.bind).toHaveBeenCalledWith(storedMessage(), [reference]);
});

it("logs a reference binding that fails", async () => {
  const error = new Error("refs");
  const references = {
    select: vi.fn(async () => ({ text: "x", references: [] })),
    bind: vi.fn(async () => Promise.reject(error)),
  };
  const { host } = setup({ references });

  const message = await postConversationReply(
    host,
    job(),
    ACCOUNTS,
    reply("x"),
  );

  expect(message).not.toBeNull();
  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationAgentReplies",
    error,
  );
});

it("adds generated images up to the limit and releases the rest", async () => {
  const take = vi.fn(() => ["g1", "g2", "g3"]);
  const { host, bind, release, select } = setup({ generatedImages: { take } });
  select.mockResolvedValue({
    text: "x",
    files: Array.from({ length: 8 }, (_, index) => file(`f${String(index)}`)),
    lines: ["x"],
  });

  await postConversationReply(host, job(), ACCOUNTS, reply("x"));

  expect(take).toHaveBeenCalledWith({ agentId: "a1", conversationId: "c1" });
  expect(release).toHaveBeenCalledWith("a1", ["g3"]);
  expect(bind.mock.calls[0]?.[1]).toHaveLength(10);
});

it("never attaches generated images to a hint and releases them", async () => {
  const take = vi.fn(() => ["g1"]);
  const { host, bind, release } = setup({ generatedImages: { take } });

  await postConversationReply(
    host,
    job(),
    ACCOUNTS,
    reply("x", "agent_failed"),
  );

  expect(release).toHaveBeenCalledWith("a1", ["g1"]);
  expect(bind).not.toHaveBeenCalled();
});

it("adds no room for generated images when the files fill the limit", async () => {
  const take = vi.fn(() => ["g1"]);
  const { host, release, select } = setup({ generatedImages: { take } });
  select.mockResolvedValue({
    text: "x",
    files: Array.from({ length: 12 }, (_, index) => file(`f${String(index)}`)),
    lines: ["x"],
  });

  await postConversationReply(host, job(), ACCOUNTS, reply("x"));

  expect(release).toHaveBeenCalledWith("a1", ["g1"]);
});
