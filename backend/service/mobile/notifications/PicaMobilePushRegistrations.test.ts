import { describe, expect, it, vi } from "vitest";

import { PicaMobilePushRegistrations } from "./PicaMobilePushRegistrations";

import type { PicaMobilePushRegistrationRepository } from "@/backend/database/repositories/mobile/PicaMobilePushRegistrationRepository";
import type { PicaMobileRegistrationRequest } from "./PicaMobilePushRegistrations";
import type { PicaMobilePushTokenVault } from "./PicaMobilePushTokenVault";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function requestFor(
  fields: Record<string, string>,
): PicaMobileRegistrationRequest {
  return stub<PicaMobileRegistrationRequest>(fields);
}

const registration = {
  deviceId: "device",
  accountId: "account",
  registeredAt: "2026-01-01T00:00:00.000Z",
};

function setup(): {
  service: PicaMobilePushRegistrations;
  bind: ReturnType<typeof vi.fn>;
  activate: ReturnType<typeof vi.fn>;
  removeOwn: ReturnType<typeof vi.fn>;
} {
  const bind = vi.fn(async () => ({ registration }));
  const activate = vi.fn(async () => undefined);
  const removeOwn = vi.fn(async () => undefined);
  const service = new PicaMobilePushRegistrations({
    repository: stub<PicaMobilePushRegistrationRepository>({
      bind,
      activate,
      removeOwn,
    }),
    vault: stub<PicaMobilePushTokenVault>({
      fingerprint: (token: string) => `fp:${token}`,
      encrypt: (deviceId: string, token: string) => `enc:${deviceId}:${token}`,
    }),
    instanceId: async () => "instance",
    replayTtlSeconds: 900,
    now: () => new Date("2026-02-03T04:05:06.000Z"),
  });

  return { service, bind, activate, removeOwn };
}

describe("PicaMobilePushRegistrations", () => {
  it("stores the protected token and answers with the registration", async () => {
    const { service, bind } = setup();
    const result = await service.register(
      requestFor({
        accountId: "account",
        sessionId: "session",
        deviceId: "device",
        token: "token",
        locale: "de",
        preview: "details",
      }),
    );

    expect(bind).toHaveBeenCalledWith(
      {
        deviceId: "device",
        accountId: "account",
        sessionId: "session",
        tokenFingerprint: "fp:token",
        tokenEncrypted: "enc:device:token",
        locale: "de",
        preview: "details",
        now: "2026-02-03T04:05:06.000Z",
      },
      10,
    );
    expect(result.payload).toEqual({
      deviceId: "device",
      instanceId: "instance",
      accountId: "account",
      registeredAt: registration.registeredAt,
      replayTtlSeconds: 900,
    });
  });

  it("starts delivery only when the answer is activated", async () => {
    const { service, activate } = setup();
    const result = await service.register(
      requestFor({
        accountId: "account",
        sessionId: "session",
        deviceId: "device",
        token: "token",
        locale: "en",
        preview: "hidden",
      }),
    );

    expect(activate).not.toHaveBeenCalled();
    await result.activate();
    expect(activate).toHaveBeenCalledWith(
      registration,
      "2026-02-03T04:05:06.000Z",
    );
  });

  it("removes only the own registration of a device", async () => {
    const { service, removeOwn } = setup();

    await service.unregister("account", "device");

    expect(removeOwn).toHaveBeenCalledWith(
      "device",
      "account",
      "2026-02-03T04:05:06.000Z",
    );
  });

  it("reads the real clock when none is given", async () => {
    const removeOwn = vi.fn(async () => undefined);
    const service = new PicaMobilePushRegistrations({
      repository: stub<PicaMobilePushRegistrationRepository>({ removeOwn }),
      vault: stub<PicaMobilePushTokenVault>({}),
      instanceId: async () => "instance",
      replayTtlSeconds: 60,
    });

    await service.unregister("a", "d");

    expect(removeOwn).toHaveBeenCalledWith(
      "d",
      "a",
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u),
    );
  });
});
