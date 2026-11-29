import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { logCaughtError } from "@/backend/logging/Logger";

import {
  sessionHistoryDownload,
  sessionHistoryStream,
} from "./SessionHistoryStream";

import type {
  AgentSessionEvent,
  AgentSessionEventPage,
} from "@/definition/AgentSessionJournal";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

type Read = (after: number) => Promise<AgentSessionEventPage>;

const decoder = new TextDecoder();

function eventAt(
  sequence: number,
  overrides: Partial<AgentSessionEvent> = {},
): AgentSessionEvent {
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
    ...overrides,
  };
}

function pageOf(
  events: readonly AgentSessionEvent[],
  retainedFrom: number | null = null,
): AgentSessionEventPage {
  return {
    events,
    cursor: events.at(-1)?.sequence ?? null,
    hasMore: false,
    retainedFrom,
    source: "journal",
  };
}

async function nextText(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<string> {
  const chunk = await reader.read();
  return decoder.decode(chunk.value);
}

beforeEach(() => {
  vi.mocked(logCaughtError).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

async function drain(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  let text = "";
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return text;
    text += decoder.decode(chunk.value);
  }
}

describe("sessionHistoryStream", () => {
  it("announces the retry delay and streams the events with their IDs", async () => {
    const read = vi
      .fn<Read>()
      .mockResolvedValue(pageOf([eventAt(1), eventAt(2)]));
    const reader = sessionHistoryStream({
      signal: new AbortController().signal,
      after: 0,
      read,
    }).getReader();

    expect(await nextText(reader)).toBe("retry: 3000\n\n");
    const frames = await nextText(reader);

    expect(frames).toContain("id: 1\nevent: session\n");
    expect(frames).toContain("id: 2\nevent: session\n");
    expect(read).toHaveBeenCalledWith(0);
    await reader.cancel();
  });

  it("reports a gap with the retained start of the page", async () => {
    const read = vi.fn<Read>().mockResolvedValue(pageOf([eventAt(7)], 5));
    const reader = sessionHistoryStream({
      signal: new AbortController().signal,
      after: 2,
      read,
    }).getReader();

    await nextText(reader);

    expect(await nextText(reader)).toContain(
      'event: history-gap\ndata: {"retainedFrom":5}',
    );
    expect(await nextText(reader)).toContain("id: 7\n");
    await reader.cancel();
  });

  it("falls back to the first event when no retention start is known", async () => {
    const read = vi.fn<Read>().mockResolvedValue(pageOf([eventAt(9)]));
    const reader = sessionHistoryStream({
      signal: new AbortController().signal,
      after: 0,
      read,
    }).getReader();

    await nextText(reader);

    expect(await nextText(reader)).toContain('{"retainedFrom":9}');
    await reader.cancel();
  });

  it("sends a keep-alive after a silent period", async () => {
    vi.useFakeTimers();
    const read = vi.fn<Read>().mockResolvedValue(pageOf([]));
    const reader = sessionHistoryStream({
      signal: new AbortController().signal,
      after: 0,
      read,
    }).getReader();
    await reader.read();

    vi.setSystemTime(Date.now() + 30_000);

    expect(await nextText(reader)).toBe(": keep-alive\n\n");
    await reader.cancel();
  });
});

describe("sessionHistoryStream waiting", () => {
  it("waits between empty reads and ends when the signal aborts", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const read = vi.fn<Read>().mockResolvedValue(pageOf([]));
    const reader = sessionHistoryStream({
      signal: controller.signal,
      after: 0,
      read,
    }).getReader();
    await reader.read();

    const pending = reader.read();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(read).toHaveBeenCalledTimes(2);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect((await pending).done).toBe(true);
  });

  it("does not wait when the signal aborts between the checks and the pause", async () => {
    const signal = new AbortController().signal;
    vi.spyOn(signal, "aborted", "get")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    const reader = sessionHistoryStream({
      signal,
      after: 0,
      read: vi.fn<Read>().mockResolvedValue(pageOf([])),
    }).getReader();
    await reader.read();

    expect((await reader.read()).done).toBe(true);
  });

  it("ends at once when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const read = vi.fn<Read>();
    const reader = sessionHistoryStream({
      signal: controller.signal,
      after: 0,
      read,
    }).getReader();
    await reader.read();

    expect((await reader.read()).done).toBe(true);
    expect(read).not.toHaveBeenCalled();
  });

  it("drops a page that arrives after the signal aborted", async () => {
    const controller = new AbortController();
    const read = vi.fn<Read>().mockImplementation(() => {
      controller.abort();
      return Promise.resolve(pageOf([eventAt(1)]));
    });
    const reader = sessionHistoryStream({
      signal: controller.signal,
      after: 0,
      read,
    }).getReader();
    await reader.read();

    expect((await reader.read()).done).toBe(true);
  });
});

