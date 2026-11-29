import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { PicaMobileNotificationHandler } from "./PicaMobileNotificationHandler";

import type { PicaMobileNotificationHost } from "./PicaMobileNotificationHandler";
import type { PicaMobileNotificationClientMessage } from "./PicaMobileNotificationMessages";
import type { PicaMobileNotificationProvider } from "./PicaMobileNotificationProvider";

vi.mock(import("@/backend/logging/Logger"), async (importOriginal) => ({
  ...(await importOriginal()),
  logCaughtError: vi.fn(),
}));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

type Fn = ReturnType<typeof vi.fn>;

interface Host {
  readonly session: Fn;
  readonly isOpen: Fn;
  readonly send: Fn;
  readonly reject: Fn;
  readonly rejectUnauthenticated: Fn;
  readonly acknowledge: Fn;
  readonly endSession: Fn;
  readonly reportFailure: Fn;
}

function host(): Host {
  return {
    session: vi.fn(() => ({ userId: "u", sessionToken: "t" })),
    isOpen: vi.fn(() => true),
    send: vi.fn(() => true),
    reject: vi.fn(),
    rejectUnauthenticated: vi.fn(),
    acknowledge: vi.fn(),
    endSession: vi.fn(),
    reportFailure: vi.fn(),
  };
}

function provider(
  overrides: Record<string, unknown> = {},
): PicaMobileNotificationProvider {
  return stub({
    register: vi.fn(async () => ({
      kind: "registered",
      payload: { deviceId: "d" },
      activate: async (): Promise<void> => undefined,
    })),
    unregister: vi.fn(async () => ({ kind: "done" })),
    readEvent: vi.fn(async () => ({
      kind: "ready",
      payload: { eventId: "e", access: "gone" },
    })),
    readSettings: vi.fn(async () => ({
      kind: "ready",
      payload: { accountId: "a" },
    })),
    changeSettings: vi.fn(async () => ({
      kind: "ready",
      payload: { accountId: "a" },
    })),
    ...overrides,
  });
}

const messages = {
  register: stub<PicaMobileNotificationClientMessage>({
    type: "notification_register",
    requestId: "r",
    payload: { deviceId: "d", token: "t", locale: "de", preview: "hidden" },
  }),
  unregister: stub<PicaMobileNotificationClientMessage>({
    type: "notification_unregister",
    requestId: "r",
    payload: { deviceId: "d" },
  }),
  event: stub<PicaMobileNotificationClientMessage>({
    type: "notification_event_get",
    requestId: "r",
    payload: { eventId: "e" },
  }),
  settingsGet: stub<PicaMobileNotificationClientMessage>({
    type: "notification_settings_get",
    requestId: "r",
    payload: {},
  }),
  settingsSet: stub<PicaMobileNotificationClientMessage>({
    type: "notification_settings_set",
    requestId: "r",
    payload: { chats: true },
  }),
};

function frameType(h: Host): string {
  return (JSON.parse(h.send.mock.calls[0]?.[0] as string) as { type: string })
    .type;
}

function handler(
  h: Host,
  answers: PicaMobileNotificationProvider | undefined,
): PicaMobileNotificationHandler {
  return new PicaMobileNotificationHandler(
    answers,
    stub<PicaMobileNotificationHost>(h),
  );
}

beforeEach(() => {
  vi.mocked(logCaughtError).mockClear();
});

