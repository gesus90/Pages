import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ChatCallSignals } from "./ChatCallSignals";

import type { ChatCallSignal } from "@/definition/ChatCall";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const signal = doubleOf<ChatCallSignal>({ type: "offer", sdp: "x" });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it("reads only the signals of the other participant after a position", () => {
  const box = new ChatCallSignals();
  expect(box.read("c", "b", 0)).toEqual([]);

  box.append("c", "a", signal);
  box.append("c", "b", signal);
  box.append("c", "a", signal);

  expect(box.read("c", "b", 0)).toEqual([
    { sequence: 1, signal },
    { sequence: 3, signal },
  ]);
  expect(box.read("c", "b", 1)).toEqual([{ sequence: 3, signal }]);
});

it("keeps only the newest signals of a call", () => {
  const box = new ChatCallSignals();
  for (let index = 0; index < 405; index += 1) box.append("c", "a", signal);

  const read = box.read("c", "b", 0);

  expect(read).toHaveLength(400);
  expect(read[0]?.sequence).toBe(6);
});

it("wakes a waiter of the other participant when a signal arrives", async () => {
  const box = new ChatCallSignals();
  const abort = new AbortController();
  const done = vi.fn();
  const own = vi.fn();
  const elsewhere = vi.fn();
  void box
    .wait("c", "b", { milliseconds: 1000, abort: abort.signal })
    .then(done);
  void box
    .wait("c", "a", { milliseconds: 1000, abort: abort.signal })
    .then(own);
  void box
    .wait("d", "b", { milliseconds: 1000, abort: abort.signal })
    .then(elsewhere);

  box.append("c", "a", signal);
  await vi.advanceTimersByTimeAsync(0);

  expect(done).toHaveBeenCalled();
  expect(own).not.toHaveBeenCalled();
  expect(elsewhere).not.toHaveBeenCalled();
});

it("wakes a waiter on time-out", async () => {
  const box = new ChatCallSignals();
  const done = vi.fn();
  void box
    .wait("c", "b", { milliseconds: 500, abort: new AbortController().signal })
    .then(done);

  await vi.advanceTimersByTimeAsync(499);
  expect(done).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(done).toHaveBeenCalled();
});

it("wakes a waiter when the request is dropped or already dropped", async () => {
  const box = new ChatCallSignals();
  const abort = new AbortController();
  const done = vi.fn();
  void box
    .wait("c", "b", { milliseconds: 1000, abort: abort.signal })
    .then(done);
  abort.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(done).toHaveBeenCalledTimes(1);

  await box.wait("c", "b", { milliseconds: 1000, abort: abort.signal });
});

it("drops the signals and wakes everybody when the call closes", async () => {
  const box = new ChatCallSignals();
  const done = vi.fn();
  box.append("c", "a", signal);
  void box
    .wait("c", "a", { milliseconds: 1000, abort: new AbortController().signal })
    .then(done);

  box.close("c");
  await vi.advanceTimersByTimeAsync(0);

  expect(done).toHaveBeenCalled();
  expect(box.read("c", "b", 0)).toEqual([]);
});
