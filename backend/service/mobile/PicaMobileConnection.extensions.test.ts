import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { PicaMobileConnection } from "./PicaMobileConnection";
import { parsePicaMobileMessage } from "./PicaMobileMessages";

import type * as Logger from "@/backend/logging/Logger";
import type {
  PicaMobileChannel,
  PicaMobileConnectionOptions,
} from "./PicaMobileConnection";
import type { PicaMobileAuthOutcome } from "./PicaMobileAuthenticator";

/** The handlers the connection creates for the extensions under test, by name. */
const world = vi.hoisted(() => {
  const handlers: Record<string, { handle: unknown; enable: unknown }> = {};

  return {
    handlers,
    makeHandler: (name: string) =>
      class {
        public readonly handle = vi.fn(async () => undefined);
        public readonly enable = vi.fn();
        public constructor() {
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
vi.mock("./usage/PicaMobileUsageHandler", () => ({
  PicaMobileUsageHandler: world.makeHandler("usage"),
}));
vi.mock("./tickets/PicaMobileTicketsHandler", () => ({
  PicaMobileTicketsHandler: world.makeHandler("tickets"),
}));
vi.mock("./PicaMobileMessages", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();

  return {
    ...actual,
    parsePicaMobileMessage: vi.fn(actual.parsePicaMobileMessage as never),
  };
});

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const okOutcome: PicaMobileAuthOutcome = {
  ok: true,
  user: { id: "u1", username: "ada", displayName: "Ada" },
  sessionToken: "token",
  isSessionIssued: false,
};

interface Harness {
  readonly connection: PicaMobileConnection;
  readonly send: ReturnType<typeof vi.fn>;
}

function harness(
  overrides: Partial<PicaMobileConnectionOptions> = {},
): Harness {
  const send = vi.fn();
  const channel = {
    send,
    close: vi.fn(),
    terminate: vi.fn(),
    ping: vi.fn(),
  };
  const connection = new PicaMobileConnection(
    stub<PicaMobileChannel>(channel),
    {
      connectionId: "c1",
      origin: { clientAddress: "10.0.0.1", userAgent: "agent" },
      authenticator: {
        authenticate: vi.fn(async () => okOutcome),
        isSessionActive: vi.fn(async () => true),
      },
      serverVersion: "9.9",
      now: () => Date.now(),
      ...overrides,
    },
  );

  return { connection, send };
}

function message(
  type: string,
  payload: unknown = {},
  requestId = "r1",
): string {
  return JSON.stringify({ version: 1, requestId, type, payload });
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

async function authenticated(
  overrides: Partial<PicaMobileConnectionOptions> = {},
): Promise<Harness> {
  const subject = harness(overrides);

  subject.connection.start();
  subject.connection.receiveText(
    message("auth", { method: "session", token: "t" }),
  );
  await flush();
  subject.send.mockClear();

  return subject;
}

function handle(name: string): ReturnType<typeof vi.fn> {
  return stub<{ handle: ReturnType<typeof vi.fn> }>(world.handlers[name])
    .handle;
}

function enable(name: string): ReturnType<typeof vi.fn> {
  return stub<{ enable: ReturnType<typeof vi.fn> }>(world.handlers[name])
    .enable;
}

function errorCodes(subject: Harness): unknown[] {
  return subject.send.mock.calls
    .map(([frame]) => JSON.parse(String(frame)) as Record<string, unknown>)
    .filter((frame) => frame.type === "error")
    .map((frame) => (frame.payload as Record<string, unknown>).code);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PicaMobileConnection usage, tickets and frame reading", () => {
  it.each([
    ["usage_get", {}, "usage"],
    ["usage_refresh", { connectionId: "c1" }, "usage"],
    ["ticket_get", { key: "TICKET-1" }, "tickets"],
  ])("hands %s to its handler", async (type, payload, name) => {
    const subject = await authenticated();

    subject.connection.receiveText(message(type, payload));
    await flush();

    expect(handle(name)).toHaveBeenCalledWith(
      expect.objectContaining({ type, requestId: "r1" }),
    );
  });

  it("enables usage requests once usage.v1 was advertised", async () => {
    await authenticated({
      usage: stub({ isAvailable: async () => true }),
    });

    expect(enable("usage")).toHaveBeenCalledTimes(1);
  });

  it("keeps usage requests disabled without usage.v1", async () => {
    await authenticated();

    expect(enable("usage")).not.toHaveBeenCalled();
  });

  it("answers a frame whose reader fails and keeps handling", async () => {
    const subject = harness();
    const failure = new Error("reader");
    vi.mocked(parsePicaMobileMessage).mockImplementationOnce(() => {
      throw failure;
    });

    subject.connection.receiveText("{}");
    await flush();

    expect(logCaughtError).toHaveBeenCalledWith(
      "PicaMobileConnection",
      failure,
    );
    expect(errorCodes(subject)).toHaveLength(1);
  });

  it("names the request of a rejected frame in its busy answer", () => {
    const subject = harness({
      authenticator: stub({ authenticate: () => new Promise(() => undefined) }),
    });
    for (let count = 0; count < 24; count += 1) {
      subject.connection.receiveText(
        message("auth", { method: "session", token: "t" }, `r${String(count)}`),
      );
    }

    subject.connection.receiveText(message("auth", {}, "invalid"));

    expect(errorCodes(subject)).toEqual(["busy"]);
    expect(
      JSON.parse(String(subject.send.mock.calls[0]?.[0])) as unknown,
    ).toMatchObject({ requestId: "invalid" });
  });
});
