import { generateKeyPairSync, verify } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { FcmAccessTokenProvider } from "./FcmAccessToken";
import { FCM_SCOPE, FCM_TOKEN_ENDPOINT } from "./FcmServiceAccount";

import type { FcmFetch } from "./FcmAccessToken";
import type { FcmServiceAccount } from "./FcmServiceAccount";

vi.mock("@/backend/logging/Logger", () => ({
  logEvent: vi.fn(),
  logCaughtError: vi.fn(),
}));

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const ACCOUNT: FcmServiceAccount = {
  projectId: "pages-push-1",
  clientEmail: "sender@pages-push-1.iam.gserviceaccount.com",
  privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};

function tokenResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function granted(lifetime: number = 3_600, token = "token-1"): Response {
  return tokenResponse({ access_token: token, expires_in: lifetime });
}

function clock(startMs = 1_700_000_000_000): {
  now: () => number;
  advance: (ms: number) => void;
} {
  let nowMs = startMs;

  return {
    now: () => nowMs,
    advance: (ms) => {
      nowMs += ms;
    },
  };
}

beforeEach(() => {
  vi.mocked(logEvent).mockClear();
  vi.mocked(logCaughtError).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FcmAccessTokenProvider", () => {
  it("signs an assertion and exchanges it at the fixed endpoint", async () => {
    const fetchDouble = vi.fn<FcmFetch>(async () => granted());
    const time = clock();
    const provider = new FcmAccessTokenProvider(ACCOUNT, {
      fetch: fetchDouble,
      now: time.now,
    });

    await expect(provider.read()).resolves.toBe("token-1");

    const [url, init] = fetchDouble.mock.calls[0] ?? [];
    const form = new URLSearchParams(String(init?.body));
    const [header, claims, signature] = String(form.get("assertion")).split(
      ".",
    );

    expect(url).toBe(FCM_TOKEN_ENDPOINT);
    expect(init?.redirect).toBe("error");
    expect(form.get("grant_type")).toBe(
      "urn:ietf:params:oauth:grant-type:jwt-bearer",
    );
    expect(
      JSON.parse(Buffer.from(claims ?? "", "base64url").toString()),
    ).toEqual({
      aud: FCM_TOKEN_ENDPOINT,
      exp: 1_700_003_600,
      iat: 1_700_000_000,
      iss: ACCOUNT.clientEmail,
      scope: FCM_SCOPE,
    });
    expect(
      verify(
        "RSA-SHA256",
        Buffer.from(`${header}.${claims}`),
        publicKey,
        Buffer.from(signature ?? "", "base64url"),
      ),
    ).toBe(true);
  });

  it("caches the token until shortly before it expires", async () => {
    const fetchDouble = vi
      .fn<FcmFetch>()
      .mockResolvedValueOnce(granted(3_600, "first"))
      .mockResolvedValueOnce(granted(3_600, "second"));
    const time = clock();
    const provider = new FcmAccessTokenProvider(ACCOUNT, {
      fetch: fetchDouble,
      now: time.now,
    });

    await expect(provider.read()).resolves.toBe("first");
    time.advance(3_299_999);
    await expect(provider.read()).resolves.toBe("first");
    expect(fetchDouble).toHaveBeenCalledTimes(1);
    time.advance(1);
    await expect(provider.read()).resolves.toBe("second");
  });

  it("keeps a short-lived token for half of its life at least", async () => {
    const fetchDouble = vi
      .fn<FcmFetch>()
      .mockResolvedValueOnce(granted(10, "short"))
      .mockResolvedValueOnce(granted(10, "next"));
    const time = clock();
    const provider = new FcmAccessTokenProvider(ACCOUNT, {
      fetch: fetchDouble,
      now: time.now,
    });

    await provider.read();
    time.advance(29_999);
    await expect(provider.read()).resolves.toBe("short");
    time.advance(1);
    await expect(provider.read()).resolves.toBe("next");
  });
});

