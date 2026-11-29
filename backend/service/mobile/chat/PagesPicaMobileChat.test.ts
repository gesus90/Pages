import { describe, expect, it, vi } from "vitest";

import { ChatError } from "@/backend/error/ChatErrors";

import { PagesPicaMobileChat } from "./PagesPicaMobileChat";

import type { PicaMobileChatRequest } from "@/definition/PicaMobileProtocol";
import type { PicaMobileChatServices } from "./PagesPicaMobileChat";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const session = { userId: "u1", sessionToken: "token" };
const context = { session, origin: "http://pages" };
const user = { id: "u1", isActive: true, mustChangePassword: false };
const chatSession = {
  id: "s1",
  createdAt: "c",
  lastMessageAt: "l",
  preview: "p",
};
const emptyView = {
  session: chatSession,
  messages: [],
  pending: [],
  activity: null,
};

type Doubles = Record<string, ReturnType<typeof vi.fn>>;

interface Setup {
  readonly chat: PagesPicaMobileChat;
  readonly sessions: Doubles;
  readonly attachments: Doubles;
  readonly submit: ReturnType<typeof vi.fn>;
  readonly auth: ReturnType<typeof vi.fn>;
  readonly protectOrigin: ReturnType<typeof vi.fn>;
  readonly acp: Doubles;
}

function setup(hasAcp = true): Setup {
  const sessions: Doubles = {
    open: vi.fn(async () => emptyView),
    create: vi.fn(async () => emptyView),
    list: vi.fn(async () => [chatSession]),
    view: vi.fn(async () => emptyView),
    state: vi.fn(async () => ({ sessionId: "s1", jobId: null })),
    require: vi.fn(async () => undefined),
    removeSelected: vi.fn(async () => ({ deleted: ["s1"], failed: [] })),
  };
  const attachments: Doubles = {
    upload: vi.fn(async () => ({ id: "a" })),
    open: vi.fn(async () => ({ attachment: { id: "a" }, stream: "stream" })),
    discard: vi.fn(async () => undefined),
  };
  const acp: Doubles = {
    update: vi.fn(async () => null),
    stop: vi.fn(async () => undefined),
  };
  const submit = vi.fn();
  const auth = vi.fn(async () => user);
  const protectOrigin = vi.fn();
  const services = stub<PicaMobileChatServices>({
    authService: { getAuthenticatedUser: auth },
    chatSessionService: sessions,
    chatService: { submit },
    picaAcpService: hasAcp ? acp : null,
    chatAttachmentService: attachments,
    picaAdminService: { protectOrigin },
  });
  return {
    chat: new PagesPicaMobileChat(async () => services),
    sessions,
    attachments,
    submit,
    auth,
    protectOrigin,
    acp,
  };
}

function request(type: string, payload: unknown): PicaMobileChatRequest {
  return stub<PicaMobileChatRequest>({ type, payload });
}

describe("PagesPicaMobileChat.answer", () => {
  it("ends the session for a missing account", async () => {
    const s = setup();
    s.auth.mockResolvedValue(null);
    await expect(
      s.chat.answer(context, request("chat_open", {})),
    ).resolves.toEqual({ kind: "sessionEnded" });
  });

  it("opens, creates, lists, views and reads the state of sessions", async () => {
    const s = setup();
    await expect(
      s.chat.answer(context, request("chat_open", {})),
    ).resolves.toMatchObject({ answer: { type: "chat_view" } });
    await expect(
      s.chat.answer(context, request("chat_new", {})),
    ).resolves.toMatchObject({ answer: { type: "chat_view" } });
    await expect(
      s.chat.answer(context, request("chat_sessions", {})),
    ).resolves.toMatchObject({ answer: { type: "chat_sessions" } });
    await expect(
      s.chat.answer(context, request("chat_session_get", { sessionId: "s1" })),
    ).resolves.toMatchObject({ answer: { type: "chat_view" } });
    await expect(
      s.chat.answer(context, request("chat_state", { sessionId: "s1" })),
    ).resolves.toMatchObject({ answer: { type: "chat_state" } });
    expect(s.sessions.view).toHaveBeenCalledWith(user, "s1");
  });

  it("turns a ChatError into chat_failed and rethrows others", async () => {
    const s = setup();
    s.sessions.open?.mockRejectedValueOnce(new ChatError("disabled"));
    await expect(
      s.chat.answer(context, request("chat_open", {})),
    ).resolves.toEqual({
      kind: "answer",
      answer: { type: "chat_failed", payload: { code: "disabled" } },
    });
    s.sessions.open?.mockRejectedValueOnce(new Error("db"));
    await expect(
      s.chat.answer(context, request("chat_open", {})),
    ).rejects.toThrow("db");
  });

  it("sends a message as a job, protecting the origin", async () => {
    const s = setup();
    s.submit.mockResolvedValue({
      kind: "job",
      job: { messageId: "m", job: { id: "j" } },
    });
    const payload = {
      clientMessageId: "c1",
      sessionId: "s1",
      text: "hi",
      attachmentIds: [],
    };
    await expect(
      s.chat.answer(context, request("chat_send", payload)),
    ).resolves.toEqual({
      kind: "answer",
      answer: {
        type: "chat_sent",
        payload: { kind: "job", messageId: "m", jobId: "j" },
      },
    });
    expect(s.protectOrigin).toHaveBeenCalledWith("http://pages");
    expect(s.submit).toHaveBeenCalledWith(user, {
      requestId: "c1",
      ...payload,
    });
  });
});

