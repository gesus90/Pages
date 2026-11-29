import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PicaMobileCalendarFeed } from "./PicaMobileCalendarFeed";

import type { PagesEvent } from "@/backend/service/events/PagesEventPublisher";
import type { PicaMobilePlansHost } from "../plans/PicaMobilePlansHandler";
import type {
  PicaMobileCalendarChangesOutcome,
  PicaMobileCalendarProvider,
} from "./PicaMobileCalendarProvider";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function event(id: string, type = "calendar.changed"): PagesEvent {
  return stub<PagesEvent>({ id, type });
}

type VisibleChanges = (
  session: unknown,
  events: readonly PagesEvent[],
) => Promise<PicaMobileCalendarChangesOutcome>;

interface Harness {
  readonly feed: PicaMobileCalendarFeed;
  readonly emit: (event: PagesEvent) => void;
  readonly release: ReturnType<typeof vi.fn>;
  readonly follow: ReturnType<typeof vi.fn>;
  readonly visibleChanges: ReturnType<typeof vi.fn<VisibleChanges>>;
  readonly host: Record<string, ReturnType<typeof vi.fn>>;
  readonly state: { open: boolean; session: object | null };
}

function harness(outcome: PicaMobileCalendarChangesOutcome): Harness {
  let listener: (event: PagesEvent) => void = () => undefined;
  const release = vi.fn();
  const follow = vi.fn((next: (event: PagesEvent) => void) => {
    listener = next;
    return release;
  });
  const visibleChanges = vi.fn<VisibleChanges>(async () => outcome);
  const state: Harness["state"] = { open: true, session: {} };
  const host = {
    session: vi.fn(() => state.session),
    isOpen: vi.fn(() => state.open),
    enqueue: vi.fn((task: () => Promise<void>) => {
      void task();
    }),
    endSession: vi.fn(),
    send: vi.fn(),
  };
  const feed = new PicaMobileCalendarFeed(
    stub<PicaMobileCalendarProvider>({ follow, visibleChanges }),
    stub<PicaMobilePlansHost>(host),
  );
  return {
    feed,
    emit: (next) => listener(next),
    release,
    follow,
    visibleChanges,
    host,
    state,
  };
}

describe("PicaMobileCalendarFeed", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts once and gathers a burst into one calendar_changed", async () => {
    const h = harness({ kind: "changes", ids: ["a"] });
    h.feed.start();
    h.feed.start();
    expect(h.follow).toHaveBeenCalledTimes(1);
    h.emit(event("1"));
    h.emit(event("1"));
    h.emit(event("2"));
    await vi.advanceTimersByTimeAsync(250);
    expect(h.visibleChanges).toHaveBeenCalledTimes(1);
    expect(h.visibleChanges.mock.calls[0]?.[1]).toHaveLength(2);
    expect(h.host.send).toHaveBeenCalledTimes(1);
    expect(h.host.send.mock.calls[0]?.[0]).toContain('"calendar_changed"');
  });

  it("ends the session when it ended", async () => {
    const h = harness({ kind: "sessionEnded" });
    h.feed.start();
    h.emit(event("1"));
    await vi.advanceTimersByTimeAsync(250);
    expect(h.host.endSession).toHaveBeenCalledWith(null);
    expect(h.host.send).not.toHaveBeenCalled();
  });

  it("sends nothing when no id is visible", async () => {
    const h = harness({ kind: "changes", ids: [] });
    h.feed.start();
    h.emit(event("1"));
    await vi.advanceTimersByTimeAsync(250);
    expect(h.host.send).not.toHaveBeenCalled();
  });

  it("skips the check without a session or an open connection", async () => {
    const h = harness({ kind: "changes", ids: ["a"] });
    h.feed.start();
    h.state.session = null;
    h.emit(event("1"));
    await vi.advanceTimersByTimeAsync(250);
    h.state.session = {};
    h.state.open = false;
    h.emit(event("2"));
    await vi.advanceTimersByTimeAsync(250);
    expect(h.visibleChanges).not.toHaveBeenCalled();
  });

  it("skips the flush when nothing is pending", async () => {
    const h = harness({ kind: "changes", ids: ["a"] });
    h.feed.start();
    h.emit(event("1"));
    h.host.enqueue.mockImplementation(() => undefined);
    await vi.advanceTimersByTimeAsync(250);
    const task = h.host.enqueue.mock.calls[0]?.[0] as () => Promise<void>;
    await task();
    await task();
    expect(h.visibleChanges).toHaveBeenCalledTimes(1);
  });

  it("drops the result when the connection closed during the check", async () => {
    const h = harness({ kind: "changes", ids: ["a"] });
    h.visibleChanges.mockImplementation(async () => {
      h.state.open = false;
      return { kind: "changes", ids: ["a"] };
    });
    h.feed.start();
    h.emit(event("1"));
    await vi.advanceTimersByTimeAsync(250);
    expect(h.host.send).not.toHaveBeenCalled();
  });

  it("cuts off a storm of distinct events", async () => {
    const h = harness({ kind: "changes", ids: ["a"] });
    h.feed.start();
    for (let index = 0; index < 300; index += 1) h.emit(event(`${index}`));
    await vi.advanceTimersByTimeAsync(250);
    expect(h.visibleChanges.mock.calls[0]?.[1]).toHaveLength(256);
  });

  it("stops hearing, clears the timer and ignores later events", async () => {
    const h = harness({ kind: "changes", ids: ["a"] });
    h.feed.start();
    h.emit(event("1"));
    h.feed.stop();
    expect(h.release).toHaveBeenCalledTimes(1);
    h.emit(event("2"));
    h.feed.start();
    await vi.advanceTimersByTimeAsync(250);
    expect(h.visibleChanges).not.toHaveBeenCalled();
    expect(h.follow).toHaveBeenCalledTimes(1);
  });

  it("stops without having started", () => {
    const h = harness({ kind: "changes", ids: [] });
    h.feed.stop();
    expect(h.release).not.toHaveBeenCalled();
  });
});
