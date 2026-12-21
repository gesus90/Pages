import { beforeEach, expect, it, vi } from "vitest";

import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { ChatError } from "@/backend/error/ChatErrors";

import { ChatService } from "./ChatService";

import type { ChatServiceDependencies } from "./ChatService";
import type { ChatAttachmentReader } from "./ChatAttachmentContent";
import type { User } from "@/definition/User";

vi.mock("./ChatAttachmentContent", () => ({
  CHAT_ATTACHMENT_CHARACTERS: 100,
  chatSelectionItem: vi.fn((attachment: { id: string }) => ({
    attachmentId: attachment.id,
  })),
  readChatAgentAttachment: vi.fn(),
}));

vi.mock("./ChatPrompt", () => ({
  createChatInstructions: vi.fn(() => "INSTRUCTIONS"),
  createChatPrompt: vi.fn(() => "PROMPT"),
}));

vi.mock("./acp/PicaAcpRunners", () => ({
  isPicaAcpProvider: (provider: string) => provider === "acp-provider",
}));

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
}));

const { createChatInstructions } = await import("./ChatPrompt");
const { readChatAgentAttachment } = await import("./ChatAttachmentContent");

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const actor = doubleOf<User>({
  displayName: "Ann",
  id: "u1",
  isActive: true,
  mustChangePassword: false,
});

const session = { id: "s1", lastMessageAt: null };
const sessionId = "alpha-beta-gamma-delta-epsilon";

function agentOf(provider: string): never {
  return doubleOf<never>({ connection: { provider }, model: "m" });
}

function requestOf(overrides: Record<string, unknown> = {}): unknown {
  return { requestId: "r1", sessionId, text: "Hallo", ...overrides };
}

const messages = {
  append: vi.fn(),
  findByClientId: vi.fn(),
  messages: vi.fn(),
};
const sessions = { require: vi.fn() };
const attachments = {
  link: vi.fn(),
  pending: vi.fn(),
  readText: vi.fn(),
};
const execution = { run: vi.fn() };
const tools = { run: vi.fn() };
const agents = { resolve: vi.fn() };
const languages = { findByUserId: vi.fn() };
const requests = {
  cancel: vi.fn(),
  run: vi.fn(),
  shutdown: vi.fn(),
};
const acp = { outcome: vi.fn(), start: vi.fn(), steer: vi.fn() };

function legacyOf(extra: Partial<ChatServiceDependencies> = {}): ChatService {
  return new ChatService({
    agents,
    attachments,
    languages,
    messages,
    mode: "legacy-actions",
    execution,
    protectedInstructions: async () => ({ agents: "a", soul: "s" }),
    requests,
    sessions,
    settings: { instruction: async () => "supplement" },
    tools,
    ...extra,
  } as unknown as ChatServiceDependencies);
}

function nativeOf(
  extra: Record<string, unknown> = {},
  withAcp = true,
): ChatService {
  return new ChatService({
    agents,
    attachments,
    languages,
    messages,
    mode: "acp",
    ...(withAcp ? { acp } : {}),
    protectedInstructions: async () => ({ agents: "a", soul: "s" }),
    requests,
    sessions,
    settings: { instruction: async () => null },
    ...extra,
  } as unknown as ChatServiceDependencies);
}

beforeEach(() => {
  vi.clearAllMocks();
  let counter = 0;
  messages.append.mockImplementation(async (user, currentSession, input) => {
    void user;
    void currentSession;
    return { id: `m${(counter += 1)}`, ...input };
  });
  messages.findByClientId.mockResolvedValue(null);
  messages.messages.mockResolvedValue([]);
  sessions.require.mockResolvedValue(session);
  attachments.pending.mockResolvedValue([]);
  agents.resolve.mockResolvedValue(agentOf("openai"));
  languages.findByUserId.mockResolvedValue(null);
  requests.run.mockImplementation(async (user, id, work) => {
    void user;
    void id;
    return work(new AbortController().signal);
  });
  requests.shutdown.mockResolvedValue(undefined);
  execution.run.mockResolvedValue("Antwort");
});

