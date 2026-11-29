import { expect, it, vi } from "vitest";

import { ChatError } from "@/backend/error/ChatErrors";

import {
  ChatSessionService,
  chatConfirmationWord,
  publicChatAttachment,
  readChatDeletionIds,
  readChatSessionId,
  requireChatActor,
} from "./ChatSessionService";

import type { ChatSessionDependencies } from "./ChatSessionService";
import type { StoredChatAttachment } from "@/backend/database/repositories/chat/ChatAttachmentRepository";
import type { User } from "@/definition/User";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const actor = doubleOf<User>({
  id: "u1",
  isActive: true,
  mustChangePassword: false,
});
const idA = "alpha-beta-gamma-delta-epsilon";
const idB = "one-two-three-four-five";
const session = { id: idA, lastMessageAt: "t" };

function dependenciesOf(
  overrides: Partial<ChatSessionDependencies> = {},
): ChatSessionDependencies {
  return {
    attachments: { list: vi.fn(async () => []) },
    files: { remove: vi.fn(async () => undefined) },
    languages: { findByUserId: vi.fn(async () => undefined) },
    sessions: {
      create: vi.fn(async () => undefined),
      exists: vi.fn(async () => false),
      find: vi.fn(async () => session),
      list: vi.fn(async () => [session]),
      messages: vi.fn(async () => []),
      remove: vi.fn(async () => ["f1"]),
    },
    ...overrides,
  } as unknown as ChatSessionDependencies;
}

function stored(overrides: Record<string, unknown> = {}): StoredChatAttachment {
  return doubleOf<StoredChatAttachment>({
    contentType: "text/plain",
    fileName: "a.txt",
    id: "a1",
    messageId: null,
    origin: "user",
    size: 3,
    storagePath: "secret",
    ...overrides,
  });
}

it("rejects inactive actors and actors who must change their password", () => {
  expect(() => requireChatActor({ ...actor, isActive: false })).toThrow(
    ChatError,
  );
  expect(() =>
    requireChatActor({ ...actor, mustChangePassword: true }),
  ).toThrow(ChatError);
  expect(() => requireChatActor(actor)).not.toThrow();
});

it("validates session IDs and deletion selections", () => {
  expect(readChatSessionId(idA)).toBe(idA);
  expect(() => readChatSessionId("x")).toThrow(ChatError);
  expect(readChatDeletionIds([idA, idB])).toEqual([idA, idB]);
  expect(() => readChatDeletionIds("x")).toThrow(ChatError);
  expect(() => readChatDeletionIds([])).toThrow(ChatError);
  expect(() => readChatDeletionIds(Array(201).fill(idA))).toThrow(ChatError);
  expect(() => readChatDeletionIds([idA, idA])).toThrow(ChatError);
});

it("picks the confirmation word of the language", () => {
  expect(chatConfirmationWord("en")).toBe("DELETE");
  expect(chatConfirmationWord("de")).toBe("LÖSCHEN");
  expect(chatConfirmationWord(undefined)).toBe("LÖSCHEN");
});

it("strips storage details from attachments", () => {
  expect(publicChatAttachment(stored())).toEqual({
    contentType: "text/plain",
    fileName: "a.txt",
    id: "a1",
    size: 3,
  });
  expect(publicChatAttachment(stored({ origin: "assistant" }))).toMatchObject({
    origin: "assistant",
  });
});

it("opens the latest session, admitted and with activity", async () => {
  const activity = vi.fn(async () => ({
    job: null,
    steers: [],
    selections: [],
  }));
  const admitted = vi.fn();
  const admit = async <Result>(
    work: () => Promise<Result>,
  ): Promise<Result> => {
    admitted();
    return work();
  };
  const requireEnabled = vi.fn(async () => undefined);
  const dependencies = dependenciesOf({
    activity,
    admit,
    requireEnabled,
  });
  vi.mocked(dependencies.attachments.list).mockResolvedValue([
    stored({ messageId: "m1" }),
    stored({ id: "a2" }),
    stored({ id: "a3", origin: "assistant" }),
  ]);
  vi.mocked(dependencies.sessions.messages).mockResolvedValue([
    {
      content: "hi",
      createdAt: "c",
      id: "m1",
      isFromPreview: true,
      isStopped: true,
      role: "user",
    },
    { content: "yo", createdAt: "c", id: "m2", role: "assistant" },
  ] as never);

  const overview = await new ChatSessionService(dependencies).open(actor);

  expect(admitted).toHaveBeenCalled();
  expect(requireEnabled).toHaveBeenCalled();
  expect(overview.activity).toEqual({ job: null, steers: [], selections: [] });
  expect(overview.messages[0]).toMatchObject({
    attachments: [{ id: "a1" }],
    isFromPreview: true,
    isStopped: true,
  });
  expect(overview.messages[1]).not.toHaveProperty("isStopped");
  expect(overview.pending.map((entry) => entry.id)).toEqual(["a2"]);
});

