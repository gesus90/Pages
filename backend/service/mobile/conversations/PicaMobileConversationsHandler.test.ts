import { beforeEach, describe, expect, it, vi } from "vitest";

import { PICA_MOBILE_MAXIMUM_CHAT_FRAME_LENGTH } from "@/definition/PicaMobileProtocol";

import { PicaMobileConversationsHandler } from "./PicaMobileConversationsHandler";

import type { Mock } from "vitest";
import type { ConversationEvent } from "@/backend/service/conversation/ConversationEvents";
import type { PicaMobileConversationClientMessage } from "../PicaMobileMessages";
import type { PicaMobilePlansHost } from "../plans/PicaMobilePlansHandler";
import type { PicaMobileConversationsProvider } from "./PicaMobileConversationsProvider";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const session = { userId: "user", sessionToken: "token" };

function stub<T>(value: unknown): T {
  return value as T;
}

type AsyncMock = Mock<(...args: unknown[]) => Promise<unknown>>;

type Mocks<T> = { [Key in keyof T]: ReturnType<typeof vi.fn> };

interface ProviderMocks {
  answer: AsyncMock;
  describe: AsyncMock;
  follow: ReturnType<typeof vi.fn>;
  beginVoice: AsyncMock;
}

interface Setup {
  readonly handler: PicaMobileConversationsHandler;
  readonly host: Mocks<PicaMobilePlansHost>;
  readonly provider: ProviderMocks;
  readonly presence: { set: ReturnType<typeof vi.fn> };
  readonly answers: { snapshots: ReturnType<typeof vi.fn> };
  readonly listener: () => (event: ConversationEvent) => void;
  readonly sent: () => { type: string; payload: Record<string, unknown> }[];
}

function asyncMock(implementation: () => unknown): AsyncMock {
  return vi.fn<(...args: unknown[]) => Promise<unknown>>(async () =>
    implementation(),
  );
}

let listening: ((event: ConversationEvent) => void) | null = null;

function setup(
  options: {
    withProvider?: boolean;
    withAnswers?: boolean;
    streamMode?: "automatic" | "on_request";
  } = {},
): Setup {
  const host = {
    session: vi.fn(() => session),
    isOpen: vi.fn(() => true),
    send: vi.fn<(frame: string) => boolean>(() => true),
    reject: vi.fn(),
    rejectUnauthenticated: vi.fn(),
    acknowledge: vi.fn(),
    endSession: vi.fn(),
    reportFailure: vi.fn(),
    enqueue: vi.fn(),
  };
  const provider: ProviderMocks & { openVoice: ReturnType<typeof vi.fn> } = {
    answer: asyncMock(() => ({
      kind: "answer",
      answer: { type: "conversations", payload: {} },
    })),
    beginVoice: asyncMock(() => undefined),
    openVoice: vi.fn(),
    describe: asyncMock(() => ({ type: "message", data: {} })),
    follow: vi.fn((next: (event: ConversationEvent) => void) => {
      listening = next;
      return vi.fn();
    }),
  };
  const presence = { set: vi.fn() };
  const answers = { snapshots: vi.fn(() => []) };
  const handler = new PicaMobileConversationsHandler(
    options.withProvider === false
      ? undefined
      : stub<PicaMobileConversationsProvider>(provider),
    stub<PicaMobilePlansHost>(host),
    {
      connectionId: "connection",
      presence,
      ...(options.streamMode ? { streamMode: options.streamMode } : {}),
      ...(options.withAnswers === true
        ? { answers: stub<{ snapshots: () => [] }>(answers) }
        : {}),
    },
  );

  return {
    handler,
    host,
    provider,
    presence,
    answers,
    listener: () => listening as (event: ConversationEvent) => void,
    sent: () =>
      host.send.mock.calls.map(([frame]) => JSON.parse(String(frame))),
  };
}

function message(
  type: string,
  payload: Record<string, unknown> = {},
): PicaMobileConversationClientMessage {
  return stub<PicaMobileConversationClientMessage>({
    type,
    requestId: "r1",
    payload,
  });
}