it("rejects invalid send requests before running anything", async () => {
  const service = legacyOf();
  const failures: [unknown, string][] = [
    ["nothing", "invalidInput"],
    [requestOf({ text: 5 }), "invalidInput"],
    [requestOf({ text: "  " }), "emptyMessage"],
    [requestOf({ text: "", attachmentIds: "x" }), "emptyMessage"],
    [requestOf({ text: "x".repeat(20_001) }), "messageTooLong"],
    [requestOf({ text: "password: abcdefghij" }), "credentialsInText"],
    [requestOf({ requestId: "bad id" }), "invalidInput"],
    [requestOf({ requestId: 3 }), "invalidInput"],
    [requestOf({ clientMessageId: "bad id" }), "invalidInput"],
    [requestOf({ sessionId: "x" }), "invalidInput"],
  ];

  for (const [input, code] of failures)
    await expect(service.send(actor, input)).rejects.toMatchObject({ code });
  await expect(
    service.send({ ...actor, isActive: false }, requestOf()),
  ).rejects.toBeInstanceOf(ChatError);
});

it("refuses the legacy send in ACP mode", async () => {
  await expect(nativeOf().send(actor, requestOf())).rejects.toMatchObject({
    code: "acpProviderUnsupported",
  });
});

it("answers a legacy message and stores both sides", async () => {
  attachments.pending.mockResolvedValue([
    { fileName: "a.txt", id: "a1", size: 1, contentType: "text/plain" },
  ]);
  vi.mocked(readChatAgentAttachment).mockResolvedValue({
    kind: "text",
    text: "body",
    transfer: "full",
    isExtracted: false,
  });
  const selections = vi.fn(async () => undefined);
  const claim = vi.fn(async () => [
    { id: "f1", fileName: "f.txt", contentType: "text/plain", size: 1 },
  ]);
  const discard = vi.fn(async () => undefined);

  const reply = await legacyOf({
    answerFiles: { claim, discard },
    selections,
  }).send(actor, requestOf({ attachmentIds: ["a1"] }));

  expect(reply.answer).toMatchObject({
    content: "Antwort",
    attachments: [{ id: "f1" }],
  });
  expect(reply.question.attachments).toHaveLength(1);
  expect(reply).not.toHaveProperty("temporaryPasswords");
  expect(selections).toHaveBeenCalledWith("s1", {
    messageId: "m1",
    items: [{ attachmentId: "a1" }],
  });
  expect(discard).toHaveBeenCalled();
});

it("describes extracted documents, images and unreadable files", async () => {
  attachments.pending.mockResolvedValue([
    { fileName: "a", id: "a1", size: 1, contentType: "x" },
    { fileName: "b", id: "a2", size: 1, contentType: "x" },
    { fileName: "c", id: "a3", size: 1, contentType: "x" },
  ]);
  vi.mocked(readChatAgentAttachment)
    .mockResolvedValueOnce({
      kind: "text",
      text: "t",
      transfer: "extracted",
      isExtracted: true,
    })
    .mockResolvedValueOnce({
      kind: "image",
      data: Buffer.alloc(0),
      transfer: "full",
    })
    .mockResolvedValueOnce({ kind: "none", transfer: "tooLarge" });
  const { createChatPrompt } = await import("./ChatPrompt");

  await legacyOf().send(
    actor,
    requestOf({ attachmentIds: ["a1", "a2", "a3"] }),
  );

  const input = vi.mocked(createChatPrompt).mock.calls[0]?.[0];
  expect(input?.attachments?.map((entry) => entry.note)).toEqual([
    "Text aus dem Dokument, ohne Layout und Bilder",
    "Bild folgt als Bildinhalt dieser Nachricht",
    undefined,
  ]);
  expect(input?.attachments?.map((entry) => entry.text)).toEqual([
    "t",
    null,
    null,
  ]);
});

it("reads attachments through the byte reader only when it exists", async () => {
  attachments.pending.mockResolvedValue([
    { fileName: "a", id: "a1", size: 1, contentType: "x" },
  ]);
  const reads: unknown[] = [];
  vi.mocked(readChatAgentAttachment).mockImplementation(
    async (attachment, reader: ChatAttachmentReader) => {
      await reader.readText(attachment, 5);
      reads.push(
        await reader.readBytes(attachment, 5).catch((e: unknown) => e),
      );
      return { kind: "none", transfer: "tooLarge" };
    },
  );
  attachments.readText.mockResolvedValue("t");

  await legacyOf().send(actor, requestOf({ attachmentIds: ["a1"] }));
  expect(reads[0]).toBeInstanceOf(ChatError);

  const readBytes = vi.fn(async () => Buffer.alloc(1));
  await legacyOf({ attachments: { ...attachments, readBytes } }).send(
    actor,
    requestOf({ attachmentIds: ["a1"] }),
  );
  expect(reads[1]).toEqual(Buffer.alloc(1));
});

