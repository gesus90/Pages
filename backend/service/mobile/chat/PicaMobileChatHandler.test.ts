import { beforeEach, describe, expect, it, vi } from "vitest";

import { PICA_MOBILE_MAXIMUM_CHAT_FRAME_LENGTH } from "@/definition/PicaMobileProtocol";

import { PicaMobileChatHandler } from "./PicaMobileChatHandler";

import type { PicaMobileChatClientMessage } from "../PicaMobileMessages";
import type { PicaMobileNotificationHost } from "../notifications/PicaMobileNotificationHandler";
import type {
  PicaMobileChatOutcome,
  PicaMobileChatProvider,
} from "./PicaMobileChatProvider";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const message = stub<PicaMobileChatClientMessage>({
  type: "chat_open",
  payload: {},
  requestId: "r1",
});
const session = { userId: "u", sessionToken: "t" };

type HostDouble = Record<string, ReturnType<typeof vi.fn>>;

function provider(
  answer: () => Promise<PicaMobileChatOutcome>,
  canDelete = true,
): PicaMobileChatProvider {
  return stub<PicaMobileChatProvider>({ canDelete, answer: vi.fn(answer) });
}

interface Setup {
  readonly host: HostDouble;
  handler(chat: PicaMobileChatProvider | undefined): PicaMobileChatHandler;
}

function setup(): Setup {
  const host: HostDouble = {
    session: vi.fn(() => session),
    isOpen: vi.fn(() => true),
    send: vi.fn(),
    reject: vi.fn(),
    rejectUnauthenticated: vi.fn(),
    acknowledge: vi.fn(),
    endSession: vi.fn(),
    reportFailure: vi.fn(),
  };
  return {
    host,
    handler: (chat) =>
      new PicaMobileChatHandler(
        chat,
        stub<PicaMobileNotificationHost>(host),
        "http://pages",
      ),
  };
}

describe("PicaMobileChatHandler refusals", () => {
  let host: HostDouble;
  let handler: Setup["handler"];

  beforeEach(() => {
    ({ host, handler } = setup());
  });

  it("ignores a closed connection", async () => {
    host.isOpen?.mockReturnValue(false);
    await handler(undefined).handle(message);
    expect(host.reject).not.toHaveBeenCalled();
  });

  it("rejects as unknown without a provider", async () => {
    await handler(undefined).handle(message);
    expect(host.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "unknown_type" }),
    );
  });

  it("rejects chat_delete when the provider cannot delete", async () => {
    await handler(
      provider(async () => ({ kind: "unavailable" }), false),
    ).handle(
      stub<PicaMobileChatClientMessage>({
        type: "chat_delete",
        requestId: "r",
      }),
    );
    expect(host.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "unknown_type" }),
    );
  });

  it("rejects an unauthenticated connection", async () => {
    host.session?.mockReturnValue(null);
    await handler(provider(async () => ({ kind: "unavailable" }))).handle(
      message,
    );
    expect(host.rejectUnauthenticated).toHaveBeenCalledWith("r1");
  });
});

describe("PicaMobileChatHandler answers", () => {
  let host: HostDouble;
  let handler: Setup["handler"];

  beforeEach(() => {
    ({ host, handler } = setup());
  });

  it("sends the answer and passes the origin", async () => {
    const chat = provider(async () => ({
      kind: "answer",
      answer: { type: "chat_stopped", payload: { sessionId: "s" } },
    }));
    await handler(chat).handle(message);
    expect(chat.answer).toHaveBeenCalledWith(
      { session, origin: "http://pages" },
      message,
    );
    expect(host.acknowledge).toHaveBeenCalled();
    expect(host.send.mock.calls[0]?.[0]).toContain("chat_stopped");
  });

  it("ends the session", async () => {
    await handler(provider(async () => ({ kind: "sessionEnded" }))).handle(
      message,
    );
    expect(host.endSession).toHaveBeenCalledWith("r1");
  });

  it("rejects an unavailable answer and an oversized frame", async () => {
    await handler(provider(async () => ({ kind: "unavailable" }))).handle(
      message,
    );
    await handler(
      provider(async () => ({
        kind: "answer",
        answer: {
          type: "chat_stopped",
          payload: {
            sessionId: "x".repeat(PICA_MOBILE_MAXIMUM_CHAT_FRAME_LENGTH),
          },
        },
      })),
    ).handle(message);
    expect(host.reject).toHaveBeenCalledTimes(2);
    expect(host.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "server_unavailable" }),
    );
    expect(host.send).not.toHaveBeenCalled();
  });

  it("drops the outcome when the connection closed meanwhile", async () => {
    await handler(
      provider(async () => {
        host.isOpen?.mockReturnValue(false);
        return { kind: "sessionEnded" };
      }),
    ).handle(message);
    expect(host.endSession).not.toHaveBeenCalled();
  });

  it("reports a failure", async () => {
    const failure = new Error("boom");
    await handler(
      provider(async () => {
        throw failure;
      }),
    ).handle(message);
    expect(host.reportFailure).toHaveBeenCalledWith("r1", failure);
  });
});