function event(overrides: Record<string, unknown> = {}): ConversationEvent {
  return stub<ConversationEvent>({
    kind: "message",
    originId: "other",
    recipientIds: ["user"],
    ...overrides,
  });
}

async function runQueued(held: Setup, index = 0): Promise<void> {
  const task = held.host.enqueue.mock.calls[index]?.[0] as () => Promise<void>;

  await task();
}

beforeEach(() => {
  listening = null;
});

describe("PicaMobileConversationsHandler requests", () => {
  it("ignores a request behind a closed connection", async () => {
    const held = setup();
    held.host.isOpen.mockReturnValue(false);

    await held.handler.handle(message("conversations_list"));

    expect(held.provider.answer).not.toHaveBeenCalled();
    expect(held.host.reject).not.toHaveBeenCalled();
  });

  it("answers an unknown type without a provider", async () => {
    const held = setup({ withProvider: false });

    await held.handler.handle(message("conversations_list"));

    expect(held.host.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "unknown_type", requestId: "r1" }),
    );
  });

  it("rejects an unauthenticated request", async () => {
    const held = setup();
    held.host.session.mockReturnValue(null);

    await held.handler.handle(message("conversations_list"));

    expect(held.host.rejectUnauthenticated).toHaveBeenCalledWith("r1");
  });

  it("delivers the answer and notes the list as open", async () => {
    const held = setup();

    await held.handler.handle(message("conversations_list"));

    expect(held.presence.set).toHaveBeenCalledWith("user", "connection", null);
    expect(held.host.acknowledge).toHaveBeenCalled();
    expect(held.sent()[0]?.type).toBe("conversations");
  });
});

describe("PicaMobileConversationsHandler presence", () => {
  it("notes the conversation a request opens", async () => {
    const held = setup();
    const opening: [string, Record<string, unknown>][] = [
      ["conversation_history", { conversationId: "a" }],
      ["conversation_send", { conversationId: "b" }],
      ["conversation_read", { conversationId: "c" }],
    ];

    for (const [type, payload] of opening)
      await held.handler.handle(message(type, payload));

    expect(held.presence.set.mock.calls.map((call) => call[2])).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("leaves the presence alone for paging and unrelated requests", async () => {
    const held = setup();
    const quiet: [string, Record<string, unknown>][] = [
      ["conversation_history", { conversationId: "a", beforeId: "m" }],
      ["conversation_participants", {}],
      ["conversation_create", {}],
      ["conversation_mute", {}],
      ["conversation_avatar_get", {}],
    ];

    for (const [type, payload] of quiet)
      await held.handler.handle(message(type, payload));

    expect(held.presence.set).not.toHaveBeenCalled();
  });

  it("leaves the presence alone for an error answer", async () => {
    const held = setup();
    held.provider.answer.mockResolvedValue({
      kind: "answer",
      answer: { type: "conversation_error", payload: {} },
    });

    await held.handler.handle(message("conversations_list"));

    expect(held.presence.set).not.toHaveBeenCalled();
    expect(held.sent()[0]?.type).toBe("conversation_error");
  });

  it("ends the session when the provider says so", async () => {
    const held = setup();
    held.provider.answer.mockResolvedValue({ kind: "sessionEnded" });

    await held.handler.handle(message("conversations_list"));

    expect(held.host.endSession).toHaveBeenCalledWith("r1");
  });

  it("drops the answer when the connection closed meanwhile", async () => {
    const held = setup();
    held.provider.answer.mockImplementation(async (): Promise<unknown> => {
      held.host.isOpen.mockReturnValue(false);
      return { kind: "sessionEnded" };
    });

    await held.handler.handle(message("conversations_list"));

    expect(held.host.endSession).not.toHaveBeenCalled();
    expect(held.host.send).not.toHaveBeenCalled();
  });

  it("rejects an answer that exceeds the frame limit", async () => {
    const held = setup();
    held.provider.answer.mockResolvedValue({
      kind: "answer",
      answer: {
        type: "conversations",
        payload: { text: "x".repeat(PICA_MOBILE_MAXIMUM_CHAT_FRAME_LENGTH) },
      },
    });

    await held.handler.handle(message("conversations_list"));

    expect(held.host.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "server_unavailable" }),
    );
    expect(held.host.send).not.toHaveBeenCalled();
  });

  it("reports a failure of the provider", async () => {
    const held = setup();
    held.provider.answer.mockRejectedValue(new Error("down"));

    await held.handler.handle(message("conversations_list"));

    expect(held.host.reportFailure).toHaveBeenCalledWith(
      "r1",
      expect.any(Error),
    );
  });

  it("hands voice requests to the uploads", async () => {
    const held = setup();
    held.provider.beginVoice.mockResolvedValue({ kind: "sessionEnded" });

    await held.handler.handle(message("voice_start", { id: "v" }));

    expect(held.provider.beginVoice).toHaveBeenCalled();
    expect(held.host.endSession).toHaveBeenCalledWith("r1");
  });
});

