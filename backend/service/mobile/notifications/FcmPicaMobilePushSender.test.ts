import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import {
  createFcmPicaMobilePushSender,
  FcmPicaMobilePushSender,
} from "./FcmPicaMobilePushSender";
import { readFcmServiceAccount } from "./FcmServiceAccount";

import type * as ServiceAccountModule from "./FcmServiceAccount";
import type { FcmFetch } from "./FcmAccessToken";
import type { FcmServiceAccount } from "./FcmServiceAccount";
import type { PicaMobilePushMessage } from "./PicaMobilePushSender";

vi.mock("@/backend/logging/Logger", () => ({
  logEvent: vi.fn(),
  logCaughtError: vi.fn(),
}));
vi.mock("./FcmServiceAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof ServiceAccountModule>()),
  readFcmServiceAccount: vi.fn(),
}));

const ACCOUNT: FcmServiceAccount = {
  projectId: "pages-push-1",
  clientEmail: "sender@pages-push-1.iam.gserviceaccount.com",
  privateKey: "unused",
};
const ENDPOINT =
  "https://fcm.googleapis.com/v1/projects/pages-push-1/messages:send";

const MESSAGE: PicaMobilePushMessage = {
  token: "device-token",
  title: "Title",
  body: "Body",
  data: { tag: "t", pica_v: "1" },
  channelId: "pica-plan-results",
  tag: "t",
  ttlSeconds: 900,
};

function fcmReply(
  status: number,
  body: unknown = "",
  headers: Record<string, string> = {},
): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers,
  });
}

function tokenSource(...values: (string | null)[]): {
  read: Mock<() => Promise<string | null>>;
  invalidate: Mock<() => void>;
} {
  const read = vi.fn<() => Promise<string | null>>();

  for (const value of values) {
    read.mockResolvedValueOnce(value);
  }
  read.mockResolvedValue(values.at(-1) ?? "access");

  return { read, invalidate: vi.fn<() => void>() };
}

function senderFor(
  fetchDouble: FcmFetch,
  tokens = tokenSource("access"),
  now: () => number = () => 1_000_000,
): FcmPicaMobilePushSender {
  return new FcmPicaMobilePushSender(ACCOUNT, {
    fetch: fetchDouble,
    tokens,
    now,
  });
}

async function outcomeFor(
  response: Response,
  message: PicaMobilePushMessage = MESSAGE,
  now?: () => number,
): Promise<unknown> {
  return senderFor(async () => response, tokenSource("access"), now).send(
    message,
  );
}

beforeEach(() => {
  vi.mocked(logEvent).mockClear();
  vi.mocked(logCaughtError).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FcmPicaMobilePushSender readiness", () => {
  it("is ready only while an access token exists", async () => {
    const fetchDouble = vi.fn<FcmFetch>();

    await expect(
      senderFor(fetchDouble, tokenSource("access")).ready(),
    ).resolves.toBe(true);
    await expect(
      senderFor(fetchDouble, tokenSource(null)).ready(),
    ).resolves.toBe(false);
  });
});

