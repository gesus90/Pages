import { beforeEach, describe, expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";

import {
  PICA_MOBILE_FCM_FILE_VARIABLE,
  PICA_MOBILE_REPLAY_TTL_VARIABLE,
  readPicaMobileNotificationSettings,
} from "./PicaMobileNotificationSettings";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));

const EMPTY_CONFIG = {
  picaMobileFcmServiceAccountFile: undefined,
  picaMobileReplayTtlSeconds: undefined,
};

beforeEach(() => {
  vi.mocked(logEvent).mockClear();
});

describe("readPicaMobileNotificationSettings", () => {
  it("falls back to no key file and the default replay time", () => {
    expect(readPicaMobileNotificationSettings(EMPTY_CONFIG, {})).toEqual({
      fcmServiceAccountFile: null,
      replayTtlSeconds: 900,
    });
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("uses the values of the configuration file", () => {
    expect(
      readPicaMobileNotificationSettings(
        {
          picaMobileFcmServiceAccountFile: "/etc/key.json",
          picaMobileReplayTtlSeconds: 120,
        },
        {
          [PICA_MOBILE_FCM_FILE_VARIABLE]: "  ",
          [PICA_MOBILE_REPLAY_TTL_VARIABLE]: "",
        },
      ),
    ).toEqual({
      fcmServiceAccountFile: "/etc/key.json",
      replayTtlSeconds: 120,
    });
  });

  it("lets the environment win and normalizes the absolute path", () => {
    expect(
      readPicaMobileNotificationSettings(
        {
          picaMobileFcmServiceAccountFile: "/etc/key.json",
          picaMobileReplayTtlSeconds: 120,
        },
        {
          [PICA_MOBILE_FCM_FILE_VARIABLE]: " /srv/a/../key.json ",
          [PICA_MOBILE_REPLAY_TTL_VARIABLE]: "300",
        },
      ),
    ).toEqual({
      fcmServiceAccountFile: "/srv/key.json",
      replayTtlSeconds: 300,
    });
  });

  it("reports a relative path and keeps the configured file", () => {
    const settings = readPicaMobileNotificationSettings(
      { ...EMPTY_CONFIG, picaMobileFcmServiceAccountFile: "/etc/key.json" },
      { [PICA_MOBILE_FCM_FILE_VARIABLE]: "key.json" },
    );

    expect(settings.fcmServiceAccountFile).toBe("/etc/key.json");
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { reason: "relative_path" } }),
    );
  });

  it("reports a relative path and keeps no file without a configured one", () => {
    expect(
      readPicaMobileNotificationSettings(EMPTY_CONFIG, {
        [PICA_MOBILE_FCM_FILE_VARIABLE]: "key.json",
      }).fcmServiceAccountFile,
    ).toBeNull();
  });

  it("reports a replay time that is out of range or not whole", () => {
    for (const text of ["59", "3601", "1.5", "abc"]) {
      vi.mocked(logEvent).mockClear();

      expect(
        readPicaMobileNotificationSettings(
          { ...EMPTY_CONFIG, picaMobileReplayTtlSeconds: 200 },
          { [PICA_MOBILE_REPLAY_TTL_VARIABLE]: text },
        ).replayTtlSeconds,
      ).toBe(200);
      expect(logEvent).toHaveBeenCalledWith(
        expect.objectContaining({ metadata: { reason: "ttl_out_of_range" } }),
      );
    }
  });

  it("accepts both ends of the replay range", () => {
    for (const seconds of [60, 3600]) {
      expect(
        readPicaMobileNotificationSettings(EMPTY_CONFIG, {
          [PICA_MOBILE_REPLAY_TTL_VARIABLE]: String(seconds),
        }).replayTtlSeconds,
      ).toBe(seconds);
    }
  });

  it("reads the process environment by default", () => {
    const settings = readPicaMobileNotificationSettings(EMPTY_CONFIG);

    expect(typeof settings.replayTtlSeconds).toBe("number");
  });
});
