import { describe, expect, it, vi } from "vitest";

import {
  PagesPicaMobileNotifications,
  type PicaMobileNotificationServices,
} from "./PagesPicaMobileNotifications";

import type { PicaMobileSessionIdentity } from "../PicaMobileDashboardProvider";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const session: PicaMobileSessionIdentity = {
  userId: "user",
  sessionToken: "token",
};
const input = {
  deviceId: "device-0123456789ab",
  token: "fcm",
  locale: "en",
  preview: "details",
} as const;

interface Setup {
  readonly provider: PagesPicaMobileNotifications;
  readonly notifications: Record<string, ReturnType<typeof vi.fn>>;
  readonly sessionId: ReturnType<typeof vi.fn>;
}

function accountOf(
  user: { isActive: boolean; mustChangePassword: boolean } | null | undefined,
): unknown {
  if (user === null) {
    return null;
  }

  return { id: "user", isActive: true, mustChangePassword: false, ...user };
}

function setup(
  options: {
    user?: { isActive: boolean; mustChangePassword: boolean } | null;
    pushAvailable?: boolean;
    sessionId?: string | null;
  } = {},
): Setup {
  const user = accountOf(options.user);
  const notifications = {
    isPushAvailable: vi.fn(() => options.pushAvailable ?? true),
    register: vi.fn(async () => ({
      payload: { deviceId: "d" },
      activate: async (): Promise<void> => undefined,
    })),
    unregister: vi.fn(async () => undefined),
    readEvent: vi.fn(async () => ({ eventId: "e", access: "gone" })),
    readSettings: vi.fn(async () => ({ accountId: "user" })),
    changeSettings: vi.fn(async () => ({ kind: "pushUnavailable" })),
  };
  const sessionId = vi.fn(async () =>
    options.sessionId === undefined ? "session-1" : options.sessionId,
  );
  const services = stub<PicaMobileNotificationServices>({
    authService: { getAuthenticatedUser: async () => user },
    sessionService: { findSessionId: sessionId },
    picaMobileNotifications: notifications,
  });

  return {
    provider: new PagesPicaMobileNotifications(async () => services),
    notifications,
    sessionId,
  };
}

const ended = { user: null } as const;

describe("PagesPicaMobileNotifications", () => {
  it("reports whether push is available", async () => {
    expect(await setup().provider.isPushAvailable()).toBe(true);
    expect(
      await setup({ pushAvailable: false }).provider.isPushAvailable(),
    ).toBe(false);
  });

  it("registers a device for the account and session", async () => {
    const { provider, notifications } = setup();
    const outcome = await provider.register(session, input);

    expect(outcome.kind).toBe("registered");
    expect(notifications.register).toHaveBeenCalledWith({
      accountId: "user",
      sessionId: "session-1",
      ...input,
    });
  });

  it("refuses a registration without a session, push or session id", async () => {
    expect(await setup(ended).provider.register(session, input)).toEqual({
      kind: "sessionEnded",
    });
    expect(
      await setup({ pushAvailable: false }).provider.register(session, input),
    ).toEqual({ kind: "pushUnavailable" });
    const { provider, notifications } = setup({ sessionId: null });
    expect(await provider.register(session, input)).toEqual({
      kind: "sessionEnded",
    });
    expect(notifications.register).not.toHaveBeenCalled();
  });

  it("unregisters a device of the current account", async () => {
    const { provider, notifications } = setup();

    expect(await provider.unregister(session, "device")).toEqual({
      kind: "done",
    });
    expect(notifications.unregister).toHaveBeenCalledWith("user", "device");
    expect(await setup(ended).provider.unregister(session, "d")).toEqual({
      kind: "sessionEnded",
    });
  });

  it("reads an event", async () => {
    expect(await setup().provider.readEvent(session, "e")).toEqual({
      kind: "ready",
      payload: { eventId: "e", access: "gone" },
    });
    expect(await setup(ended).provider.readEvent(session, "e")).toEqual({
      kind: "sessionEnded",
    });
  });

  it("reads the settings", async () => {
    expect(await setup().provider.readSettings(session)).toEqual({
      kind: "ready",
      payload: { accountId: "user" },
    });
    expect(await setup(ended).provider.readSettings(session)).toEqual({
      kind: "sessionEnded",
    });
  });

  it("changes the settings", async () => {
    const { provider, notifications } = setup();

    expect(await provider.changeSettings(session, { chats: true })).toEqual({
      kind: "pushUnavailable",
    });
    expect(notifications.changeSettings).toHaveBeenCalledWith("user", {
      chats: true,
    });
    expect(await setup(ended).provider.changeSettings(session, {})).toEqual({
      kind: "sessionEnded",
    });
  });
});
