import { describe, expect, it, vi } from "vitest";

import { TooManyLoginAttemptsError } from "@/backend/auth/LoginThrottle";

import { PagesPicaMobileAuthenticator } from "./PicaMobileAuthenticator";

import type { AuthService } from "@/backend/auth/AuthService";
import type { User } from "@/definition/User";

function stub<T>(value: unknown): T {
  return value as T;
}

function user(overrides: Partial<User> = {}): User {
  return stub<User>({
    id: "u1",
    username: "ada",
    displayName: "Ada",
    mustChangePassword: false,
    ...overrides,
  });
}

const origin = { clientAddress: "10.0.0.1", userAgent: "agent" };
const password = {
  method: "password",
  username: "ada",
  password: "secret",
} as const;

function setup(auth: Record<string, unknown>): PagesPicaMobileAuthenticator {
  return new PagesPicaMobileAuthenticator(async () => stub<AuthService>(auth));
}

describe("PagesPicaMobileAuthenticator", () => {
  it("resumes a session", async () => {
    const authenticator = setup({ getAuthenticatedUser: async () => user() });

    await expect(
      authenticator.authenticate({ method: "session", token: "t" }, origin),
    ).resolves.toEqual({
      ok: true,
      user: { id: "u1", username: "ada", displayName: "Ada" },
      sessionToken: "t",
      isSessionIssued: false,
    });
  });

  it("refuses an unknown session and one that needs a new password", async () => {
    const missing = setup({ getAuthenticatedUser: async () => null });
    const bound = setup({
      getAuthenticatedUser: async () => user({ mustChangePassword: true }),
    });
    const credentials = { method: "session", token: "t" } as const;

    await expect(missing.authenticate(credentials, origin)).resolves.toEqual({
      ok: false,
      reason: "invalidCredentials",
    });
    await expect(bound.authenticate(credentials, origin)).resolves.toEqual({
      ok: false,
      reason: "passwordChangeRequired",
    });
  });

  it("accepts a password login and issues a session", async () => {
    const login = vi.fn(async () => ({ user: user(), sessionToken: "new" }));

    await expect(
      setup({ login }).authenticate(password, origin),
    ).resolves.toMatchObject({
      ok: true,
      sessionToken: "new",
      isSessionIssued: true,
    });
    expect(login).toHaveBeenCalledWith("ada", "secret", "agent", "10.0.0.1");
  });

  it("refuses wrong credentials", async () => {
    await expect(
      setup({ login: async () => null }).authenticate(password, origin),
    ).resolves.toEqual({ ok: false, reason: "invalidCredentials" });
  });

  it("ends the session of a login that must change its password", async () => {
    const logout = vi.fn(async () => undefined);
    const login = async (): Promise<{ user: User; sessionToken: string }> => ({
      user: user({ mustChangePassword: true }),
      sessionToken: "new",
    });

    await expect(
      setup({ login, logout }).authenticate(password, origin),
    ).resolves.toEqual({ ok: false, reason: "passwordChangeRequired" });
    expect(logout).toHaveBeenCalledWith("new");
  });

  it("reports a throttled login and rethrows other failures", async () => {
    const throttled = setup({
      login: async () => {
        throw new TooManyLoginAttemptsError(30);
      },
    });
    const broken = setup({
      login: async () => {
        throw new Error("down");
      },
    });

    await expect(throttled.authenticate(password, origin)).resolves.toEqual({
      ok: false,
      reason: "tooManyAttempts",
      retryAfterSeconds: 30,
    });
    await expect(broken.authenticate(password, origin)).rejects.toThrow("down");
  });

  it("tells whether a session is still active", async () => {
    const users = [user(), null, user({ mustChangePassword: true })];
    const results: boolean[] = [];

    for (const current of users) {
      results.push(
        await setup({
          getAuthenticatedUser: async () => current,
        }).isSessionActive("t"),
      );
    }

    expect(results).toEqual([true, false, false]);
  });
});
