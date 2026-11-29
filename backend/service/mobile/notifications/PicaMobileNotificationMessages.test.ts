import { describe, expect, it } from "vitest";

import {
  encodePicaMobileNotificationEvent,
  encodePicaMobileNotificationRegistered,
  encodePicaMobileNotificationSettings,
  encodePicaMobileNotificationUnregistered,
  parsePicaMobileNotificationPayload,
} from "./PicaMobileNotificationMessages";

import type { PicaMobileNotificationParseResult } from "./PicaMobileNotificationMessages";

/** A controlled double standing in for a payload the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const DEVICE = "device-0123456789ab";

function register(
  overrides: Record<string, unknown> = {},
): PicaMobileNotificationParseResult | null {
  return parsePicaMobileNotificationPayload("notification_register", "req", {
    deviceId: DEVICE,
    platform: "android",
    provider: "fcm",
    token: "token",
    ...overrides,
  });
}

function rejectionMessage(
  result: PicaMobileNotificationParseResult | null,
): string {
  return result !== null && !result.ok ? result.rejection.message : "";
}

describe("parsePicaMobileNotificationPayload", () => {
  it("accepts a registration and defaults language and preview", () => {
    expect(register()).toEqual({
      ok: true,
      message: {
        type: "notification_register",
        requestId: "req",
        payload: {
          deviceId: DEVICE,
          token: "token",
          locale: "de",
          preview: "hidden",
        },
      },
    });
    expect(register({ locale: "en", preview: "details" })).toMatchObject({
      ok: true,
      message: { payload: { locale: "en", preview: "details" } },
    });
  });

  it("rejects each invalid part of a registration", () => {
    expect(rejectionMessage(register({ deviceId: "short" }))).toContain(
      "deviceId",
    );
    expect(rejectionMessage(register({ platform: "ios" }))).toContain(
      "platform",
    );
    expect(rejectionMessage(register({ provider: "apns" }))).toContain(
      "provider",
    );
    expect(rejectionMessage(register({ token: "a b" }))).toContain("token");
    expect(rejectionMessage(register({ preview: "all" }))).toContain("preview");
    expect(register({ token: "" })).toMatchObject({
      ok: false,
      rejection: { code: "invalid_message", requestId: "req" },
    });
  });

  it("parses unregister and event requests", () => {
    expect(
      parsePicaMobileNotificationPayload("notification_unregister", "r", {
        deviceId: DEVICE,
      }),
    ).toMatchObject({ ok: true, message: { type: "notification_unregister" } });
    expect(
      rejectionMessage(
        parsePicaMobileNotificationPayload("notification_unregister", "r", {}),
      ),
    ).toContain("notification_unregister");
    expect(
      parsePicaMobileNotificationPayload("notification_event_get", "r", {
        eventId: DEVICE,
      }),
    ).toMatchObject({ ok: true, message: { type: "notification_event_get" } });
    expect(
      rejectionMessage(
        parsePicaMobileNotificationPayload("notification_event_get", "r", {}),
      ),
    ).toContain("notification_event_get");
  });

  it("parses settings requests", () => {
    expect(
      parsePicaMobileNotificationPayload("notification_settings_get", "r", {
        ignored: 1,
      }),
    ).toEqual({
      ok: true,
      message: {
        type: "notification_settings_get",
        requestId: "r",
        payload: {},
      },
    });
    expect(
      parsePicaMobileNotificationPayload("notification_settings_set", "r", {
        chats: false,
      }),
    ).toMatchObject({
      ok: true,
      message: { type: "notification_settings_set", payload: { chats: false } },
    });
    expect(
      rejectionMessage(
        parsePicaMobileNotificationPayload("notification_settings_set", "r", {
          chats: "no",
        }),
      ),
    ).toContain("true or false");
  });

  it("does not know other types", () => {
    expect(parsePicaMobileNotificationPayload("ping", "r", {})).toBeNull();
  });
});

describe("notification frames", () => {
  it("encodes every answer with the protocol version", () => {
    const frames = [
      encodePicaMobileNotificationRegistered("r", stub({ deviceId: DEVICE })),
      encodePicaMobileNotificationUnregistered("r", { deviceId: DEVICE }),
      encodePicaMobileNotificationEvent("r", { eventId: "e", access: "gone" }),
      encodePicaMobileNotificationSettings("r", stub({ accountId: "a" })),
    ].map((frame) => JSON.parse(frame) as Record<string, unknown>);

    expect(frames.map((frame) => frame.type)).toEqual([
      "notification_registered",
      "notification_unregistered",
      "notification_event",
      "notification_settings",
    ]);
    for (const frame of frames) {
      expect(frame).toMatchObject({ requestId: "r", version: 1 });
    }
  });
});
