import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  logCaughtError,
  logDiagnostic,
  logEvent,
} from "@/backend/logging/Logger";
import { emitRunLog } from "@/backend/logging/RunLogSink";

import {
  AgentSessionJournal,
  MAXIMUM_EVENT_TEXT,
  MAXIMUM_PAGE,
  RETAINED_EVENTS,
} from "./AgentSessionJournal";

import type {
  AgentSessionEvent,
  AgentSessionEventKind,
  AgentSessionEventPage,
} from "@/definition/AgentSessionJournal";
import type {
  AgentSessionStore,
  NewAgentSessionEvent,
  StoredSessionEvents,
} from "./AgentSessionStore";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
  logEvent: vi.fn(),
  withLogContext: (context: unknown, work: () => void) => work(),
}));
vi.mock("@/backend/logging/RunLogSink", () => ({ emitRunLog: vi.fn() }));

function storedEvent(
  sequence: number,
  kind: AgentSessionEventKind = "status",
): AgentSessionEvent {
  return {
    id: `a:${sequence}`,
    sequence,
    stepId: "step",
    attemptId: "a",
    turn: null,
    kind,
    createdAt: "now",
    text: `event ${sequence}`,
    isTruncated: false,
  };
}

function storeOf(
  overrides: Partial<AgentSessionStore> = {},
): AgentSessionStore {
  return {
    saveAttempt: vi.fn(),
    findAttempt: vi.fn(),
    appendEvents: vi.fn(
      (
        attemptId: string,
        events: readonly NewAgentSessionEvent[],
      ): Promise<readonly AgentSessionEvent[]> =>
        Promise.resolve(
          events.map((event, index) => ({
            ...storedEvent(index + 1, event.kind),
            text: event.text,
            isTruncated: event.isTruncated,
            createdAt: event.createdAt,
          })),
        ),
    ),
    readEvents: vi.fn((): Promise<StoredSessionEvents> =>
      Promise.resolve({ events: [], retainedFrom: null }),
    ),
    saveTurnUsage: vi.fn(),
    listRunUsage: vi.fn(),
    saveMessage: vi.fn(),
    updateMessage: vi.fn(),
    listMessages: vi.fn(),
    markUncertainDeliveries: vi.fn(),
    ...overrides,
  };
}

function windowPage(
  events: readonly AgentSessionEvent[],
): AgentSessionEventPage {
  return {
    events,
    cursor: events.at(-1)?.sequence ?? null,
    hasMore: false,
    retainedFrom: null,
    source: "journal",
  };
}

