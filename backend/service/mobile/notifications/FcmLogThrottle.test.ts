import { describe, expect, it } from "vitest";

import { FcmLogThrottle } from "./FcmLogThrottle";

describe("FcmLogThrottle", () => {
  it("lets the first line of a key through and holds the next within the interval", () => {
    let nowMs = 1_000;
    const throttle = new FcmLogThrottle(() => nowMs, 100);

    expect(throttle.allow("a")).toBe(true);
    nowMs = 1_050;
    expect(throttle.allow("a")).toBe(false);
    expect(throttle.allow("b")).toBe(true);
    nowMs = 1_100;
    expect(throttle.allow("a")).toBe(true);
  });

  it("does not silence a key while the clock stepped backwards", () => {
    let nowMs = 5_000;
    const throttle = new FcmLogThrottle(() => nowMs, 100);

    expect(throttle.allow("a")).toBe(true);
    nowMs = 4_000;
    expect(throttle.allow("a")).toBe(true);
  });

  it("uses a default interval of one minute", () => {
    let nowMs = 0;
    const throttle = new FcmLogThrottle(() => nowMs);

    expect(throttle.allow("a")).toBe(true);
    nowMs = 59_999;
    expect(throttle.allow("a")).toBe(false);
    nowMs = 60_000;
    expect(throttle.allow("a")).toBe(true);
  });

  it("forgets all keys once the set of tracked keys is full", () => {
    const throttle = new FcmLogThrottle(() => 0, 100);

    for (let index = 0; index < 64; index += 1) {
      expect(throttle.allow(`key-${index}`)).toBe(true);
    }

    expect(throttle.allow("key-0")).toBe(false);
    expect(throttle.allow("overflow")).toBe(true);
    // The overflow cleared the older keys, so they are allowed again.
    expect(throttle.allow("key-0")).toBe(true);
  });
});