it("uses the context service and its summary when present", async () => {
  const history = vi.fn(async () => ({ messages: [], summary: "sum" }));

  await legacyOf({ context: { history } }).send(actor, requestOf());

  expect(history).toHaveBeenCalledWith(actor, "s1");
  expect(messages.messages).not.toHaveBeenCalled();
});

it("collects temporary passwords and runs actions with a typed confirmation", async () => {
  execution.run
    .mockResolvedValueOnce(
      '```pages-action\n{"operation":"admin.users.setActive","parameters":{}}\n```',
    )
    .mockResolvedValueOnce(
      '```pages-action\n{"operation":"admin.users.setActive","parameters":{}}\n```',
    )
    .mockResolvedValueOnce(
      '```pages-action\n{"operation":"unknown.op","parameters":{}}\n```',
    )
    .mockResolvedValueOnce("```pages-action\nnot json\n```")
    .mockResolvedValueOnce("Fertig");
  languages.findByUserId.mockResolvedValue({ language: "en" });
  tools.run
    .mockResolvedValueOnce({ ok: true, temporaryPassword: { userId: "x" } })
    .mockResolvedValue({ ok: true });

  const reply = await legacyOf().send(
    actor,
    requestOf({ text: "please DELETE it" }),
  );

  expect(reply.temporaryPasswords).toHaveLength(1);
  expect(tools.run.mock.calls.map((call) => call[2])).toEqual([
    "DELETE",
    null,
    null,
  ]);
});

it("rejects empty and oversized answers", async () => {
  execution.run.mockResolvedValueOnce("   ");
  await expect(legacyOf().send(actor, requestOf())).rejects.toBeInstanceOf(
    AgentExecutionError,
  );

  execution.run.mockResolvedValueOnce("x".repeat(200_001));
  await expect(legacyOf().send(actor, requestOf())).rejects.toBeInstanceOf(
    AgentExecutionError,
  );
});

it("accepts the answer after a long action sequence", async () => {
  for (let index = 0; index < 257; index += 1)
    execution.run.mockResolvedValueOnce(
      '```pages-action\n{"operation":"wiki.search","parameters":{}}\n```',
    );
  tools.run.mockResolvedValue({ ok: true });

  const reply = await legacyOf().send(actor, requestOf());
  expect(reply.answer.content).toBe("Antwort");
  expect(tools.run).toHaveBeenCalledTimes(257);
});

it("accepts a corrected answer after an invalid action block", async () => {
  execution.run.mockResolvedValueOnce("```pages-action\nnot json\n```");

  const reply = await legacyOf().send(actor, requestOf());
  expect(reply.answer.content).toBe("Antwort");
  expect(tools.run).not.toHaveBeenCalled();
});

it("refuses to run the legacy loop outside legacy mode", async () => {
  const service = nativeOf();
  const loop = doubleOf<{
    legacyAnswer(input: unknown, signal: AbortSignal): Promise<unknown>;
  }>(service);

  await expect(
    loop.legacyAnswer({}, new AbortController().signal),
  ).rejects.toMatchObject({ code: "invalidInput" });
});

it("cancels and shuts down through the registry", async () => {
  const service = legacyOf();

  service.cancel(actor, "r1");
  await service.shutdown();

  expect(requests.cancel).toHaveBeenCalledWith("u1", "r1");
  expect(requests.shutdown).toHaveBeenCalled();
  expect(() => service.cancel(actor, "bad id")).toThrow(ChatError);
});

it("delegates submit to the legacy reply path", async () => {
  const result = await legacyOf().submit(actor, requestOf());

  expect(result.kind).toBe("reply");
});

