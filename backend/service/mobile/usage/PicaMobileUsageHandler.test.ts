import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";
import { PICA_MOBILE_MAXIMUM_USAGE_FRAME_LENGTH } from "@/definition/PicaMobileUsage";

import { PicaMobileUsageHandler } from "./PicaMobileUsageHandler";

import type { PicaMobilePlansHost } from "../plans/PicaMobilePlansHandler";
import type { PicaMobileUsageClientMessage } from "./PicaMobileUsageMessages";
import type {
  PicaMobileUsageOutcome,
  PicaMobileUsageProvider,
} from "./PicaMobileUsageProvider";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const getMessage = stub<PicaMobileUsageClientMessage>({
  type: "usage_get",
  payload: {},
  requestId: "r1",
});
const refreshMessage = stub<PicaMobileUsageClientMessage>({
  type: "usage_refresh",
  payload: { connectionId: "c1" },
  requestId: "r2",
});
const READ_AT = "2026-06-01T12:00:00.000Z";
const UNKNOWN = {
  code: "unknown_type",
  message: "The message type is not known.",
};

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
  answer: () => Promise<PicaMobileUsageOutcome>,
): PicaMobileUsageProvider {
  return stub<PicaMobileUsageProvider>({ answer });
}

const ready = async (): Promise<PicaMobileUsageOutcome> => ({
  kind: "ready",
  payload: { readAt: READ_AT, accounts: [] },
});

let host: Record<string, ReturnType<typeof vi.fn>> = makeHost();

beforeEach(() => {
  host = makeHost();
});

function handler(
  usage: PicaMobileUsageProvider | undefined,
): PicaMobileUsageHandler {
  const created = new PicaMobileUsageHandler(
    usage,
    stub<PicaMobilePlansHost>(host),
  );
  created.enable();
  return created;
}

describe("PicaMobileUsageHandler", () => {
  it("ignores a closed connection", async () => {
    host.isOpen?.mockReturnValue(false);
    await handler(undefined).handle(getMessage);
    expect(host.reject).not.toHaveBeenCalled();
  });

  it("answers an unknown type without a provider", async () => {
    await handler(undefined).handle(getMessage);
    expect(host.reject).toHaveBeenCalledWith({ ...UNKNOWN, requestId: "r1" });
  });

  it("rejects an unauthenticated connection", async () => {
    host.session?.mockReturnValue(null);
    await handler(provider(ready)).handle(getMessage);
    expect(host.rejectUnauthenticated).toHaveBeenCalledWith("r1");
  });

  it("answers an unknown type before the extension was advertised", async () => {
    const idle = new PicaMobileUsageHandler(
      provider(ready),
      stub<PicaMobilePlansHost>(host),
    );
    await idle.handle(getMessage);
    expect(host.reject).toHaveBeenCalledWith({ ...UNKNOWN, requestId: "r1" });
  });

  it("sends the usage and acknowledges", async () => {
    await handler(provider(ready)).handle(getMessage);
    expect(host.acknowledge).toHaveBeenCalledTimes(1);
    expect(host.send).toHaveBeenCalledWith(
      expect.stringContaining('"type":"usage"'),
    );
  });

  it("answers a refresh outside the queue of the connection", async () => {
    let finish: (outcome: PicaMobileUsageOutcome) => void = () => undefined;
    const pending = new Promise<PicaMobileUsageOutcome>((resolve) => {
      finish = resolve;
    });
    await handler(provider(() => pending)).handle(refreshMessage);
    expect(host.send).not.toHaveBeenCalled();

    finish({ kind: "ready", payload: { readAt: READ_AT, accounts: [] } });
    await vi.waitFor(() => {
      expect(host.send).toHaveBeenCalledTimes(1);
    });
  });
});

describe("PicaMobileUsageHandler outcomes", () => {
  it("ends the session when it no longer holds", async () => {
    await handler(provider(async () => ({ kind: "sessionEnded" }))).handle(
      getMessage,
    );
    expect(host.endSession).toHaveBeenCalledWith("r1");
  });

  it("answers an unknown type when the extension is unavailable", async () => {
    await handler(provider(async () => ({ kind: "unavailable" }))).handle(
      getMessage,
    );
    expect(host.reject).toHaveBeenCalledWith({ ...UNKNOWN, requestId: "r1" });
  });

  it("sends nothing when the connection closed during the read", async () => {
    await handler(
      provider(async () => {
        host.isOpen?.mockReturnValue(false);
        return { kind: "sessionEnded" };
      }),
    ).handle(getMessage);
    expect(host.endSession).not.toHaveBeenCalled();
    expect(host.send).not.toHaveBeenCalled();
  });

  it("logs and reports a failed read", async () => {
    const error = new Error("down");
    await handler(
      provider(async () => {
        throw error;
      }),
    ).handle(getMessage);
    expect(logCaughtError).toHaveBeenCalledWith(
      "PicaMobileUsageHandler",
      error,
    );
    expect(host.reportFailure).toHaveBeenCalledWith("r1", error);
  });

  it("does not report a failure to a closed connection", async () => {
    await handler(
      provider(async () => {
        host.isOpen?.mockReturnValue(false);
        throw new Error("down");
      }),
    ).handle(getMessage);
    expect(host.reportFailure).not.toHaveBeenCalled();
  });

  it("reports an oversized single-card reply as a failure", async () => {
    const account = {
      connectionId: "c1",
      provider: "claude_code",
      name: "x".repeat(PICA_MOBILE_MAXIMUM_USAGE_FRAME_LENGTH),
      plan: null,
      limit: null,
      groups: [],
    };
    await handler(
      provider(async () => ({
        kind: "ready",
        payload: { readAt: READ_AT, connectionId: "c1", accounts: [account] },
      })),
    ).handle(getMessage);
    expect(host.reportFailure).toHaveBeenCalledWith(
      "r1",
      new Error("The usage reply exceeds its frame limit."),
    );
    expect(host.send).not.toHaveBeenCalled();
  });
});
