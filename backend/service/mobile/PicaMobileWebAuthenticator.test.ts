import { describe, expect, it, vi } from "vitest";

import { PicaMobileWebAuthenticator } from "./PicaMobileWebAuthenticator";

import type { PicaMobileAuthenticator } from "./PicaMobileAuthenticator";

const origin = { clientAddress: null, userAgent: null };

function inner(): PicaMobileAuthenticator {
  return {
    authenticate: vi.fn(async () => ({
      ok: false as const,
      reason: "invalidCredentials" as const,
    })),
    isSessionActive: vi.fn(async () => true),
  };
}

describe("PicaMobileWebAuthenticator", () => {
  it("resumes the session of the handshake cookie", async () => {
    const delegate = inner();
    const web = new PicaMobileWebAuthenticator(delegate, "cookie");

    await web.authenticate({ method: "session", token: "ignored" }, origin);

    expect(delegate.authenticate).toHaveBeenCalledWith(
      { method: "session", token: "cookie" },
      origin,
    );
  });

  it("refuses a password", async () => {
    const delegate = inner();
    const web = new PicaMobileWebAuthenticator(delegate, "cookie");

    await expect(
      web.authenticate(
        { method: "password", username: "a", password: "b" },
        origin,
      ),
    ).resolves.toEqual({ ok: false, reason: "invalidCredentials" });
    expect(delegate.authenticate).not.toHaveBeenCalled();
  });

  it("delegates the session check", async () => {
    const delegate = inner();

    await expect(
      new PicaMobileWebAuthenticator(delegate, "c").isSessionActive("x"),
    ).resolves.toBe(true);
    expect(delegate.isSessionActive).toHaveBeenCalledWith("x");
  });
});