describe("sessionHistoryStream failures", () => {
  it("answers a failed read with the error code of an agent error", async () => {
    const failure = new AgentError("plan_access_denied");
    const reader = sessionHistoryStream({
      signal: new AbortController().signal,
      after: 0,
      read: vi.fn<Read>().mockRejectedValue(failure),
    }).getReader();
    await reader.read();

    expect(await nextText(reader)).toContain(
      `event: history-error\ndata: {"error":"${failure.code}"}`,
    );
    expect((await reader.read()).done).toBe(true);
    expect(logCaughtError).toHaveBeenCalledWith(
      "SessionHistoryStream",
      failure,
    );
  });

  it("answers any other failure as unavailable history", async () => {
    const reader = sessionHistoryStream({
      signal: new AbortController().signal,
      after: 0,
      read: vi.fn<Read>().mockRejectedValue(new Error("down")),
    }).getReader();
    await reader.read();

    expect(await nextText(reader)).toContain("plan_history_unavailable");
  });

  it("writes nothing after the reader cancelled", async () => {
    let release: (page: AgentSessionEventPage) => void = () => undefined;
    const read = vi.fn<Read>().mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const stream = sessionHistoryStream({
      signal: new AbortController().signal,
      after: 0,
      read,
    });
    const reader = stream.getReader();
    await reader.read();
    const pending = reader.read();
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalled();
    });

    await reader.cancel();
    release(pageOf([eventAt(1)]));

    expect((await pending).done).toBe(true);
  });

  it("stays silent about a failure after the reader cancelled", async () => {
    let fail: (error: Error) => void = () => undefined;
    const read = vi.fn<Read>().mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          fail = reject;
        }),
    );
    const reader = sessionHistoryStream({
      signal: new AbortController().signal,
      after: 0,
      read,
    }).getReader();
    await reader.read();
    const pending = reader.read();
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalled();
    });

    await reader.cancel();
    fail(new Error("late"));

    expect((await pending).done).toBe(true);
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });
});

describe("sessionHistoryDownload", () => {
  it("writes the events up to the last sequence as lines", async () => {
    const read = vi
      .fn<Read>()
      .mockResolvedValueOnce(
        pageOf([
          eventAt(1, { channel: "stderr", kind: "error", text: "bad" }),
          eventAt(2, { isTruncated: true }),
          eventAt(3),
        ]),
      );

    const text = await drain(
      sessionHistoryDownload({
        signal: new AbortController().signal,
        lastSequence: 2,
        read,
      }),
    );

    expect(text).toBe(
      "[1 now stderr error] bad\n[2 now event status] event 2 [truncated]\n",
    );
  });

  it("reads further pages until the last sequence", async () => {
    const read = vi
      .fn<Read>()
      .mockResolvedValueOnce(pageOf([eventAt(1)]))
      .mockResolvedValueOnce(pageOf([eventAt(2)]));

    const text = await drain(
      sessionHistoryDownload({
        signal: new AbortController().signal,
        lastSequence: 2,
        read,
      }),
    );

    expect(read.mock.calls.map(([after]) => after)).toEqual([0, 1]);
    expect(text).toContain("[2 now event status]");
  });

  it("notes history that retention removed", async () => {
    const read = vi.fn<Read>().mockResolvedValue(pageOf([eventAt(5)], 5));

    const text = await drain(
      sessionHistoryDownload({
        signal: new AbortController().signal,
        lastSequence: 5,
        read,
      }),
    );

    expect(
      text.startsWith("[Earlier history no longer retained; starts at 5]\n"),
    ).toBe(true);
  });

  it("does not note retention when the page starts right after the cursor", async () => {
    const read = vi.fn<Read>().mockResolvedValue(pageOf([eventAt(1)], 1));

    const text = await drain(
      sessionHistoryDownload({
        signal: new AbortController().signal,
        lastSequence: 1,
        read,
      }),
    );

    expect(text).not.toContain("Earlier history");
  });
});

describe("sessionHistoryDownload failures", () => {
  it("closes without reading when aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const read = vi.fn<Read>();

    const text = await drain(
      sessionHistoryDownload({
        signal: controller.signal,
        lastSequence: 3,
        read,
      }),
    );

    expect(text).toBe("");
    expect(read).not.toHaveBeenCalled();
  });

  it("fails when the page holds no event inside the prefix", async () => {
    const read = vi.fn<Read>().mockResolvedValue(pageOf([eventAt(9)]));
    const reader = sessionHistoryDownload({
      signal: new AbortController().signal,
      lastSequence: 2,
      read,
    }).getReader();

    await expect(reader.read()).rejects.toMatchObject({
      code: "plan_history_unavailable",
    });
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("ignores a page read after the reader cancelled", async () => {
    let release: (page: AgentSessionEventPage) => void = () => undefined;
    const read = vi.fn<Read>().mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const reader = sessionHistoryDownload({
      signal: new AbortController().signal,
      lastSequence: 1,
      read,
    }).getReader();
    const pending = reader.read();
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalled();
    });

    await reader.cancel();
    release(pageOf([eventAt(1)]));

    expect((await pending).done).toBe(true);
  });

  it("stays silent about a failure after the reader cancelled", async () => {
    let fail: (error: Error) => void = () => undefined;
    const read = vi.fn<Read>().mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          fail = reject;
        }),
    );
    const reader = sessionHistoryDownload({
      signal: new AbortController().signal,
      lastSequence: 1,
      read,
    }).getReader();
    const pending = reader.read();
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalled();
    });

    await reader.cancel();
    fail(new Error("late"));

    expect((await pending).done).toBe(true);
  });
});
