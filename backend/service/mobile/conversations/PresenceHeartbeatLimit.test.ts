import { afterEach, describe, expect, it } from "vitest";

import {
  PRESENCE_HEARTBEAT_WINDOW_MILLISECONDS,
  PRESENCE_HEARTBEATS_PER_WINDOW,
  PresenceHeartbeatLimit,
  sharedPresenceHeartbeatLimit,
} from "./PresenceHeartbeatLimit";

afterEach(() => {
  globalThis.pagesPresenceHeartbeatLimit = undefined;
});

describe("PresenceHeartbeatLimit", () => {
  it("permits heartbeats up to the limit and refuses the next one", () => {
    let now = 1_000;
    const limit = new PresenceHeartbeatLimit(() => now);

    for (let count = 0; count < PRESENCE_HEARTBEATS_PER_WINDOW; count += 1)
      expect(limit.permit("a")).toBe(true);

    expect(limit.permit("a")).toBe(false);
    expect(limit.permit("b")).toBe(true);

    now += PRESENCE_HEARTBEAT_WINDOW_MILLISECONDS;
    expect(limit.permit("a")).toBe(true);
  });

  it("sweeps expired windows at most once per window", () => {
    let now = 0;
    const limit = new PresenceHeartbeatLimit(() => now);

    limit.permit("a");
    now = 10;
    limit.permit("b");
    expect(limit.size).toBe(2);

    now = PRESENCE_HEARTBEAT_WINDOW_MILLISECONDS + 5;
    limit.permit("c");
    expect(limit.size).toBe(2);
  });

  it("keeps windows that have not expired during a sweep", () => {
    let now = 0;
    const limit = new PresenceHeartbeatLimit(() => now);

    limit.permit("a");
    now = PRESENCE_HEARTBEAT_WINDOW_MILLISECONDS - 10;
    limit.permit("b");
    now = PRESENCE_HEARTBEAT_WINDOW_MILLISECONDS;
    limit.permit("c");

    expect(limit.size).toBe(2);
  });

  it("uses the system clock by default", () => {
    expect(new PresenceHeartbeatLimit().permit("a")).toBe(true);
  });

  it("shares one limit per process", () => {
    const first = sharedPresenceHeartbeatLimit();

    expect(sharedPresenceHeartbeatLimit()).toBe(first);
  });
});
