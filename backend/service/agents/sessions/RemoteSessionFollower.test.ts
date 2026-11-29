import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { followRemoteSession } from "./RemoteSessionFollower";

import type {
  AgentSessionEvent,
  AgentSessionEventPage,
} from "@/definition/AgentSessionJournal";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function eventAt(sequence: number): AgentSessionEvent {
  return {
    id: `a:${sequence}`,
    sequence,
    stepId: "step",
    attemptId: "a",
    turn: null,
    kind: "status",
    createdAt: "now",
    text: `event ${sequence}`,
    isTruncated: false,
  };
}

function pageOf(
  sequences: readonly number[],
  hasMore = false,
): AgentSessionEventPage {
  return {
    events: sequences.map(eventAt),
    cursor: sequences.at(-1) ?? null,
    hasMore,
    retainedFrom: null,
    source: "journal",
  };
}

describe("followRemoteSession", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(logCaughtError).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads every page of the first refresh and polls again", async () => {
    const read = vi
      .fn<(after: number) => Promise<AgentSessionEventPage>>()
      .mockResolvedValueOnce(pageOf([1, 2], true))
      .mockResolvedValueOnce(pageOf([3]))
      .mockResolvedValueOnce(pageOf([4]))
      .mockResolvedValue(pageOf([]));
    const listener = vi.fn();

    const stop = await followRemoteSession(read, 0, listener);

    expect(read.mock.calls.map(([after]) => after)).toEqual([0, 2]);
    expect(listener).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(read).toHaveBeenLastCalledWith(3);
    expect(listener).toHaveBeenLastCalledWith(eventAt(4));

    await vi.advanceTimersByTimeAsync(2_000);
    expect(read).toHaveBeenCalledTimes(4);
    stop();
  });

  it("stops the loop when a page has more but no events", async () => {
    const read = vi
      .fn<(after: number) => Promise<AgentSessionEventPage>>()
      .mockResolvedValue({ ...pageOf([]), hasMore: true });

    const stop = await followRemoteSession(read, 5, vi.fn());

    expect(read).toHaveBeenCalledTimes(1);
    stop();
  });

  it("stops polling once the follower is closed", async () => {
    const read = vi
      .fn<(after: number) => Promise<AgentSessionEventPage>>()
      .mockResolvedValue(pageOf([]));

    const stop = await followRemoteSession(read, 0, vi.fn());
    stop();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(read).toHaveBeenCalledTimes(1);
  });

  it("drops a page read after the follower closed", async () => {
    let release: (page: AgentSessionEventPage) => void = () => undefined;
    const read = vi
      .fn<(after: number) => Promise<AgentSessionEventPage>>()
      .mockResolvedValueOnce(pageOf([]))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
    const listener = vi.fn();

    const stop = await followRemoteSession(read, 0, listener);
    await vi.advanceTimersByTimeAsync(2_000);
    stop();
    release(pageOf([1]));
    await vi.advanceTimersByTimeAsync(0);

    expect(listener).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("logs a failed poll and ends the following", async () => {
    const failure = new Error("denied");
    const read = vi
      .fn<(after: number) => Promise<AgentSessionEventPage>>()
      .mockResolvedValueOnce(pageOf([]))
      .mockRejectedValueOnce(failure);

    await followRemoteSession(read, 0, vi.fn());
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(logCaughtError).toHaveBeenCalledWith(
      "RemoteSessionFollower",
      failure,
    );
    expect(read).toHaveBeenCalledTimes(2);
  });
});
