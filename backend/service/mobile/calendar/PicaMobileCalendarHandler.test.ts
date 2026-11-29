import { beforeEach, describe, expect, it, vi } from "vitest";

import { PicaMobileCalendarHandler } from "./PicaMobileCalendarHandler";

import type { PicaMobilePlansHost } from "../plans/PicaMobilePlansHandler";
import type { PicaMobileCalendarClientMessage } from "./PicaMobileCalendarMessages";
import type {
  PicaMobileCalendarOutcome,
  PicaMobileCalendarProvider,
} from "./PicaMobileCalendarProvider";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const message = stub<PicaMobileCalendarClientMessage>({
  type: "calendar_targets",
  payload: {},
  requestId: "r1",
});

function makeHost(): Record<string, ReturnType<typeof vi.fn>> {
  return {
    session: vi.fn(() => ({ userId: "u", sessionToken: "t" })),
    isOpen: vi.fn(() => true),
    send: vi.fn(),
    reject: vi.fn(),
    rejectUnauthenticated: vi.fn(),
    acknowledge: vi.fn(),
    endSession: vi.fn(),
    reportFailure: vi.fn(),
  };
}

function provider(
  answer: () => Promise<PicaMobileCalendarOutcome>,
): PicaMobileCalendarProvider {
  return stub<PicaMobileCalendarProvider>({
    answer,
    follow: vi.fn(() => () => undefined),
    visibleChanges: vi.fn(),
  });
}

describe("PicaMobileCalendarHandler", () => {
  let host: Record<string, ReturnType<typeof vi.fn>>;
  beforeEach(() => {
    host = makeHost();
  });

  function handler(
    calendar: PicaMobileCalendarProvider | undefined,
  ): PicaMobileCalendarHandler {
    return new PicaMobileCalendarHandler(
      calendar,
      stub<PicaMobilePlansHost>(host),
    );
  }

  it("starts and stops the feed only with a provider", () => {
    const withProvider = provider(async () => ({ kind: "sessionEnded" }));
    const follow = vi.mocked(withProvider.follow);
    const active = handler(withProvider);
    active.start();
    active.stop();
    expect(follow).toHaveBeenCalledTimes(1);
    const idle = handler(undefined);
    idle.start();
    idle.stop();
  });

  it("ignores a closed connection", async () => {
    host.isOpen?.mockReturnValue(false);
    await handler(undefined).handle(message);
    expect(host.reject).not.toHaveBeenCalled();
  });

  it("answers an unknown type without provider", async () => {
    await handler(undefined).handle(message);
    expect(host.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "unknown_type", requestId: "r1" }),
    );
  });

  it("rejects an unauthenticated request", async () => {
    host.session?.mockReturnValue(null);
    await handler(provider(async () => ({ kind: "sessionEnded" }))).handle(
      message,
    );
    expect(host.rejectUnauthenticated).toHaveBeenCalledWith("r1");
  });

  it("sends the answer", async () => {
    await handler(
      provider(async () => ({
        kind: "answer",
        answer: { type: "calendar_event_deleted", payload: { id: "x" } },
      })),
    ).handle(message);
    expect(host.acknowledge).toHaveBeenCalled();
    expect(host.send.mock.calls[0]?.[0]).toContain("calendar_event_deleted");
  });

  it("ends the session", async () => {
    await handler(provider(async () => ({ kind: "sessionEnded" }))).handle(
      message,
    );
    expect(host.endSession).toHaveBeenCalledWith("r1");
  });

  it("rejects a refusal", async () => {
    await handler(
      provider(async () => ({
        kind: "refused",
        code: "forbidden",
        message: "no",
      })),
    ).handle(message);
    expect(host.reject).toHaveBeenCalledWith({
      code: "forbidden",
      message: "no",
      requestId: "r1",
    });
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
