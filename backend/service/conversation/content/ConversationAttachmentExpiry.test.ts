import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { ConversationAttachmentExpiry } from "./ConversationAttachmentExpiry";

vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: vi.fn(
    (...[, work]: [string, () => Promise<number>]) => work(),
  ),
}));

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(logCaughtError).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

it("runs at once, every interval, and not twice at the same time", async () => {
  const expire = vi.fn(() => Promise.resolve(0));
  const expiry = new ConversationAttachmentExpiry({ expire });
  expiry.start();
  expiry.start();
  expect(expire).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
  expect(expire).toHaveBeenCalledTimes(2);
  await expiry.shutdown();
});

it("shares a run that is still going", async () => {
  let finish: (count: number) => void = () => undefined;
  const expire = vi.fn(
    () =>
      new Promise<number>((resolve) => {
        finish = resolve;
      }),
  );
  const expiry = new ConversationAttachmentExpiry({ expire });
  const first = expiry.runDue();
  const second = expiry.runDue();
  expect(second).toBe(first);
  finish(1);
  await first;
  expect(expire).toHaveBeenCalledTimes(1);
});

it("logs a failed run and shuts down without a timer", async () => {
  const failure = new Error("boom");
  const expiry = new ConversationAttachmentExpiry({
    expire: vi.fn(() => Promise.reject(failure)),
  });
  await expiry.runDue();
  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationAttachmentExpiry",
    failure,
  );
  await expiry.shutdown();
});
