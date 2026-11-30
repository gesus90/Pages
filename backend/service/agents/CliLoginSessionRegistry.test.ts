import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CliLoginSessionRegistry } from "./CliLoginSessionRegistry";

import type { CliLoginSession } from "./CliLoginSessionRegistry";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));

function session(
  id: string,
  overrides: Partial<CliLoginSession> = {},
): CliLoginSession {
  return {
    id,
    ownerId: "owner",
    provider: "claude_code",
    expiresAt: "2026-01-01T00:00:00.000Z",
    release: vi.fn(),
    controller: new AbortController(),
    state: "starting",
    process: null,
    task: null,
    expiry: null,
    ...overrides,
  } as unknown as CliLoginSession;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("CliLoginSessionRegistry", () => {
  it("adds, finds and lists active sessions", () => {
    const registry = new CliLoginSessionRegistry();
    const one = session("1");
    registry.add(one);
    registry.add(session("2", { state: "succeeded" }));
    expect(registry.get("1")).toBe(one);
    expect(registry.get("none")).toBeNull();
    expect(registry.active()).toEqual([one]);
  });

  it("limits the active logins to three", () => {
    const registry = new CliLoginSessionRegistry();
    ["1", "2", "3"].forEach((id) => registry.add(session(id)));
    expect(() => registry.add(session("4"))).toThrow();
  });

  it("describes a login for its owner and for others", () => {
    const registry = new CliLoginSessionRegistry();
    expect(registry.view("x", "owner")).toBeNull();
    registry.add(
      session("1", {
        state: "awaiting_user",
        verificationUrl: "https://v",
        userCode: "CODE",
      }),
    );
    registry.add(
      session("2", {
        state: "awaiting_user",
        loopbackCallback: {} as unknown as never,
      }),
    );
    expect(registry.view("1", "owner")).not.toHaveProperty("userCode");
    expect(registry.view("1", "owner", true)).toMatchObject({
      userCode: "CODE",
      verificationUrl: "https://v",
      isOwnLogin: true,
    });
    expect(registry.view("1", "owner", true)).not.toHaveProperty(
      "canSubmitRedirect",
    );
    expect(registry.view("2", "owner", true)).toMatchObject({
      canSubmitRedirect: true,
    });
    expect(registry.view("1", "other", true)).toMatchObject({
      isOwnLogin: false,
    });
    expect(registry.view("1", "other", true)).not.toHaveProperty("userCode");
  });

  it("does not show the challenge of a login that is not waiting", () => {
    const registry = new CliLoginSessionRegistry();
    registry.add(session("1", { state: "verifying" }));
    expect(registry.view("1", "owner", true)).not.toHaveProperty("userCode");
  });
});

describe("CliLoginSessionRegistry (more)", () => {
  it("finishes a session, drops its challenge and forgets it after retention", () => {
    const registry = new CliLoginSessionRegistry();
    const expiry = setTimeout(() => {}, 1000);
    const current = session("1", {
      state: "awaiting_user",
      userCode: "C",
      verificationUrl: "u",
      expiry,
    });
    registry.add(current);
    registry.finish(current, "failed", "cli_check_failed");
    expect(current.state).toBe("failed");
    expect(current.errorCode).toBe("cli_check_failed");
    expect(current.userCode).toBeUndefined();
    expect(current.expiry).toBeNull();
    expect(current.release).toHaveBeenCalledTimes(1);
    registry.finish(current, "cancelled");
    expect(current.release).toHaveBeenCalledTimes(1);
    expect(registry.get("1")).toBe(current);
    vi.advanceTimersByTime(300_000);
    expect(registry.get("1")).toBeNull();
  });

  it("finishes a session without an expiry timer", () => {
    const registry = new CliLoginSessionRegistry();
    const current = session("1");
    registry.add(current);
    registry.finish(current, "succeeded");
    expect(current.state).toBe("succeeded");
  });

  it("replaces a retained session with the same ID and clears everything", () => {
    const registry = new CliLoginSessionRegistry();
    const first = session("1");
    registry.add(first);
    registry.finish(first, "succeeded");
    registry.add(session("1"));
    registry.add(session("2"));
    registry.clear();
    expect(registry.get("1")).toBeNull();
    expect(registry.get("2")).toBeNull();
    registry.forget("unknown");
  });
});