describe("FcmPicaMobilePushSender request", () => {
  it("posts one private high-priority message with the bearer token", async () => {
    const fetchDouble = vi.fn<FcmFetch>(async () => fcmReply(200, {}));

    await expect(senderFor(fetchDouble).send(MESSAGE)).resolves.toEqual({
      kind: "sent",
    });

    const [url, init] = fetchDouble.mock.calls[0] ?? [];

    expect(url).toBe(ENDPOINT);
    expect(init?.redirect).toBe("error");
    expect(init?.headers).toEqual({
      Authorization: "Bearer access",
      "Content-Type": "application/json; charset=utf-8",
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      message: {
        token: "device-token",
        data: MESSAGE.data,
        notification: { title: "Title", body: "Body" },
        android: {
          priority: "HIGH",
          ttl: "900s",
          notification: {
            channel_id: "pica-plan-results",
            tag: "t",
            visibility: "PRIVATE",
          },
        },
      },
    });
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("limits the time to live to four weeks", async () => {
    const fetchDouble = vi.fn<FcmFetch>(async () => fcmReply(200));

    await senderFor(fetchDouble).send({ ...MESSAGE, ttlSeconds: 99_999_999 });

    expect(
      JSON.parse(String(fetchDouble.mock.calls[0]?.[1]?.body)).message.android
        .ttl,
    ).toBe("2419200s");
  });

  it("rejects an invalid message without a network call", async () => {
    const fetchDouble = vi.fn<FcmFetch>();
    const sender = senderFor(fetchDouble);
    const invalid: PicaMobilePushMessage[] = [
      { ...MESSAGE, token: "" },
      { ...MESSAGE, ttlSeconds: 0 },
      { ...MESSAGE, ttlSeconds: 1.5 },
      { ...MESSAGE, data: { count: 5 as unknown as string } },
      { ...MESSAGE, body: "x".repeat(4_000) },
    ];

    for (const message of invalid) {
      await expect(sender.send(message)).resolves.toEqual({ kind: "rejected" });
    }
    expect(fetchDouble).not.toHaveBeenCalled();
    // The throttle keeps the two kinds of local problem to one line each.
    expect(logEvent).toHaveBeenCalledTimes(2);
  });

  it("is unavailable without an access token", async () => {
    const fetchDouble = vi.fn<FcmFetch>();

    await expect(
      senderFor(fetchDouble, tokenSource(null)).send(MESSAGE),
    ).resolves.toEqual({ kind: "unavailable" });
    expect(fetchDouble).not.toHaveBeenCalled();
  });
});

describe("FcmPicaMobilePushSender request continued", () => {
  it("repeats once with a fresh token after a 401", async () => {
    const fetchDouble = vi
      .fn<FcmFetch>()
      .mockResolvedValueOnce(fcmReply(401))
      .mockResolvedValueOnce(fcmReply(200));
    const tokens = tokenSource("old", "new");

    await expect(senderFor(fetchDouble, tokens).send(MESSAGE)).resolves.toEqual(
      { kind: "sent" },
    );
    expect(tokens.invalidate).toHaveBeenCalledTimes(1);
    expect(fetchDouble.mock.calls[1]?.[1]?.headers).toMatchObject({
      Authorization: "Bearer new",
    });
  });

  it("is unavailable when no fresh token follows a 401, or the second try fails", async () => {
    await expect(
      senderFor(async () => fcmReply(401), tokenSource("old", null)).send(
        MESSAGE,
      ),
    ).resolves.toEqual({ kind: "unavailable" });
    await expect(
      senderFor(async () => fcmReply(401), tokenSource("old", "new")).send(
        MESSAGE,
      ),
    ).resolves.toEqual({ kind: "unavailable" });
  });

  it("treats a network error as a retry and logs it once", async () => {
    const sender = senderFor(async () => {
      throw new Error("offline");
    });

    await expect(sender.send(MESSAGE)).resolves.toEqual({ kind: "retry" });
    await expect(sender.send(MESSAGE)).resolves.toEqual({ kind: "retry" });
    expect(logCaughtError).toHaveBeenCalledTimes(2);
    expect(logEvent).toHaveBeenCalledTimes(1);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { reason: "request_failed" } }),
    );
  });
});

describe("FcmPicaMobilePushSender classification", () => {
  it("treats 403 as a rejection only for a sender mismatch", async () => {
    const mismatch = {
      error: {
        details: [
          {
            "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
            errorCode: "SENDER_ID_MISMATCH",
          },
        ],
      },
    };

    await expect(outcomeFor(fcmReply(403, mismatch))).resolves.toEqual({
      kind: "rejected",
    });
    await expect(outcomeFor(fcmReply(403, {}))).resolves.toEqual({
      kind: "unavailable",
    });
  });

  it("calls a token invalid for UNREGISTERED or a bad message.token field", async () => {
    const unregistered = {
      error: {
        status: "NOT_FOUND",
        details: [
          {
            "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
            errorCode: "UNREGISTERED",
          },
        ],
      },
    };
    const badToken = {
      error: {
        status: "INVALID_ARGUMENT",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.BadRequest",
            fieldViolations: [{ field: "message.token" }],
          },
        ],
      },
    };

    await expect(outcomeFor(fcmReply(404, unregistered))).resolves.toEqual({
      kind: "invalidToken",
    });
    await expect(outcomeFor(fcmReply(400, badToken))).resolves.toEqual({
      kind: "invalidToken",
    });
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: {
          code: "UNREGISTERED",
          reason: "invalidToken",
          statusCode: 404,
        },
      }),
    );
  });

  it("rejects other 4xx answers and keeps the token", async () => {
    await expect(outcomeFor(fcmReply(404, {}))).resolves.toEqual({
      kind: "rejected",
    });
    await expect(outcomeFor(fcmReply(400, {}))).resolves.toEqual({
      kind: "rejected",
    });
    await expect(outcomeFor(fcmReply(302))).resolves.toEqual({
      kind: "rejected",
    });
  });
});

