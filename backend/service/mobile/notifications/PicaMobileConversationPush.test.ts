import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { PicaMobileConversationPush } from "./PicaMobileConversationPush";

import type { PicaMobileConversationPushOptions } from "./PicaMobileConversationPush";
import type { ConversationEvent } from "@/backend/service/conversation/ConversationEvents";

vi.mock(import("@/backend/logging/Logger"), async (importOriginal) => ({
  ...(await importOriginal()),
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

type Fn = ReturnType<typeof vi.fn>;

/** An asymmetric matcher; its `any` result is hidden behind `unknown`. */
function matching(value: Record<string, unknown>): unknown {
  return expect.objectContaining(value);
}

interface Setup {
  readonly push: PicaMobileConversationPush;
  readonly send: Fn;
  readonly ready: Fn;
  readonly isOpen: Fn;
  readonly conversation: Fn;
  readonly decrypt: Fn;
  readonly find: Fn;
  readonly isBindingValid: Fn;
  readonly listActivated: Fn;
}

function setup(withSender = true): Setup {
  const send = vi.fn(async () => ({ kind: "sent" }));
  const ready = vi.fn(async () => true);
  const isOpen = vi.fn(() => false);
  const conversation = vi.fn(async () => ({ kind: "group", name: "Team" }));
  const decrypt = vi.fn((): string | null => "token");
  const find = vi.fn(async () => ({
    receiveNotifications: true,
    chats: true,
    pica: false,
  }));
  const isBindingValid = vi.fn(async () => true);
  const listActivated = vi.fn(async (accountId: string) => [
    {
      deviceId: "dev",
      accountId,
      sessionId: "sess",
      tokenEncrypted: "enc",
      locale: "en",
      preview: "details",
    },
  ]);
  const push = new PicaMobileConversationPush(
    stub<PicaMobileConversationPushOptions>({
      registrations: { listActivated },
      accounts: { isBindingValid },
      vault: { decrypt },
      sender: withSender ? { ready, send } : null,
      instanceId: async () => "inst",
      mutedMemberIds: async () => new Set(["muted"]),
      conversation,
      presence: { isOpen },
      preferences: { find },
      ttlSeconds: 60,
    }),
  );

  return {
    push,
    send,
    ready,
    isOpen,
    conversation,
    decrypt,
    find,
    isBindingValid,
    listActivated,
  };
}

function messageEvent(
  recipientIds: string[],
  senderOverrides: Record<string, unknown> = {},
  voice?: unknown,
): Extract<ConversationEvent, { kind: "message" }> {
  return stub({
    kind: "message",
    recipientIds,
    message: {
      id: "msg",
      conversationId: "conv",
      createdAt: "2026-01-01T00:00:00.000Z",
      sender: { id: "sender", kind: "user", name: "Ada", ...senderOverrides },
      ...(voice === undefined ? {} : { voice }),
    },
  });
}

beforeEach(() => {
  vi.mocked(logEvent).mockClear();
  vi.mocked(logCaughtError).mockClear();
});

describe("PicaMobileConversationPush", () => {
  it("pushes a message to the other members' devices", async () => {
    const { push, send } = setup();

    await push.deliver(
      messageEvent(["sender", "muted", "bob"], {}, { duration: 1 }),
    );

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      title: "Team",
      body: "Voice message from Ada",
    });
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: matching({ userId: "bob", status: "sent" }),
      }),
    );
  });

  it("uses a direct conversation without a group name", async () => {
    const harness = setup();
    harness.conversation.mockResolvedValue({ kind: "direct", name: "Ada" });

    await harness.push.deliver(messageEvent(["bob"]));

    expect(harness.send.mock.calls[0]?.[0]).toMatchObject({
      title: "Ada",
      body: "Message from Ada",
    });
  });

  it("sends nothing when no recipient is left or the conversation is gone", async () => {
    const none = setup();
    await none.push.deliver(messageEvent(["sender", "muted"]));
    expect(none.conversation).not.toHaveBeenCalled();

    const open = setup();
    open.isOpen.mockReturnValue(true);
    await open.push.deliver(messageEvent(["bob"]));
    expect(open.conversation).not.toHaveBeenCalled();

    const gone = setup();
    gone.conversation.mockResolvedValue(null);
    await gone.push.deliver(messageEvent(["bob"]));
    expect(gone.listActivated).not.toHaveBeenCalled();
  });

  it("respects the choices, Pica messages, presence and bindings of a recipient", async () => {
    const chatsOff = setup();
    chatsOff.find.mockResolvedValue({
      receiveNotifications: true,
      chats: false,
      pica: false,
    });
    await chatsOff.push.deliver(messageEvent(["bob"]));
    expect(chatsOff.send).not.toHaveBeenCalled();

    const picaOff = setup();
    await picaOff.push.deliver(
      messageEvent(["bob"], { kind: "agent", name: " Pica " }),
    );
    expect(picaOff.send).not.toHaveBeenCalled();

    const opened = setup();
    opened.isOpen.mockReturnValueOnce(false).mockReturnValue(true);
    await opened.push.deliver(messageEvent(["bob"]));
    expect(opened.send).not.toHaveBeenCalled();

    const ended = setup();
    ended.isBindingValid.mockResolvedValue(false);
    await ended.push.deliver(messageEvent(["bob"]));
    expect(ended.decrypt).not.toHaveBeenCalled();
  });

  it("skips a device that opened the conversation meanwhile or has no readable token", async () => {
    const meanwhile = setup();
    meanwhile.isOpen
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    await meanwhile.push.deliver(messageEvent(["bob"]));
    expect(meanwhile.decrypt).not.toHaveBeenCalled();

    const unreadable = setup();
    unreadable.decrypt.mockReturnValue(null);
    await unreadable.push.deliver(messageEvent(["bob"]));
    expect(unreadable.send).not.toHaveBeenCalled();
  });

  it("logs that no push service is available", async () => {
    for (const harness of [setup(false), setup()]) {
      harness.ready.mockResolvedValue(false);
      await harness.push.deliver(messageEvent(["bob"]));

      expect(logEvent).toHaveBeenLastCalledWith(
        expect.objectContaining({
          metadata: matching({ status: "push_unavailable" }),
        }),
      );
    }
  });
});

describe("PicaMobileConversationPush (2)", () => {
  it("follows message events only and reports failures", async () => {
    const harness = setup();
    harness.conversation.mockRejectedValue(new Error("db"));
    let listener: (event: ConversationEvent) => void = () => undefined;
    const unsubscribe = vi.fn();
    const stop = harness.push.follow({
      subscribe: (next) => {
        listener = next;
        return unsubscribe;
      },
    });

    listener(stub({ kind: "typing" }));
    listener(messageEvent(["bob"]));
    await vi.waitFor(() => expect(logCaughtError).toHaveBeenCalledTimes(1));

    expect(stop).toBe(unsubscribe);
  });
});