describe("PagesPicaMobileChat.answer sending", () => {
  it("sends a message as a steer without an origin", async () => {
    const s = setup();
    s.submit.mockResolvedValue({
      kind: "steer",
      steer: { messageId: "m", jobId: "j", status: "queued" },
    });
    await expect(
      s.chat.answer(
        { session, origin: null },
        request("chat_send", {
          clientMessageId: "c1",
          sessionId: "s1",
          text: "hi",
          attachmentIds: [],
        }),
      ),
    ).resolves.toMatchObject({
      answer: { payload: { kind: "steer", status: "queued" } },
    });
    expect(s.protectOrigin).not.toHaveBeenCalled();
  });

  it("treats a direct reply as unavailable", async () => {
    const s = setup();
    s.submit.mockResolvedValue({ kind: "reply" });
    await expect(
      s.chat.answer(
        context,
        request("chat_send", {
          clientMessageId: "c1",
          sessionId: "s1",
          text: "hi",
          attachmentIds: [],
        }),
      ),
    ).resolves.toEqual({ kind: "unavailable" });
  });
});

describe("PagesPicaMobileChat.answer jobs and deletion", () => {
  it("reads a job through the ACP service", async () => {
    const s = setup();
    await expect(
      s.chat.answer(
        context,
        request("chat_job_get", { sessionId: "s1", jobId: "j", after: 0 }),
      ),
    ).resolves.toMatchObject({
      answer: { type: "chat_job", payload: { jobId: null } },
    });
    expect(s.sessions.require).not.toHaveBeenCalled();
  });

  it("checks the session when the ACP path is off", async () => {
    const s = setup(false);
    await s.chat.answer(
      context,
      request("chat_job_get", { sessionId: "s1", jobId: "j", after: 0 }),
    );
    await expect(
      s.chat.answer(context, request("chat_stop", { sessionId: "s1" })),
    ).resolves.toEqual({
      kind: "answer",
      answer: { type: "chat_stopped", payload: { sessionId: "s1" } },
    });
    expect(s.sessions.require).toHaveBeenCalledTimes(2);
  });

  it("stops a job through the ACP service", async () => {
    const s = setup();
    await s.chat.answer(context, request("chat_stop", { sessionId: "s1" }));
    expect(s.acp.stop).toHaveBeenCalledWith(user, "s1");
  });

  it("deletes a session", async () => {
    const s = setup();
    await expect(
      s.chat.answer(context, request("chat_delete", { sessionId: "s1" })),
    ).resolves.toEqual({
      kind: "answer",
      answer: { type: "chat_deleted", payload: { sessionId: "s1" } },
    });
    expect(s.chat.canDelete).toBe(true);
  });

  it("reports a failed deletion and an undeleted session", async () => {
    const s = setup();
    s.sessions.removeSelected?.mockResolvedValueOnce({
      deleted: [],
      failed: [
        { sessionId: "other", error: "x" },
        { sessionId: "s1", error: "accessDenied" },
      ],
    });
    await expect(
      s.chat.answer(context, request("chat_delete", { sessionId: "s1" })),
    ).resolves.toMatchObject({
      answer: { type: "chat_failed", payload: { code: "accessDenied" } },
    });
    s.sessions.removeSelected?.mockResolvedValueOnce({
      deleted: [],
      failed: [],
    });
    await expect(
      s.chat.answer(context, request("chat_delete", { sessionId: "s1" })),
    ).resolves.toEqual({ kind: "unavailable" });
  });
});

describe("PagesPicaMobileChat file transfers", () => {
  const file = stub<Parameters<PagesPicaMobileChat["upload"]>[1]["file"]>({});

  it("ends the session for a missing account", async () => {
    const s = setup();
    s.auth.mockResolvedValue(null);
    await expect(s.chat.download(session, "a")).resolves.toEqual({
      kind: "sessionEnded",
    });
  });

  it("uploads, downloads and discards", async () => {
    const s = setup();
    await expect(
      s.chat.upload(session, { sessionId: "s1", file }),
    ).resolves.toEqual({ kind: "stored", attachment: { id: "a" } });
    expect(s.attachments.upload).toHaveBeenCalledWith(user, "s1", file);
    await expect(s.chat.download(session, "a")).resolves.toEqual({
      kind: "opened",
      attachment: { id: "a" },
      stream: "stream",
    });
    await expect(s.chat.discard(session, "a")).resolves.toEqual({
      kind: "discarded",
    });
  });

  it("maps a ChatError to failed and rethrows others", async () => {
    const s = setup();
    s.attachments.open?.mockRejectedValueOnce(new ChatError("fileTooLarge"));
    await expect(s.chat.download(session, "a")).resolves.toEqual({
      kind: "failed",
      code: "fileTooLarge",
    });
    s.attachments.open?.mockRejectedValueOnce(new Error("io"));
    await expect(s.chat.download(session, "a")).rejects.toThrow("io");
  });
});