describe("FcmPicaMobilePushSender classification continued", () => {
  it("ignores details that do not name the token", async () => {
    const bodies = [
      "not json",
      "[]",
      { error: "text" },
      { error: { details: "none", status: "bad status" } },
      { error: { details: [null, "x", {}, { "@type": 5 }] } },
      {
        error: {
          details: [
            {
              "@type": "google.firebase.fcm.v1.FcmError",
              errorCode: "lower",
            },
            { "@type": "google.rpc.BadRequest" },
            { "@type": "google.rpc.BadRequest", fieldViolations: "x" },
            {
              "@type": "google.rpc.BadRequest",
              fieldViolations: [null, { field: 5 }, { field: "message.data" }],
            },
          ],
        },
      },
    ];

    for (const body of bodies) {
      await expect(outcomeFor(fcmReply(400, body))).resolves.toEqual({
        kind: "rejected",
      });
    }
  });

  it("keeps the status code when the body cannot be read", async () => {
    const unreadable = {
      status: 429,
      headers: new Headers(),
      text: async () => {
        throw new Error("broken body");
      },
    } as unknown as Response;

    await expect(outcomeFor(unreadable)).resolves.toEqual({ kind: "retry" });
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });
});

describe("FcmPicaMobilePushSender classification part 2", () => {
  it("asks for a retry with the wait FCM named", async () => {
    const now = (): number => Date.parse("2026-01-01T00:00:00Z");
    const retry = (header?: string): Promise<unknown> =>
      outcomeFor(
        fcmReply(
          503,
          "",
          header === undefined ? {} : { "retry-after": header },
        ),
        MESSAGE,
        now,
      );

    await expect(retry("30")).resolves.toEqual({
      kind: "retry",
      retryAfterSeconds: 30,
    });
    await expect(retry("999999")).resolves.toEqual({
      kind: "retry",
      retryAfterSeconds: 3_600,
    });
    await expect(retry("Thu, 01 Jan 2026 00:01:00 GMT")).resolves.toEqual({
      kind: "retry",
      retryAfterSeconds: 60,
    });
    await expect(retry("Wed, 31 Dec 2025 23:00:00 GMT")).resolves.toEqual({
      kind: "retry",
    });
    await expect(retry("soon")).resolves.toEqual({ kind: "retry" });
    await expect(retry("0")).resolves.toEqual({ kind: "retry" });
    await expect(retry()).resolves.toEqual({ kind: "retry" });
  });

  it("logs the same failure once per minute", async () => {
    let nowMs = 0;
    const sender = senderFor(
      async () => fcmReply(500),
      tokenSource("access"),
      () => nowMs,
    );

    await sender.send(MESSAGE);
    await sender.send(MESSAGE);
    expect(logEvent).toHaveBeenCalledTimes(1);
    nowMs = 60_000;
    await sender.send(MESSAGE);
    expect(logEvent).toHaveBeenCalledTimes(2);
    expect(logEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        metadata: { code: null, reason: "retry", statusCode: 500 },
      }),
    );
  });

  it("falls back to the RPC status as the logged code", async () => {
    await outcomeFor(fcmReply(400, { error: { status: "INVALID_ARGUMENT" } }));

    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: {
          code: "INVALID_ARGUMENT",
          reason: "rejected",
          statusCode: 400,
        },
      }),
    );
  });
});

describe("FcmPicaMobilePushSender defaults", () => {
  it("fetches its own access token through the global fetch", async () => {
    const globalFetch = vi.fn(async (url: string) =>
      url.endsWith("/token")
        ? new Response(
            JSON.stringify({ access_token: "global-token", expires_in: 3_600 }),
          )
        : fcmReply(200),
    );
    const { generateKeyPairSync } = await import("node:crypto");
    const pem = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString();

    vi.stubGlobal("fetch", globalFetch);

    const sender = new FcmPicaMobilePushSender({ ...ACCOUNT, privateKey: pem });

    await expect(sender.ready()).resolves.toBe(true);
    await expect(sender.send(MESSAGE)).resolves.toEqual({ kind: "sent" });
    expect(globalFetch.mock.calls[1]?.[0]).toBe(ENDPOINT);
  });
});

describe("createFcmPicaMobilePushSender", () => {
  it("creates a sender for a usable key file", () => {
    vi.mocked(readFcmServiceAccount).mockReturnValueOnce(ACCOUNT);

    expect(createFcmPicaMobilePushSender("/key.json")).toBeInstanceOf(
      FcmPicaMobilePushSender,
    );
  });

  it("returns null when the key file is unusable", () => {
    vi.mocked(readFcmServiceAccount).mockReturnValueOnce(null);

    expect(createFcmPicaMobilePushSender("/key.json")).toBeNull();
  });
});