describe("FcmAccessTokenProvider part 2", () => {
  it("limits a very long lifetime to one hour", async () => {
    const fetchDouble = vi
      .fn<FcmFetch>()
      .mockResolvedValueOnce(granted(999_999, "long"))
      .mockResolvedValueOnce(granted(3_600, "next"));
    const time = clock();
    const provider = new FcmAccessTokenProvider(ACCOUNT, {
      fetch: fetchDouble,
      now: time.now,
    });

    await provider.read();
    time.advance(3_300_000);
    await expect(provider.read()).resolves.toBe("next");
  });

  it("shares one refresh between concurrent readers", async () => {
    const fetchDouble = vi.fn<FcmFetch>(async () => granted());
    const provider = new FcmAccessTokenProvider(ACCOUNT, {
      fetch: fetchDouble,
      now: clock().now,
    });

    await expect(
      Promise.all([provider.read(), provider.read()]),
    ).resolves.toEqual(["token-1", "token-1"]);
    expect(fetchDouble).toHaveBeenCalledTimes(1);
  });

  it("asks again after the token is invalidated", async () => {
    const fetchDouble = vi
      .fn<FcmFetch>()
      .mockResolvedValueOnce(granted(3_600, "first"))
      .mockResolvedValueOnce(granted(3_600, "second"));
    const provider = new FcmAccessTokenProvider(ACCOUNT, {
      fetch: fetchDouble,
      now: clock().now,
    });

    await provider.read();
    provider.invalidate();
    await expect(provider.read()).resolves.toBe("second");
  });
});

describe("FcmAccessTokenProvider part 3", () => {
  it("returns null and logs the status when Google refuses", async () => {
    const provider = new FcmAccessTokenProvider(ACCOUNT, {
      fetch: async () => new Response("denied", { status: 400 }),
      now: clock().now,
    });

    await expect(provider.read()).resolves.toBeNull();
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { reason: "token_request_failed", statusCode: 400 },
      }),
    );
  });

  it("copes with a refusal without a body and with one that cannot be discarded", async () => {
    const provider = new FcmAccessTokenProvider(ACCOUNT, {
      fetch: async () => new Response(null, { status: 503 }),
      now: clock().now,
    });

    await expect(provider.read()).resolves.toBeNull();

    const stuck = {
      ok: false,
      status: 500,
      body: {
        cancel: async () => {
          throw new Error("cancel failed");
        },
      },
    } as unknown as Response;
    const failing = new FcmAccessTokenProvider(ACCOUNT, {
      fetch: async () => stuck,
      now: clock().now,
    });

    await expect(failing.read()).resolves.toBeNull();
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });

  it("returns null without a status when the request fails", async () => {
    const provider = new FcmAccessTokenProvider(ACCOUNT, {
      fetch: async () => {
        throw new Error("offline");
      },
      now: clock().now,
    });

    await expect(provider.read()).resolves.toBeNull();
    expect(logCaughtError).toHaveBeenCalledTimes(1);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { reason: "token_request_failed" } }),
    );
  });
});

describe("FcmAccessTokenProvider part 4", () => {
  it("refuses answers that are no usable token", async () => {
    const bad: Response[] = [
      new Response("not json"),
      tokenResponse(null),
      tokenResponse([]),
      tokenResponse({ access_token: 5, expires_in: 60 }),
      tokenResponse({ access_token: "a".repeat(4_097), expires_in: 60 }),
      tokenResponse({ access_token: "bad token\n", expires_in: 60 }),
      tokenResponse({ access_token: "ok", expires_in: "60" }),
      {
        ok: true,
        status: 200,
        json: async () => ({ access_token: "ok", expires_in: Infinity }),
      } as unknown as Response,
    ];

    for (const response of bad) {
      const provider = new FcmAccessTokenProvider(ACCOUNT, {
        fetch: async () => response,
        now: clock().now,
      });

      await expect(provider.read()).resolves.toBeNull();
    }
  });

  it("logs the same failure once per minute only", async () => {
    const time = clock();
    const provider = new FcmAccessTokenProvider(ACCOUNT, {
      fetch: async () => new Response("x", { status: 500 }),
      now: time.now,
    });

    await provider.read();
    await provider.read();
    expect(logEvent).toHaveBeenCalledTimes(1);
    time.advance(60_000);
    await provider.read();
    expect(logEvent).toHaveBeenCalledTimes(2);
  });

  it("uses the global fetch and the real clock by default", async () => {
    const globalFetch = vi.fn(async () => granted(3_600, "global"));

    vi.stubGlobal("fetch", globalFetch);

    await expect(new FcmAccessTokenProvider(ACCOUNT).read()).resolves.toBe(
      "global",
    );
    expect(globalFetch).toHaveBeenCalledTimes(1);
  });
});