describe("PicaMobileConversationsHandler events", () => {
  it("starts nothing without a provider", () => {
    const held = setup({ withProvider: false });

    held.handler.start();
    held.handler.stop();

    expect(held.host.enqueue).not.toHaveBeenCalled();
  });

  it("follows once and ignores a second start or a start after stop", () => {
    const held = setup();

    held.handler.start();
    held.handler.start();
    expect(held.provider.follow).toHaveBeenCalledTimes(1);

    const stopped = setup();
    stopped.handler.stop();
    stopped.handler.start();
    expect(stopped.provider.follow).not.toHaveBeenCalled();
  });

  it("stops following and closes the open conversation", () => {
    const held = setup();
    held.handler.start();
    held.handler.stop();

    expect(held.presence.set).toHaveBeenCalledWith("user", "connection", null);

    const anonymous = setup();
    anonymous.host.session.mockReturnValue(null);
    anonymous.handler.stop();
    expect(anonymous.presence.set).not.toHaveBeenCalled();
  });

  it("sends a described change to the account", async () => {
    const held = setup();
    held.handler.start();

    held.listener()(event());
    await runQueued(held);

    expect(held.sent()[0]).toMatchObject({
      requestId: null,
      type: "conversation_event",
      payload: { type: "message", data: {} },
    });
  });

  it("skips events of the connection itself and of other accounts", () => {
    const held = setup();
    held.handler.start();

    held.listener()(event({ originId: "connection" }));
    held.listener()(event({ recipientIds: ["someone"] }));
    held.host.session.mockReturnValue(null);
    held.listener()(event());

    expect(held.host.enqueue).not.toHaveBeenCalled();
  });

  it("skips events after stopping", () => {
    const held = setup();
    held.handler.start();
    const next = held.listener();
    held.handler.stop();

    next(event());

    expect(held.host.enqueue).not.toHaveBeenCalled();
  });
});

describe("PicaMobileConversationsHandler event delivery", () => {
  it("takes live answer events only for the browser connection", () => {
    const held = setup();
    held.handler.start();
    held.listener()(event({ kind: "answer" }));
    expect(held.host.enqueue).not.toHaveBeenCalled();

    const browser = setup({ withAnswers: true });
    browser.handler.start();
    browser.listener()(event({ kind: "answer" }));
    expect(browser.host.enqueue).toHaveBeenCalledTimes(2);
  });

  it("drops a queued event when the connection stopped or closed", async () => {
    const held = setup();
    held.handler.start();
    held.listener()(event());
    held.host.isOpen.mockReturnValue(false);
    await runQueued(held);

    const stopped = setup();
    stopped.handler.start();
    stopped.listener()(event());
    stopped.handler.stop();
    await runQueued(stopped);

    expect(held.provider.describe).not.toHaveBeenCalled();
    expect(stopped.provider.describe).not.toHaveBeenCalled();
  });

  it("drops an event that the account no longer sees", async () => {
    const held = setup();
    held.provider.describe.mockResolvedValue(null);
    held.handler.start();
    held.listener()(event());
    await runQueued(held);

    expect(held.host.send).not.toHaveBeenCalled();
  });

  it("drops a described event when the connection closed meanwhile", async () => {
    const held = setup();
    held.provider.describe.mockImplementation(async (): Promise<unknown> => {
      held.host.isOpen.mockReturnValue(false);
      return { type: "message", data: {} };
    });
    held.handler.start();
    held.listener()(event());
    await runQueued(held);

    expect(held.host.send).not.toHaveBeenCalled();
  });

  it("ends the connection when the session no longer holds", async () => {
    const held = setup();
    held.provider.describe.mockResolvedValue("sessionEnded");
    held.handler.start();
    held.listener()(event());
    await runQueued(held);

    expect(held.host.endSession).toHaveBeenCalledWith(null);
  });

  it("does not send an event frame beyond the frame limit", async () => {
    const held = setup();
    held.provider.describe.mockResolvedValue({
      type: "message",
      data: { text: "x".repeat(PICA_MOBILE_MAXIMUM_CHAT_FRAME_LENGTH) },
    });
    held.handler.start();
    held.listener()(event());
    await runQueued(held);

    expect(held.host.send).not.toHaveBeenCalled();
  });
});

