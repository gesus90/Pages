import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { PicaMobileTicketsHandler } from "./PicaMobileTicketsHandler";

import type { PicaMobilePlansHost } from "../plans/PicaMobilePlansHandler";
import type { PicaMobileTicketClientMessage } from "./PicaMobileTicketMessages";
import type {
  PicaMobileTicketOutcome,
  PicaMobileTicketsProvider,
} from "./PicaMobileTicketsProvider";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const message = stub<PicaMobileTicketClientMessage>({
  type: "ticket_get",
  payload: { key: "TICKET-1" },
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
  readTicket: () => Promise<PicaMobileTicketOutcome>,
): PicaMobileTicketsProvider {
  return stub<PicaMobileTicketsProvider>({ readTicket });
}

describe("PicaMobileTicketsHandler", () => {
  let host: Record<string, ReturnType<typeof vi.fn>>;
  beforeEach(() => {
    host = makeHost();
  });

  function handler(
    tickets: PicaMobileTicketsProvider | undefined,
  ): PicaMobileTicketsHandler {
    return new PicaMobileTicketsHandler(
      tickets,
      stub<PicaMobilePlansHost>(host),
    );
  }

  it("ignores a closed connection", async () => {
    host.isOpen?.mockReturnValue(false);
    await handler(undefined).handle(message);
    expect(host.reject).not.toHaveBeenCalled();
  });

  it("answers an unknown type without a provider", async () => {
    await handler(undefined).handle(message);
    expect(host.reject).toHaveBeenCalledWith({
      code: "unknown_type",
      message: "The message type is not known.",
      requestId: "r1",
    });
  });

  it("rejects an unauthenticated connection", async () => {
    host.session?.mockReturnValue(null);
    await handler(provider(async () => ({ kind: "sessionEnded" }))).handle(
      message,
    );
    expect(host.rejectUnauthenticated).toHaveBeenCalledWith("r1");
  });

  it("sends the ticket and acknowledges", async () => {
    const readTicket = vi.fn(async (): Promise<PicaMobileTicketOutcome> => ({
      kind: "ready",
      payload: { access: "gone" },
    }));
    await handler(stub<PicaMobileTicketsProvider>({ readTicket })).handle(
      message,
    );
    expect(readTicket).toHaveBeenCalledWith(
      { userId: "u", sessionToken: "t" },
      "TICKET-1",
    );
    expect(host.acknowledge).toHaveBeenCalledTimes(1);
    expect(host.send).toHaveBeenCalledWith(
      expect.stringContaining('"type":"ticket"'),
    );
  });

  it("ends the session when it no longer holds", async () => {
    await handler(provider(async () => ({ kind: "sessionEnded" }))).handle(
      message,
    );
    expect(host.endSession).toHaveBeenCalledWith("r1");
    expect(host.send).not.toHaveBeenCalled();
  });

  it("sends nothing when the connection closed during the read", async () => {
    await handler(
      provider(async () => {
        host.isOpen?.mockReturnValue(false);
        return { kind: "sessionEnded" };
      }),
    ).handle(message);
    expect(host.endSession).not.toHaveBeenCalled();
    expect(host.send).not.toHaveBeenCalled();
  });

  it("logs and reports a failed read", async () => {
    const error = new Error("down");
    await handler(
      provider(async () => {
        throw error;
      }),
    ).handle(message);
    expect(logCaughtError).toHaveBeenCalledWith(
      "PicaMobileTicketsHandler",
      error,
    );
    expect(host.reportFailure).toHaveBeenCalledWith("r1", error);
  });
});