describe("PicaMobileNotificationHandler", () => {
  it("answers nothing on a closed connection", async () => {
    const h = host();
    h.isOpen.mockReturnValue(false);

    await handler(h, provider()).handle(messages.register);

    expect(h.send).not.toHaveBeenCalled();
    expect(h.reject).not.toHaveBeenCalled();
  });

  it("treats the messages as unknown without a provider", async () => {
    const h = host();

    await handler(h, undefined).handle(messages.register);

    expect(h.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "unknown_type", requestId: "r" }),
    );
  });

  it("requires an authenticated session", async () => {
    const h = host();
    h.session.mockReturnValue(null);

    await handler(h, provider()).handle(messages.register);

    expect(h.rejectUnauthenticated).toHaveBeenCalledWith("r");
  });

  it("registers a device and starts delivery after the answer", async () => {
    const h = host();
    const activate = vi.fn(async () => undefined);
    const answers = provider({
      register: async () => ({ kind: "registered", payload: {}, activate }),
    });

    await handler(h, answers).handle(messages.register);

    expect(frameType(h)).toBe("notification_registered");
    expect(h.acknowledge).toHaveBeenCalled();
    expect(activate).toHaveBeenCalled();
  });

  it("does not start delivery when the frame could not be sent, and logs a failing start", async () => {
    const h = host();
    h.send.mockReturnValue(false);
    const activate = vi.fn(async () => undefined);
    await handler(
      h,
      provider({
        register: async () => ({ kind: "registered", payload: {}, activate }),
      }),
    ).handle(messages.register);
    expect(activate).not.toHaveBeenCalled();

    const failing = host();
    await handler(
      failing,
      provider({
        register: async () => ({
          kind: "registered",
          payload: {},
          activate: async () => {
            throw new Error("start");
          },
        }),
      }),
    ).handle(messages.register);
    expect(logCaughtError).toHaveBeenCalledTimes(1);
    expect(failing.reportFailure).not.toHaveBeenCalled();
  });

  it("handles every register outcome", async () => {
    const ended = host();
    await handler(
      ended,
      provider({ register: async () => ({ kind: "sessionEnded" }) }),
    ).handle(messages.register);
    expect(ended.endSession).toHaveBeenCalledWith("r");

    const unavailable = host();
    await handler(
      unavailable,
      provider({ register: async () => ({ kind: "pushUnavailable" }) }),
    ).handle(messages.register);
    expect(unavailable.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "server_unavailable" }),
    );

    const closed = host();
    closed.isOpen.mockReturnValueOnce(true).mockReturnValue(false);
    const activate = vi.fn(async () => undefined);
    await handler(
      closed,
      provider({
        register: async () => ({ kind: "registered", payload: {}, activate }),
      }),
    ).handle(messages.register);
    expect(activate).not.toHaveBeenCalled();
  });
});

describe("PicaMobileNotificationHandler (2)", () => {
  it("answers unregistrations", async () => {
    const done = host();
    await handler(done, provider()).handle(messages.unregister);
    expect(frameType(done)).toBe("notification_unregistered");

    const ended = host();
    await handler(
      ended,
      provider({ unregister: async () => ({ kind: "sessionEnded" }) }),
    ).handle(messages.unregister);
    expect(ended.endSession).toHaveBeenCalledWith("r");

    const closed = host();
    closed.isOpen.mockReturnValueOnce(true).mockReturnValue(false);
    await handler(closed, provider()).handle(messages.unregister);
    expect(closed.send).not.toHaveBeenCalled();
  });

  it("answers event reads", async () => {
    const ready = host();
    await handler(ready, provider()).handle(messages.event);
    expect(frameType(ready)).toBe("notification_event");

    const ended = host();
    await handler(
      ended,
      provider({ readEvent: async () => ({ kind: "sessionEnded" }) }),
    ).handle(messages.event);
    expect(ended.endSession).toHaveBeenCalledWith("r");

    const closed = host();
    closed.isOpen.mockReturnValueOnce(true).mockReturnValue(false);
    await handler(closed, provider()).handle(messages.event);
    expect(closed.send).not.toHaveBeenCalled();
  });

  it("answers settings reads and changes", async () => {
    for (const message of [messages.settingsGet, messages.settingsSet]) {
      const h = host();
      await handler(h, provider()).handle(message);
      expect(frameType(h)).toBe("notification_settings");
    }

    const ended = host();
    await handler(
      ended,
      provider({ readSettings: async () => ({ kind: "sessionEnded" }) }),
    ).handle(messages.settingsGet);
    expect(ended.endSession).toHaveBeenCalledWith("r");

    const unavailable = host();
    await handler(
      unavailable,
      provider({ changeSettings: async () => ({ kind: "pushUnavailable" }) }),
    ).handle(messages.settingsSet);
    expect(unavailable.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "server_unavailable" }),
    );

    const closed = host();
    closed.isOpen.mockReturnValueOnce(true).mockReturnValue(false);
    await handler(closed, provider()).handle(messages.settingsGet);
    expect(closed.send).not.toHaveBeenCalled();
  });

  it("reports a failing provider", async () => {
    const h = host();
    const error = new Error("db");

    await handler(
      h,
      provider({
        readSettings: async () => {
          throw error;
        },
      }),
    ).handle(messages.settingsGet);

    expect(logCaughtError).toHaveBeenCalledWith(
      "PicaMobileNotificationHandler",
      error,
    );
    expect(h.reportFailure).toHaveBeenCalledWith("r", error);
  });
});