describe("PicaMobileConversationsHandler snapshots", () => {
  const snapshot = {
    id: "a",
    text: "hello",
    thought: "thinking",
    tools: [{ name: "tool" }],
  };

  it("sends no snapshots without answers or a session", () => {
    const plain = setup();
    plain.handler.start();
    expect(plain.host.enqueue).not.toHaveBeenCalled();

    const anonymous = setup({ withAnswers: true });
    anonymous.host.session.mockReturnValue(null);
    anonymous.handler.start();
    expect(anonymous.host.enqueue).not.toHaveBeenCalled();
  });

  it("sends the snapshots followed by the completion marker", async () => {
    const held = setup({ withAnswers: true });
    held.answers.snapshots.mockReturnValue([snapshot]);
    held.handler.start();
    await runQueued(held);

    expect(held.sent().map((frame) => frame.payload.type)).toEqual([
      "answer_snapshot",
      "answer_sync_complete",
    ]);
  });

  it("shortens snapshots that exceed the frame limit", async () => {
    const held = setup({ withAnswers: true });
    const huge = "x".repeat(PICA_MOBILE_MAXIMUM_CHAT_FRAME_LENGTH);
    held.answers.snapshots.mockReturnValue([
      { ...snapshot, thought: huge },
      { ...snapshot, text: huge },
    ]);
    held.handler.start();
    await runQueued(held);

    const [first, second] = held.sent().map((frame) => frame.payload.data) as {
      text: string;
      thought: string | null;
      tools: unknown[];
    }[];
    expect(first).toMatchObject({ text: "hello", thought: null, tools: [] });
    expect(second).toMatchObject({ text: "", thought: null, tools: [] });
  });

  it("stops sending when a frame fails or the connection closed", async () => {
    const failing = setup({ withAnswers: true });
    failing.answers.snapshots.mockReturnValue([snapshot, snapshot]);
    failing.host.send.mockReturnValue(false);
    failing.handler.start();
    await runQueued(failing);
    expect(failing.host.send).toHaveBeenCalledTimes(1);

    const closed = setup({ withAnswers: true });
    closed.handler.start();
    closed.host.isOpen.mockReturnValue(false);
    await runQueued(closed);
    expect(closed.answers.snapshots).not.toHaveBeenCalled();

    const stopped = setup({ withAnswers: true });
    stopped.handler.start();
    stopped.handler.stop();
    await runQueued(stopped);
    expect(stopped.answers.snapshots).not.toHaveBeenCalled();
  });
});