it("answers a repeated message from its stored outcome", async () => {
  messages.findByClientId.mockResolvedValue({ id: "m9" });
  acp.outcome.mockResolvedValue({ kind: "steer", steer: { id: "st" } });

  expect(
    await nativeOf().submit(actor, requestOf({ clientMessageId: "c1" })),
  ).toEqual({ kind: "steer", steer: { id: "st" } });
  expect(acp.outcome).toHaveBeenCalledWith("u1", "s1", "m9");

  acp.outcome.mockResolvedValue(null);
  await expect(
    nativeOf().submit(actor, requestOf({ clientMessageId: "c1" })),
  ).rejects.toMatchObject({ code: "messageAlreadySent" });
  await expect(
    nativeOf({}, false).submit(actor, requestOf({ clientMessageId: "c1" })),
  ).rejects.toMatchObject({ code: "messageAlreadySent" });
  await expect(
    legacyOf().submit(actor, requestOf({ clientMessageId: "c1" })),
  ).rejects.toMatchObject({ code: "messageAlreadySent" });
});

it("refuses an ACP submit without the ACP service", async () => {
  await expect(
    nativeOf({}, false).submit(actor, requestOf()),
  ).rejects.toMatchObject({ code: "acpProviderUnsupported" });
});

it("steers a running job before anything else", async () => {
  acp.steer.mockResolvedValue({ id: "st" });

  expect(await nativeOf().submit(actor, requestOf())).toEqual({
    kind: "steer",
    steer: { id: "st" },
  });
  expect(acp.start).not.toHaveBeenCalled();
});

it("refuses an agent that is no ACP provider", async () => {
  acp.steer.mockResolvedValue(null);

  await expect(nativeOf().submit(actor, requestOf())).rejects.toMatchObject({
    code: "acpProviderUnsupported",
  });
});

it("starts an ACP job with the brief of the conversation", async () => {
  acp.steer.mockResolvedValue(null);
  acp.start.mockResolvedValue({ id: "job" });
  agents.resolve.mockResolvedValue(agentOf("acp-provider"));
  languages.findByUserId.mockResolvedValue({ language: "en" });

  const result = await nativeOf({
    administrators: { isAdministrator: async () => true },
    today: () => "2026-01-02",
  }).submit(actor, requestOf());

  expect(result).toEqual({ kind: "job", job: { id: "job" } });
  expect(acp.start.mock.calls[0]?.[0]).toMatchObject({
    brief: {
      prompt: {
        interfaceLanguage: "en",
        nativeTools: true,
        today: "2026-01-02",
      },
    },
  });
  expect(vi.mocked(createChatInstructions).mock.calls[0]?.[0]).toMatchObject({
    canSearchWeb: false,
    confirmationWord: "DELETE",
    isAdministrator: true,
  });
});

it("builds the native brief with context and without administrators", async () => {
  acp.steer.mockResolvedValue(null);
  acp.start.mockResolvedValue({ id: "job" });
  agents.resolve.mockResolvedValue(agentOf("acp-provider"));
  const history = vi.fn(async () => ({ messages: [], summary: "s" }));

  await nativeOf({ context: { history } }).submit(actor, requestOf());
  expect(acp.start.mock.calls[0]?.[0].brief.prompt.today).toMatch(
    /^\d{4}-\d{2}-\d{2}$/u,
  );
  expect(vi.mocked(createChatInstructions).mock.calls[0]?.[0]).toMatchObject({
    isAdministrator: false,
  });
});

it("treats a failing administrator lookup as no administrator", async () => {
  acp.steer.mockResolvedValue(null);
  acp.start.mockResolvedValue({ id: "job" });
  agents.resolve.mockResolvedValue(agentOf("acp-provider"));

  await nativeOf({
    administrators: {
      isAdministrator: async () => {
        throw new Error("down");
      },
    },
  }).submit(actor, requestOf());

  expect(vi.mocked(createChatInstructions).mock.calls[0]?.[0]).toMatchObject({
    isAdministrator: false,
  });
});

it("continues when no stored message carries the client message ID", async () => {
  acp.steer.mockResolvedValue({ id: "st" });

  expect(
    await nativeOf().submit(actor, requestOf({ clientMessageId: "c1" })),
  ).toEqual({ kind: "steer", steer: { id: "st" } });
  expect(acp.outcome).not.toHaveBeenCalled();
});
