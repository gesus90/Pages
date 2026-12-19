import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { PicaMobileConnection } from "./PicaMobileConnection";

import type * as Logger from "@/backend/logging/Logger";
import type {
  PicaMobileChannel,
  PicaMobileConnectionOptions,
} from "./PicaMobileConnection";
import type { PicaMobileAuthOutcome } from "./PicaMobileAuthenticator";
import type { PicaMobilePlansHost } from "./plans/PicaMobilePlansHandler";

const CONNECTION_LOG_SOURCE = "PicaMobileConnection";

interface HandlerDouble {
  host: PicaMobilePlansHost;
  extra: unknown;
  handle: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  handleEdit: ReturnType<typeof vi.fn>;
}

/** The handlers the connection creates, recorded by name. */
const world = vi.hoisted(() => {
  const handlers: Record<string, unknown> = {};

  return {
    handlers,
    makeHandler: (name: string) =>
      class {
        public readonly handle = vi.fn(async () => undefined);
        public readonly handleEdit = vi.fn(async () => undefined);
        public readonly start = vi.fn();
        public readonly stop = vi.fn();
        public readonly provider: unknown;
        public readonly host: unknown;
        public readonly extra: unknown;
        public constructor(provider: unknown, host: unknown, extra: unknown) {
          this.provider = provider;
          this.host = host;
          this.extra = extra;
          handlers[name] = this;
        }
      },
  };
});