describe("PicaMobileConversationsHandler requested streaming", () => {
  const snapshot = {
    answerId: "answer",
    seq: 3,
    text: "hello",
    thought: { text: "private" },
    tools: [{ callId: "c", name: "tool", status: "running", input: "secret" }],
    end: null,
  };

  function app(): Setup {
    const held = setup({ withAnswers: true, streamMode: "on_request" });
    held.answers.snapshots.mockReturnValue([snapshot]);
    held.provider.answer.mockResolvedValue({
      kind: "answer",
      answer: {
        type: "conversation_event",
        payload: { type: "answer_sync_complete", data: {} },
      },
    });
    held.handler.start();
    return held;
  }

  it("rejects the request without live answers", async () => {
    const held = setup();

    await held.handler.handle(message("conversation_stream_start"));

    expect(held.host.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "unknown_type" }),
    );
    expect(held.provider.answer).not.toHaveBeenCalled();
  });

  it("sends nothing of live answers before the app asks", () => {
    const held = app();

    held.listener()(event({ kind: "answer" }));
    held.listener()(event({ kind: "question" }));

    expect(held.host.enqueue).not.toHaveBeenCalled();
    expect(held.host.send).not.toHaveBeenCalled();
  });

  it("sends the snapshots once, without thoughts or tool input", async () => {
    const held = app();

    await held.handler.handle(message("conversation_stream_start"));
    await held.handler.handle(message("conversation_stream_start"));

    expect(held.sent().map((frame) => frame.payload.type)).toEqual([
      "answer_snapshot",
      "answer_sync_complete",
      "answer_sync_complete",
    ]);
    const frame = JSON.stringify(held.sent()[0]);
    expect(frame).not.toContain("private");
    expect(frame).not.toContain("secret");
    expect(held.presence.set).not.toHaveBeenCalled();
  });

  it("starts no stream when the provider refuses the request", async () => {
    const held = app();
    held.provider.answer.mockResolvedValue({
      kind: "answer",
      answer: { type: "conversation_error", payload: {} },
    });

    await held.handler.handle(message("conversation_stream_start"));
    held.listener()(event({ kind: "answer" }));

    expect(held.answers.snapshots).not.toHaveBeenCalled();
    expect(held.host.enqueue).not.toHaveBeenCalled();
  });

  it("drops thoughts and parts a snapshot delivered", async () => {
    const held = app();
    await held.handler.handle(message("conversation_stream_start"));
    held.host.send.mockClear();
    const parts = [
      { type: "answer_thought", data: { answerId: "answer", seq: 4 } },
      { type: "answer_text", data: { answerId: "answer", seq: 3 } },
      { type: "answer_text", data: { answerId: "answer", seq: 4 } },
    ];
    for (const [index, payload] of parts.entries()) {
      held.provider.describe.mockResolvedValueOnce(payload);
      held.listener()(event({ kind: "answer" }));
      await runQueued(held, index);
    }

    expect(held.sent().map((frame) => frame.payload.data)).toEqual([
      { answerId: "answer", seq: 4 },
    ]);
  });

  it("follows a typing change with the state of the conversation", async () => {
    const held = app();
    await held.handler.handle(message("conversation_stream_start"));

    held.listener()(event({ kind: "typing", conversationId: "c1" }));
    held.listener()(event({ kind: "question" }));
    await runQueued(held, 1);

    expect(held.host.enqueue).toHaveBeenCalledTimes(3);
    expect(held.provider.describe).toHaveBeenCalledWith(session, {
      kind: "conversation",
      conversationId: "c1",
      recipientIds: ["user"],
    });
  });
});

describe("PicaMobileConversationsHandler long history", () => {
  const huge = "x".repeat(PICA_MOBILE_MAXIMUM_CHAT_FRAME_LENGTH);

  async function read(extra: Record<string, unknown>): Promise<Setup> {
    const held = setup();
    held.provider.answer.mockResolvedValue({
      kind: "answer",
      answer: {
        type: "conversation_messages",
        payload: { messages: [{ id: "m", ...extra }] },
      },
    });
    await held.handler.handle(
      message("conversation_history", { conversationId: "c" }),
    );
    return held;
  }

  it("drops the tool calls first and the details after them", async () => {
    const tools = await read({
      agentAnswer: { durationMs: 1, tools: [{ name: huge }] },
    });
    const details = await read({
      agentAnswer: { durationMs: 1, tools: [] },
      question: { text: huge },
    });

    expect(tools.sent()[0]?.payload.messages).toEqual([
      { id: "m", agentAnswer: { durationMs: 1, tools: [] } },
    ]);
    expect(details.sent()[0]?.payload.messages).toEqual([{ id: "m" }]);
  });

  it("refuses a page that stays too long", async () => {
    const held = await read({ text: huge });

    expect(held.host.send).not.toHaveBeenCalled();
    expect(held.host.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "server_unavailable" }),
    );
  });
});
