import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";

import { createFcmPicaMobilePushSender } from "./FcmPicaMobilePushSender";
import { createPicaMobilePushSender } from "./PicaMobilePushSenders";

import type { PicaMobilePushMessage } from "./PicaMobilePushSender";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));
vi.mock("./FcmPicaMobilePushSender", () => ({
  createFcmPicaMobilePushSender: vi.fn(() => null),
}));

const message: PicaMobilePushMessage = {
  token: "secret-token",
  title: "Title",
  body: "Body",
  data: { tag: "t" },
  channelId: "pica-plan-results",
  tag: "t",
  ttlSeconds: 60,
};

beforeEach(() => {
  vi.mocked(logEvent).mockClear();
  vi.mocked(createFcmPicaMobilePushSender).mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createPicaMobilePushSender", () => {
  it("simulates a push outside production without the token", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const sender = createPicaMobilePushSender(null, {
      PAGES_PUSH_SIMULATION: "1",
    });

    expect(sender).not.toBeNull();
    await expect(sender?.ready()).resolves.toBe(true);
    await expect(sender?.send(message)).resolves.toEqual({ kind: "sent" });
    expect(info).toHaveBeenCalledTimes(1);
    expect(String(info.mock.calls[0]?.[0])).not.toContain("secret-token");
    expect(String(info.mock.calls[0]?.[0])).toContain("Title");
    expect(createFcmPicaMobilePushSender).not.toHaveBeenCalled();
  });

  it("ignores the simulation in production and logs it", () => {
    expect(
      createPicaMobilePushSender(null, {
        PAGES_PUSH_SIMULATION: "1",
        NODE_ENV: "production",
      }),
    ).toBeNull();
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "pica_mobile.push.simulation_ignored" }),
    );
  });

  it("returns no sender without a key file", () => {
    expect(createPicaMobilePushSender(null, {})).toBeNull();
  });

  it("creates the FCM sender from the key file", () => {
    createPicaMobilePushSender("/key.json", {});

    expect(createFcmPicaMobilePushSender).toHaveBeenCalledWith("/key.json");
  });

  it("reads the process environment by default", () => {
    expect(createPicaMobilePushSender(null)).toBeDefined();
  });
});