beforeEach(() => {
  vi.mocked(logEvent).mockClear();
  vi.mocked(logCaughtError).mockClear();
  vi.mocked(logDiagnostic).mockClear();
  vi.mocked(emitRunLog).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AgentSessionJournal.append", () => {
  it("redacts, numbers and stores events with the clock and dedupe key", async () => {
    const store = storeOf();
    const journal = new AgentSessionJournal(store, {
      redact: (text) => text.replace("secret", "***"),
      clock: () => "tick",
    });

    const stored = await journal.append("a", [
      { turn: 1, kind: "agent_message", text: "a secret", dedupeKey: "key" },
      { turn: null, kind: "thought", text: "plain" },
    ]);

    expect(store.appendEvents).toHaveBeenCalledWith(
      "a",
      [
        {
          turn: 1,
          kind: "agent_message",
          text: "a ***",
          isTruncated: false,
          createdAt: "tick",
          dedupeKey: "key",
        },
        {
          turn: null,
          kind: "thought",
          text: "plain",
          isTruncated: false,
          createdAt: "tick",
          dedupeKey: null,
        },
      ],
      RETAINED_EVENTS,
    );
    expect(stored.map((event) => event.sequence)).toEqual([1, 2]);
  });

  it("uses the system clock and no redaction by default", async () => {
    const store = storeOf();

    await new AgentSessionJournal(store).append("a", [
      { turn: null, kind: "status", text: "x" },
    ]);

    const [, events] = vi.mocked(store.appendEvents).mock.calls[0] ?? [];
    expect(events?.[0]?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
  });

  it("cuts long text and marks it", async () => {
    const store = storeOf();
    const journal = new AgentSessionJournal(store, {
      redact: (text) => `${text}${"y".repeat(MAXIMUM_EVENT_TEXT)}`,
    });

    await journal.append("a", [{ turn: null, kind: "status", text: "short" }]);

    const [, events] = vi.mocked(store.appendEvents).mock.calls[0] ?? [];
    expect(events?.[0]?.text).toHaveLength(MAXIMUM_EVENT_TEXT);
    expect(events?.[0]?.isTruncated).toBe(true);
  });

  it("marks input that is longer than the limit", async () => {
    const store = storeOf();

    await new AgentSessionJournal(store).append("a", [
      { turn: null, kind: "status", text: "z".repeat(MAXIMUM_EVENT_TEXT + 1) },
    ]);

    const [, events] = vi.mocked(store.appendEvents).mock.calls[0] ?? [];
    expect(events?.[0]?.isTruncated).toBe(true);
  });

  it("logs failures as warnings and copies explaining events to the run log", async () => {
    const journal = new AgentSessionJournal(storeOf(), {
      clock: () => "now",
    });
    const kinds: AgentSessionEventKind[] = [
      "error",
      "tool_failed",
      "recovery",
      "status",
      "thought",
    ];

    await journal.append(
      "a",
      kinds.map((kind) => ({ turn: null, kind, text: kind })),
    );

    expect(
      vi.mocked(logEvent).mock.calls.map(([entry]) => entry.level),
    ).toEqual(["warn", "warn", "debug", "debug", "debug"]);
    expect(
      vi.mocked(emitRunLog).mock.calls.map(([record]) => record.level),
    ).toEqual(["error", "warn", "warn", "info"]);
    expect(emitRunLog).toHaveBeenCalledWith({
      runId: null,
      stepId: "step",
      attemptId: "a",
      at: "now",
      level: "error",
      source: "cli",
      message: "error",
    });
  });
});

describe("AgentSessionJournal.page", () => {
  it("clamps the cursor and the size and reports more events", async () => {
    const readEvents = vi.fn((): Promise<StoredSessionEvents> =>
      Promise.resolve({
        events: [storedEvent(4), storedEvent(5), storedEvent(6)],
        retainedFrom: 3,
      }),
    );
    const journal = new AgentSessionJournal(storeOf({ readEvents }));

    const page = await journal.page("a", 3, 2);

    expect(readEvents).toHaveBeenCalledWith("a", 3, 3);
    expect(page).toMatchObject({
      cursor: 5,
      hasMore: true,
      retainedFrom: 3,
      source: "journal",
    });
    expect(page.events).toHaveLength(2);
  });

  it("normalizes unusable cursors and limits", async () => {
    const readEvents = vi.fn((): Promise<StoredSessionEvents> =>
      Promise.resolve({ events: [], retainedFrom: null }),
    );
    const journal = new AgentSessionJournal(storeOf({ readEvents }));

    const fresh = await journal.page("a", -1, Number.NaN);
    const small = await journal.page("a", Number.POSITIVE_INFINITY, 0);
    await journal.page("a", 0, 10_000);

    expect(readEvents).toHaveBeenNthCalledWith(1, "a", 0, MAXIMUM_PAGE + 1);
    expect(readEvents).toHaveBeenNthCalledWith(2, "a", 0, 2);
    expect(readEvents).toHaveBeenNthCalledWith(3, "a", 0, MAXIMUM_PAGE + 1);
    expect(fresh.cursor).toBeNull();
    expect(small.cursor).toBeNull();
  });

  it("keeps the cursor when nothing new is stored", async () => {
    const journal = new AgentSessionJournal(storeOf());

    expect((await journal.page("a", 7, 5)).cursor).toBe(7);
  });

  it("delegates to a window reader of the store", async () => {
    const result = windowPage([storedEvent(9)]);
    const readWindow = vi.fn(() => Promise.resolve(result));
    const journal = new AgentSessionJournal(storeOf({ readWindow }));

    const page = await journal.page("a", 2, 50, { tail: true, before: 10 });

    expect(page).toBe(result);
    expect(readWindow).toHaveBeenCalledWith("a", {
      tail: true,
      before: 10,
      after: 2,
      limit: 50,
    });
  });
});

describe("AgentSessionJournal.follow", () => {
  function pagedStore(
    pages: readonly (readonly AgentSessionEvent[])[],
  ): AgentSessionStore {
    let index = 0;
    return storeOf({
      readWindow: vi.fn(() => {
        const events = pages[index] ?? [];
        index += 1;
        return Promise.resolve({
          ...windowPage(events),
          hasMore: index < pages.length,
        });
      }),
    });
  }

  it("replays stored pages and then streams new events once", async () => {
    const journal = new AgentSessionJournal(
      pagedStore([[storedEvent(1), storedEvent(2)], [storedEvent(3)]]),
    );
    const listener = vi.fn();

    const stop = await journal.follow("a", 1, listener);
    await journal.append("a", [{ turn: null, kind: "status", text: "late" }]);

    expect(listener.mock.calls.map(([event]) => event.sequence)).toEqual([
      2, 3,
    ]);
    stop();
  });

  it("delivers events that arrive while the history is being read", async () => {
    let release: (page: AgentSessionEventPage) => void = () => undefined;
    const store = storeOf({
      readWindow: vi.fn(
        () =>
          new Promise<AgentSessionEventPage>((resolve) => {
            release = resolve;
          }),
      ),
      appendEvents: vi.fn(() =>
        Promise.resolve([storedEvent(2), storedEvent(1)]),
      ),
    });
    const journal = new AgentSessionJournal(store);
    const listener = vi.fn();

    const following = journal.follow("a", 0, listener);
    await vi.waitFor(() => {
      expect(store.readWindow).toHaveBeenCalled();
    });
    await journal.append("a", [{ turn: null, kind: "status", text: "x" }]);
    expect(listener).not.toHaveBeenCalled();
    release(windowPage([storedEvent(1)]));
    const stop = await following;

    expect(listener.mock.calls.map(([event]) => event.sequence)).toEqual([
      1, 2,
    ]);
    stop();
  });

  it("ends one follower without disturbing another", async () => {
    const journal = new AgentSessionJournal(storeOf());
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = await journal.follow("a", 0, first);
    const stopSecond = await journal.follow("a", 0, second);

    stopFirst();
    await journal.append("a", [{ turn: null, kind: "status", text: "x" }]);
    stopSecond();
    await journal.append("a", [{ turn: null, kind: "status", text: "y" }]);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("keeps the other followers when a listener fails", async () => {
    const journal = new AgentSessionJournal(storeOf());
    const failure = new Error("listener");
    const broken = vi.fn(() => {
      throw failure;
    });
    const healthy = vi.fn();
    await journal.follow("a", 0, broken);
    await journal.follow("a", 0, healthy);

    await journal.append("a", [{ turn: null, kind: "status", text: "x" }]);

    expect(healthy).toHaveBeenCalledTimes(1);
    expect(logCaughtError).toHaveBeenCalledWith("AgentSessionJournal", failure);
    expect(logDiagnostic).toHaveBeenCalledWith(
      "AgentSessionJournal",
      "warn",
      "PageAgentCLI follower failed",
      failure,
    );
  });

  it("fails and detaches when the first read fails", async () => {
    const failure = new Error("read");
    const journal = new AgentSessionJournal(
      storeOf({ readWindow: vi.fn(() => Promise.reject(failure)) }),
    );
    const listener = vi.fn();

    await expect(journal.follow("a", 0, listener)).rejects.toBe(failure);
    await journal.append("a", [{ turn: null, kind: "status", text: "x" }]);

    expect(logCaughtError).toHaveBeenCalledWith("AgentSessionJournal", failure);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("AgentSessionJournal external writes", () => {
  it("reads committed external appends until the follower stops", async () => {
    vi.useFakeTimers();
    const pages = [[], [storedEvent(1)], []];
    let index = 0;
    const readWindow = vi.fn(() => {
      const events = pages[index] ?? [];
      index += 1;
      return Promise.resolve(windowPage(events));
    });
    const journal = new AgentSessionJournal(storeOf({ readWindow }), {
      followExternalWrites: true,
    });
    const listener = vi.fn();

    const stop = await journal.follow("a", 0, listener);
    await vi.advanceTimersByTimeAsync(250);
    expect(listener).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(250);
    stop();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(readWindow).toHaveBeenCalledTimes(3);
  });

  it("logs a failed refresh and keeps polling", async () => {
    vi.useFakeTimers();
    const failure = new Error("refresh");
    const readWindow = vi
      .fn()
      .mockResolvedValueOnce(windowPage([]))
      .mockRejectedValueOnce(failure)
      .mockResolvedValue(windowPage([]));
    const journal = new AgentSessionJournal(storeOf({ readWindow }), {
      followExternalWrites: true,
    });

    const stop = await journal.follow("a", 0, vi.fn());
    await vi.advanceTimersByTimeAsync(500);

    expect(logCaughtError).toHaveBeenCalledWith("AgentSessionJournal", failure);
    expect(readWindow).toHaveBeenCalledTimes(3);
    stop();
  });

  it("does not refresh a follower that ended before the timer", async () => {
    vi.useFakeTimers();
    const readWindow = vi.fn(() => Promise.resolve(windowPage([])));
    const journal = new AgentSessionJournal(storeOf({ readWindow }), {
      followExternalWrites: true,
    });
    const stop = await journal.follow("a", 0, vi.fn());

    stop();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(readWindow).toHaveBeenCalledTimes(1);
  });

  it("stops polling when the follower ends during a refresh", async () => {
    vi.useFakeTimers();
    let stop: () => void = () => undefined;
    const readWindow = vi
      .fn()
      .mockResolvedValueOnce(windowPage([]))
      .mockImplementationOnce(() => {
        stop();
        return Promise.resolve(windowPage([]));
      });
    const journal = new AgentSessionJournal(storeOf({ readWindow }), {
      followExternalWrites: true,
    });
    stop = await journal.follow("a", 0, vi.fn());

    await vi.advanceTimersByTimeAsync(2_000);

    expect(readWindow).toHaveBeenCalledTimes(2);
  });
});