it("opens a new session on a first visit without admission", async () => {
  const dependencies = dependenciesOf();
  vi.mocked(dependencies.sessions.list).mockResolvedValue([]);

  const overview = await new ChatSessionService(dependencies).open(actor);

  expect(dependencies.sessions.create).toHaveBeenCalled();
  expect(overview).not.toHaveProperty("activity");
});

it("creates an empty session with or without admission", async () => {
  const plain = await new ChatSessionService(dependenciesOf()).create(actor);
  expect(plain).toMatchObject({ messages: [], pending: [] });

  const admitted = vi.fn();
  const admit = async <Result>(
    work: () => Promise<Result>,
  ): Promise<Result> => {
    admitted();
    return work();
  };
  const requireEnabled = vi.fn(async () => undefined);
  await new ChatSessionService(
    dependenciesOf({ admit, requireEnabled }),
  ).create(actor);
  expect(admitted).toHaveBeenCalled();
});

it("retries drawn IDs and gives up after five attempts", async () => {
  const dependencies = dependenciesOf({ createId: () => idB });
  vi.mocked(dependencies.sessions.exists).mockResolvedValue(true);
  await expect(
    new ChatSessionService(dependencies).create(actor),
  ).rejects.toThrow("No unused chat session ID");

  const retry = dependenciesOf({ createId: () => idB });
  vi.mocked(retry.sessions.exists).mockResolvedValueOnce(true);
  vi.mocked(retry.sessions.find).mockResolvedValueOnce(null);
  await new ChatSessionService(retry).create(actor);
  expect(retry.sessions.create).toHaveBeenCalledTimes(2);
});

it("lists, views and requires only own sessions", async () => {
  const dependencies = dependenciesOf();
  const service = new ChatSessionService(dependencies);

  expect(await service.list(actor)).toEqual([session]);
  expect(await service.view(actor, idA)).toMatchObject({ session });

  vi.mocked(dependencies.sessions.find).mockResolvedValue(null);
  await expect(service.require(actor, idA)).rejects.toMatchObject({
    code: "sessionMissing",
  });
});

it("reports the state with and without a newest job", async () => {
  const latestJob = vi.fn(async () => ({
    id: "j1",
    sessionId: idA,
    state: "running" as const,
    errorCode: null,
    createdAt: "t",
    endedAt: null,
    usage: { context: null, tokens: null, cost: null },
  }));

  expect(
    await new ChatSessionService(dependenciesOf({ latestJob })).state(
      actor,
      idA,
    ),
  ).toEqual({
    jobId: "j1",
    jobState: "running",
    lastMessageAt: "t",
    sessionId: idA,
  });
  expect(
    await new ChatSessionService(dependenciesOf()).state(actor, idA),
  ).toMatchObject({ jobId: null, jobState: null });
});

it("removes a session with its files", async () => {
  const dependencies = dependenciesOf();
  await new ChatSessionService(dependencies).remove(actor, idA);

  expect(dependencies.files.remove).toHaveBeenCalledWith(["f1"]);
});

it("fails to remove a session that is not the person's, after cleanup", async () => {
  const dependencies = dependenciesOf();
  vi.mocked(dependencies.sessions.remove).mockResolvedValue(null);
  const service = new ChatSessionService(dependencies);
  const effects = {
    after: vi.fn(async () => undefined),
    before: vi.fn(async () => undefined),
  };
  service.setDeletionEffects(effects);

  await expect(service.remove(actor, idA)).rejects.toMatchObject({
    code: "sessionMissing",
  });
  expect(effects.before).toHaveBeenCalledWith("u1", idA);
  expect(effects.after).toHaveBeenCalledWith(idA);
});

it("deletes a selection and reports failures separately", async () => {
  const dependencies = dependenciesOf();
  vi.mocked(dependencies.sessions.remove)
    .mockResolvedValueOnce(["f1"])
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error("db"))
    .mockResolvedValueOnce(["f4"]);
  vi.mocked(dependencies.files.remove)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("disk"));
  const ids = [idA, idB, "aa-bb-cc-dd-ee", "ff-gg-hh-ii-jj"];

  const result = await new ChatSessionService(dependencies).removeSelected(
    actor,
    ids,
  );

  expect(result).toEqual({
    cleanupFailed: ["ff-gg-hh-ii-jj"],
    deleted: [idA, "ff-gg-hh-ii-jj"],
    failed: [
      { error: "sessionMissing", sessionId: idB },
      { error: "general", sessionId: "aa-bb-cc-dd-ee" },
    ],
  });
});

it("returns the confirmation word of the person", async () => {
  const dependencies = dependenciesOf();
  vi.mocked(dependencies.languages.findByUserId).mockResolvedValue({
    language: "en",
    theme: null,
    timezone: null,
    dateFormat: null,
    weekStart: null,
    notifyEmail: null,
    notifyDesktop: null,
    notifyMentions: null,
    notifyAssignments: null,
    notifyDueDates: null,
    notifyWeeklySummary: null,
  });

  expect(
    await new ChatSessionService(dependencies).confirmationWord("u1"),
  ).toBe("DELETE");
});
