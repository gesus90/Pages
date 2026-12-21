import { vi } from "vitest";

import type { Mock } from "vitest";

/** Freezes the document clock while leaving interaction and polling timers live. */
export function setFrontendTime(instant: Date | number | string): void {
  vi.setSystemTime(instant);
}

/** Fixes numeric randomness and the two browser APIs Pages uses to create IDs. */
export function stubFrontendRandom(
  fraction: number,
  uuid: ReturnType<Crypto["randomUUID"]>,
): void {
  if (!Number.isFinite(fraction) || fraction < 0 || fraction >= 1) {
    throw new RangeError("Expected a random fraction in [0, 1).");
  }
  vi.spyOn(Math, "random").mockReturnValue(fraction);
  vi.spyOn(crypto, "randomUUID").mockReturnValue(uuid);
  vi.spyOn(crypto, "getRandomValues").mockImplementation((target) => {
    const bytes = new Uint8Array(
      target.buffer,
      target.byteOffset,
      target.byteLength,
    );
    bytes.fill(Math.floor(fraction * 256));
    return target;
  });
}

/** Rejects requests without a local implementation, including unexpected retries. */
export function stubFrontendFetch(
  respond: typeof fetch = () =>
    Promise.reject(new Error("Unexpected request. Stub fetch before use.")),
): Mock<typeof fetch> {
  const request = vi.fn<typeof fetch>(respond);
  vi.stubGlobal("fetch", request);
  return request;
}