vi.mock("@/backend/logging/Logger", async (importOriginal) => ({
  ...(await importOriginal<typeof Logger>()),
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("./notifications/PicaMobileNotificationHandler", () => ({
  PicaMobileNotificationHandler: world.makeHandler("notifications"),
}));
vi.mock("./plans/PicaMobilePlansHandler", () => ({
  PicaMobilePlansHandler: world.makeHandler("plans"),
}));
vi.mock("./chat/PicaMobileChatHandler", () => ({
  PicaMobileChatHandler: world.makeHandler("chat"),
}));
vi.mock("./conversations/PicaMobileConversationsHandler", () => ({
  PicaMobileConversationsHandler: world.makeHandler("conversations"),
}));
vi.mock("./PicaMobileDashboardHandler", () => ({
  PicaMobileDashboardHandler: world.makeHandler("dashboard"),
}));
vi.mock("./speech/PicaMobileSpeechHandler", () => ({
  PicaMobileSpeechHandler: world.makeHandler("speech"),
}));
vi.mock("./calendar/PicaMobileCalendarHandler", () => ({
  PicaMobileCalendarHandler: world.makeHandler("calendar"),
}));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

function handler(name: string): HandlerDouble {
  return stub<HandlerDouble>(world.handlers[name]);
}

const okOutcome: PicaMobileAuthOutcome = {
  ok: true,
  user: { id: "u1", username: "ada", displayName: "Ada" },
  sessionToken: "token",
  isSessionIssued: false,
};

interface Harness {
  readonly connection: PicaMobileConnection;
  readonly channel: {
    [Key in keyof PicaMobileChannel]: ReturnType<typeof vi.fn>;
  };
  readonly authenticate: ReturnType<typeof vi.fn>;
  readonly isSessionActive: ReturnType<typeof vi.fn>;
}

function harness(
  overrides: Partial<PicaMobileConnectionOptions> = {},
): Harness {
  const channel = {
    send: vi.fn(),
    close: vi.fn(),
    terminate: vi.fn(),
    ping: vi.fn(),
  };
  const authenticate = vi.fn(async () => okOutcome);
  const isSessionActive = vi.fn(async () => true);
  const connection = new PicaMobileConnection(
    stub<PicaMobileChannel>(channel),
    {
      connectionId: "c1",
      origin: { clientAddress: "10.0.0.1", userAgent: "agent" },
      authenticator: { authenticate, isSessionActive },
      serverVersion: "9.9",
      now: () => Date.now(),
      ...overrides,
    },
  );

  return { connection, channel, authenticate, isSessionActive };
}

const rejection = {
  code: "invalid_message",
  message: "m",
  requestId: null,
} as const;

function message(
  type: string,
  payload: unknown = {},
  requestId = "r1",
): string {
  return JSON.stringify({ version: 1, requestId, type, payload });
}

const authFrame = message("auth", { method: "session", token: "t" });

interface SentFrame {
  type: string;
  requestId: string | null;
  payload: Record<string, unknown>;
}

function sent(subject: Harness): SentFrame[] {
  return subject.channel.send.mock.calls.map(
    ([frame]) => JSON.parse(String(frame)) as SentFrame,
  );
}

function errorCodes(subject: Harness): unknown[] {
  return sent(subject)
    .filter((frame) => frame.type === "error")
    .map((frame) => frame.payload.code);
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

async function elapseMinute(subject: Harness): Promise<void> {
  for (let second = 0; second < 60; second += 20) {
    subject.connection.receivePong();
    await vi.advanceTimersByTimeAsync(20_000);
  }
}

async function authenticated(
  overrides: Partial<PicaMobileConnectionOptions> = {},
): Promise<Harness> {
  const subject = harness(overrides);

  subject.connection.start();
  subject.connection.receiveText(authFrame);
  await flush();
  subject.channel.send.mockClear();

  return subject;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(logEvent).mockClear();
  vi.mocked(logCaughtError).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PicaMobileConnection authentication", () => {
  it("confirms an authenticated connection", async () => {
    const subject = harness({ dashboard: stub({}) });

    subject.connection.start();
    subject.connection.receiveText(authFrame);
    await flush();

    expect(subject.authenticate).toHaveBeenCalledWith(
      { method: "session", token: "t" },
      { clientAddress: "10.0.0.1", userAgent: "agent" },
    );
    expect(sent(subject)[0]).toMatchObject({
      type: "connected",
      requestId: "r1",
      payload: {
        connectionId: "c1",
        user: okOutcome.ok ? okOutcome.user : null,
        sessionToken: null,
        server: {
          version: "9.9",
          protocolVersions: [1],
          capabilities: ["dashboard.v1"],
        },
      },
    });
    expect(handler("conversations").start).toHaveBeenCalledOnce();
    expect(handler("calendar").start).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(subject.channel.close).not.toHaveBeenCalled();
  });

  it("hands a newly issued session token to the client", async () => {
    const subject = harness({
      authenticator: stub({
        authenticate: async () => ({ ...okOutcome, isSessionIssued: true }),
      }),
    });

    subject.connection.receiveText(authFrame);
    await flush();

    expect(sent(subject)[0]?.payload.sessionToken).toBe("token");
  });

  it("refuses a second authentication", async () => {
    const subject = await authenticated();

    subject.connection.receiveText(authFrame);
    await flush();

    expect(errorCodes(subject)).toEqual(["already_authenticated"]);
  });
});

describe("PicaMobileConnection failed authentication", () => {
  it("closes after repeated failed authentications", async () => {
    const subject = harness();

    subject.authenticate.mockResolvedValue({
      ok: false,
      reason: "tooManyAttempts",
      retryAfterSeconds: 7,
    });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      subject.connection.receiveText(authFrame);
      await flush();
    }

    expect(errorCodes(subject)).toEqual(Array(3).fill("too_many_attempts"));
    expect(subject.channel.close).toHaveBeenCalledOnce();
    expect(subject.channel.close).toHaveBeenCalledWith(
      1008,
      "Too many failed authentications",
    );
  });

  it("reports an authenticator that cannot decide", async () => {
    const subject = harness();
    const failure = new Error("database down");

    subject.authenticate.mockRejectedValue(failure);
    subject.connection.receiveText(authFrame);
    await flush();

    expect(logCaughtError).toHaveBeenCalledWith(CONNECTION_LOG_SOURCE, failure);
    expect(sent(subject)[0]).toMatchObject({
      payload: { code: "server_unavailable" },
      requestId: "r1",
    });
  });

  it("drops the answer when the connection stops while authenticating", async () => {
    const pending = deferred<PicaMobileAuthOutcome>();
    const subject = harness({
      authenticator: stub({ authenticate: () => pending.promise }),
    });

    subject.connection.receiveText(authFrame);
    await flush();
    subject.connection.stop(1006);
    pending.resolve(okOutcome);
    await flush();

    expect(subject.channel.send).not.toHaveBeenCalled();
  });

  it("drops the answer when the connection stops while reading capabilities", async () => {
    const availability = deferred<boolean>();
    const subject = harness({
      speech: stub({ isAvailable: () => availability.promise }),
    });

    subject.connection.receiveText(authFrame);
    await flush();
    subject.connection.stop(1006);
    availability.resolve(true);
    await flush();

    expect(subject.channel.send).not.toHaveBeenCalled();
  });

  it("closes a connection that does not authenticate in time", () => {
    const subject = harness();

    subject.connection.start();
    vi.advanceTimersByTime(10_000);

    expect(subject.channel.close).toHaveBeenCalledWith(
      1008,
      "Authentication timeout",
    );
  });
});

describe("PicaMobileConnection ping", () => {
  it("refuses a ping before and answers it after authentication", async () => {
    const before = harness();

    before.connection.receiveText(message("ping"));
    await flush();

    expect(errorCodes(before)).toEqual(["authentication_required"]);

    const subject = await authenticated();

    subject.connection.receiveText(message("ping"));
    await flush();

    expect(sent(subject)[0]).toMatchObject({
      type: "pong",
      payload: { serverTime: new Date(Date.now()).toISOString() },
    });
  });
});

describe("PicaMobileConnection frames", () => {
  it("closes when an unauthenticated frame is too large", () => {
    const subject = harness();

    subject.connection.receiveText("x".repeat(16_385));

    expect(subject.channel.close).toHaveBeenCalledWith(1009, "Message too big");
  });

  it("refuses a large frame of a message that may not be large", async () => {
    const subject = await authenticated();

    subject.connection.receiveText(
      message("ping", { filler: "x".repeat(16_400) }),
    );
    await flush();

    expect(errorCodes(subject)).toEqual(["invalid_message"]);
  });

  it("refuses a frame that names an audio chunk but is none", async () => {
    const subject = await authenticated();

    subject.connection.receiveText(message("ping", { type: "voice_chunk" }));
    await flush();

    expect(errorCodes(subject)).toEqual(["invalid_message"]);
  });

  it("answers a frame that is no message and a binary frame", async () => {
    const subject = harness();

    subject.connection.receiveText("nonsense");
    await flush();
    subject.connection.receiveBinary();

    expect(sent(subject).map((frame) => frame.payload.message)).toEqual([
      "A message must be a JSON object.",
      "Only text frames are supported.",
    ]);
  });

  it("limits the rate of frames", async () => {
    const subject = await authenticated();

    for (let count = 0; count < 31; count += 1) {
      subject.connection.receiveText(message("ping"));
      await flush();
    }

    expect(errorCodes(subject)).toEqual(["rate_limited"]);
    expect(subject.channel.close).toHaveBeenCalledWith(
      1008,
      "Rate limit exceeded",
    );
  });

  it("answers frames beyond the pending limit as busy and closes only when they persist", () => {
    const subject = harness({
      authenticator: stub({ authenticate: () => new Promise(() => undefined) }),
    });
    const send = (count: number): void =>
      subject.connection.receiveText(
        message("auth", { method: "session", token: "t" }, `r${String(count)}`),
      );

    for (let count = 0; count < 25; count += 1) {
      send(count);
    }

    expect(errorCodes(subject)).toEqual(["busy"]);
    expect(sent(subject)[0]?.requestId).toBe("r24");
    expect(subject.channel.close).not.toHaveBeenCalled();

    for (let count = 25; count < 29; count += 1) {
      send(count);
    }

    expect(subject.channel.close).toHaveBeenCalledWith(
      1008,
      "Too many rejected messages",
    );
  });

  it("ignores frames once the connection is closing or stopped", async () => {
    const closing = harness();

    closing.connection.close(1000, "bye");
    closing.connection.receiveText(authFrame);
    closing.connection.receiveBinary();

    const stopped = harness();

    stopped.connection.stop(1006);
    stopped.connection.receiveText(authFrame);

    expect(closing.authenticate).not.toHaveBeenCalled();
    expect(stopped.authenticate).not.toHaveBeenCalled();
  });

  it("answers a handler that fails and keeps handling", async () => {
    const subject = await authenticated();
    const failure = new Error("boom");

    handler("chat").handle.mockRejectedValueOnce(failure);
    subject.connection.receiveText(message("chat_sessions"));
    await flush();
    subject.connection.receiveText(message("ping"));
    await flush();

    expect(logCaughtError).toHaveBeenCalledWith(CONNECTION_LOG_SOURCE, failure);
    expect(sent(subject)[0]).toMatchObject({
      payload: { code: "server_unavailable" },
      requestId: null,
    });
    expect(sent(subject)[1]?.type).toBe("pong");
  });
});

describe("PicaMobileConnection dispatch", () => {
  const routes: [string, unknown, string][] = [
    ["chat_sessions", {}, "chat"],
    ["conversations_list", {}, "conversations"],
    ["speech_config_get", {}, "speech"],
    ["calendar_targets", {}, "calendar"],
    ["dashboard_get", {}, "dashboard"],
    ["avatar_get", { version: "v1" }, "dashboard"],
    ["notification_settings_get", {}, "notifications"],
    ["notification_settings_set", { chats: true }, "notifications"],
    [
      "notification_event_get",
      { eventId: "event-0123456789ab" },
      "notifications",
    ],
    [
      "notification_register",
      {
        deviceId: "device-0123456789ab",
        platform: "android",
        provider: "fcm",
        token: "token",
      },
      "notifications",
    ],
    ["plans_sync", { since: null }, "plans"],
    ["plan_get", { planId: "p" }, "plans"],
    ["plan_edit_get", { planId: "p" }, "plans"],
    [
      "plan_run_control",
      { planId: "p", runId: "r", action: "stop", expectedRevision: 1 },
      "plans",
    ],
  ];

  it.each(routes)("hands %s to its handler", async (type, payload, name) => {
    const subject = await authenticated();
    const method = type === "plan_edit_get" ? "handleEdit" : "handle";

    subject.connection.receiveText(message(type, payload));
    await flush();

    expect(handler(name)[method]).toHaveBeenCalledWith(
      expect.objectContaining({ type, requestId: "r1" }),
    );
  });

  it("creates the handlers with their collaborators", () => {
    const presence = { set: vi.fn() };
    const answers = { snapshots: vi.fn() };
    const shared = { presence, answers, streamMode: "on_request" } as const;

    harness({ handshakeOrigin: "http://pages", ...shared });

    expect(handler("chat").extra).toBe("http://pages");
    expect(handler("conversations").extra).toEqual({
      connectionId: "c1",
      ...shared,
    });
  });

  it("falls back to the shared presence and no origin", () => {
    harness();

    expect(handler("chat").extra).toBeNull();
    expect(handler("conversations").extra).not.toHaveProperty("answers");
  });
});

describe("PicaMobileConnection host", () => {
  it("lets the handlers read and use the connection", async () => {
    const subject = await authenticated();
    const { host } = handler("plans");

    expect(host.session()).toEqual({ userId: "u1", sessionToken: "token" });
    expect(host.isOpen()).toBe(true);
    host.send('{"type":"custom"}');
    host.rejectUnauthenticated("r2");

    expect(subject.channel.send).toHaveBeenCalledWith('{"type":"custom"}');
    expect(errorCodes(subject)).toEqual(["authentication_required"]);
  });

  it("resets the count of rejections on acknowledge", async () => {
    const subject = await authenticated();
    const { host } = handler("plans");
    for (let count = 0; count < 4; count += 1) host.reject(rejection);
    host.acknowledge();
    for (let count = 0; count < 4; count += 1) host.reject(rejection);

    expect(subject.channel.close).not.toHaveBeenCalled();
  });

  it("closes after five rejections in a row and logs only the first five", async () => {
    const subject = await authenticated();
    const { host } = handler("plans");

    for (let count = 0; count < 6; count += 1) host.reject(rejection);

    expect(subject.channel.close).toHaveBeenCalledWith(
      1008,
      "Too many rejected messages",
    );
    expect(
      vi
        .mocked(logEvent)
        .mock.calls.filter(
          ([entry]) => entry.event === "pica_mobile.protocol.rejected",
        ),
    ).toHaveLength(5);
  });

  it("ends the session and reports failures", async () => {
    const subject = await authenticated();
    const { host } = handler("plans");

    host.endSession("r2");
    host.reportFailure("r3", new Error("x"));

    expect(sent(subject)).toMatchObject([
      { requestId: "r2", payload: { code: "authentication_failed" } },
      { requestId: "r3", payload: { code: "server_unavailable" } },
    ]);
    expect(subject.channel.close).toHaveBeenCalledWith(1008, "Session ended");
    expect(host.isOpen()).toBe(false);
  });

  it("runs queued work and survives its failure", async () => {
    await authenticated();

    const { host } = handler("plans");
    const done = vi.fn();
    const failure = new Error("task failed");

    host.enqueue(async () => {
      done();
    });
    host.enqueue(() => Promise.reject(failure));
    await flush();

    expect(done).toHaveBeenCalledOnce();
    expect(logCaughtError).toHaveBeenCalledWith(CONNECTION_LOG_SOURCE, failure);
  });

  it("terminates a socket that cannot take a frame", () => {
    const subject = harness();

    subject.channel.send.mockImplementation(() => {
      throw new Error("socket gone");
    });
    handler("plans").host.send('{"type":"custom"}');

    expect(subject.channel.terminate).toHaveBeenCalledOnce();
    expect(logCaughtError).toHaveBeenCalled();
  });
});

describe("PicaMobileConnection heartbeat and lifecycle", () => {
  it("pings a healthy peer and terminates one that stays silent", async () => {
    const subject = await authenticated();

    subject.connection.receivePong();
    await vi.advanceTimersByTimeAsync(20_000);

    expect(subject.channel.ping).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(subject.channel.terminate).toHaveBeenCalled();
  });

  it("checks the session again after a minute", async () => {
    const subject = await authenticated();

    await elapseMinute(subject);

    expect(subject.isSessionActive).toHaveBeenCalledOnce();
    expect(subject.channel.close).not.toHaveBeenCalled();
  });

  it("does not check a session that does not exist", async () => {
    const subject = harness();

    subject.connection.start();
    await vi.advanceTimersByTimeAsync(40_000);
    subject.connection.receivePong();
    await vi.advanceTimersByTimeAsync(40_000);

    expect(subject.isSessionActive).not.toHaveBeenCalled();
  });

  it("ends a connection whose session ended", async () => {
    const subject = await authenticated();

    subject.isSessionActive.mockResolvedValue(false);

    await elapseMinute(subject);

    expect(subject.channel.close).toHaveBeenCalledWith(1008, "Session ended");
  });

  it("keeps a connection when the session check fails", async () => {
    const subject = await authenticated();
    const failure = new Error("database hiccup");

    subject.isSessionActive.mockRejectedValue(failure);

    await elapseMinute(subject);

    expect(logCaughtError).toHaveBeenCalledWith(CONNECTION_LOG_SOURCE, failure);
    expect(subject.channel.close).not.toHaveBeenCalled();
  });

  it("terminates a peer that ignores the closing handshake", () => {
    const subject = harness();

    subject.connection.close(1000, "first");
    subject.connection.closeGoingAway("second");
    vi.advanceTimersByTime(2_000);

    expect(subject.channel.close.mock.calls).toEqual([
      [1000, "first"],
      [1001, "second"],
    ]);
    expect(subject.channel.terminate).toHaveBeenCalledOnce();
  });

  it("releases everything on stop, with or without a session", async () => {
    const subject = await authenticated();

    subject.connection.close(1000, "bye");
    subject.connection.stop(1000);
    vi.advanceTimersByTime(120_000);

    expect(subject.channel.terminate).not.toHaveBeenCalled();
    expect(handler("plans").stop).toHaveBeenCalledOnce();
    expect(logEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event: "pica_mobile.connection.closed",
        metadata: { code: 1000, userId: "u1" },
      }),
    );

    harness().connection.stop(1001);

    expect(logEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ metadata: { code: 1001 } }),
    );
  });

  it("uses the system clock by default", async () => {
    const subject = harness({ now: undefined });

    subject.connection.receiveText(message("ping"));
    await flush();

    expect(errorCodes(subject)).toEqual(["authentication_required"]);
  });
});
