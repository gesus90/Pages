import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { PicaMobileSpeechHandler } from "./PicaMobileSpeechHandler";

import type { PicaMobilePlansHost } from "../plans/PicaMobilePlansHandler";
import type { PicaMobileSpeechClientMessage } from "./PicaMobileSpeechMessages";
import type {
  PicaMobileSpeechLimits,
  PicaMobileSpeechOutcome,
  PicaMobileSpeechProvider,
} from "./PicaMobileSpeechProvider";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

type Doubles = Record<string, ReturnType<typeof vi.fn>>;

const session = { userId: "u", sessionToken: "t" };
const limits: PicaMobileSpeechLimits = {
  maxDurationMs: 10_000,
  mimeTypes: ["audio/wav"],
};

function request(
  type: string,
  payload: Record<string, unknown>,
  requestId = "r",
): PicaMobileSpeechClientMessage {
  return stub<PicaMobileSpeechClientMessage>({ type, payload, requestId });
}

const start = (
  id = "rec",
  extra: Record<string, unknown> = {},
): PicaMobileSpeechClientMessage =>
  request("speech_start", {
    id,
    mimeType: "audio/wav",
    durationMs: 1000,
    ...extra,
  });
const chunk = (
  index: number,
  bytes = 4,
  id = "rec",
): PicaMobileSpeechClientMessage =>
  request("speech_chunk", {
    id,
    index,
    data: Buffer.alloc(bytes, 7).toString("base64"),
  });
const finish = (
  chunkCount: number,
  id = "rec",
): PicaMobileSpeechClientMessage =>
  request("speech_finish", { id, chunkCount });
const cancel = (id = "rec"): PicaMobileSpeechClientMessage =>
  request("speech_cancel", { id });

interface Setup {
  readonly handler: PicaMobileSpeechHandler;
  readonly host: Doubles;
  readonly readLimits: Mock<PicaMobileSpeechProvider["readLimits"]>;
  readonly transcribe: Mock<PicaMobileSpeechProvider["transcribe"]>;
  sent(): Record<string, unknown>[];
}

function setup(withProvider = true): Setup {
  const host: Doubles = {
    session: vi.fn(() => session),
    isOpen: vi.fn(() => true),
    send: vi.fn(),
    reject: vi.fn(),
    rejectUnauthenticated: vi.fn(),
    acknowledge: vi.fn(),
    endSession: vi.fn(),
    reportFailure: vi.fn(),
  };
  const readLimits = vi.fn<PicaMobileSpeechProvider["readLimits"]>(
    async () => ({ kind: "limits", limits }),
  );
  const transcribe = vi.fn<PicaMobileSpeechProvider["transcribe"]>(
    async () => ({ kind: "result", outcome: { ok: true, text: "hello" } }),
  );
  const provider = stub<PicaMobileSpeechProvider>({ readLimits, transcribe });
  return {
    handler: new PicaMobileSpeechHandler(
      withProvider ? provider : undefined,
      stub<PicaMobilePlansHost>(host),
    ),
    host,
    readLimits,
    transcribe,
    sent: () =>
      host.send.mock.calls.map(
        (call) => JSON.parse(String(call[0])) as Record<string, unknown>,
      ),
  };
}

async function recorded(s: Setup, chunks = 1): Promise<void> {
  await s.handler.handle(start());
  for (let index = 0; index < chunks; index += 1) {
    await s.handler.handle(chunk(index));
  }
}

describe("PicaMobileSpeechHandler routing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ignores a closed connection", async () => {
    const s = setup();
    s.host.isOpen?.mockReturnValue(false);
    await s.handler.handle(start());
    expect(s.host.acknowledge).not.toHaveBeenCalled();
  });

  it("answers unknown without a provider", async () => {
    const s = setup(false);
    await s.handler.handle(start());
    expect(s.host.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "unknown_type" }),
    );
  });

  it("rejects an unauthenticated connection", async () => {
    const s = setup();
    s.host.session?.mockReturnValue(null);
    await s.handler.handle(start());
    expect(s.host.rejectUnauthenticated).toHaveBeenCalledWith("r");
  });

  it("drops the recording and reports a failure", async () => {
    const s = setup();
    await recorded(s);
    const failure = new Error("x");
    s.readLimits.mockRejectedValueOnce(failure);
    await s.handler.handle(request("speech_config_get", {}));
    expect(s.host.reportFailure).toHaveBeenCalledWith("r", failure);
    await s.handler.handle(chunk(1));
    expect(s.sent().at(-1)).toMatchObject({
      payload: { code: "invalid_sequence" },
    });
  });
});

describe("PicaMobileSpeechHandler config and start", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("answers the configuration", async () => {
    const s = setup();
    await s.handler.handle(request("speech_config_get", {}));
    expect(s.sent()[0]).toMatchObject({
      type: "speech_config",
      payload: limits,
    });
  });

  it("answers not_configured without limits", async () => {
    const s = setup();
    s.readLimits.mockResolvedValueOnce({ kind: "limits", limits: null });
    await s.handler.handle(request("speech_config_get", {}));
    expect(s.sent()[0]).toMatchObject({
      type: "speech_error",
      payload: { id: null, code: "not_configured" },
    });
  });

  it("ends the session when it ended", async () => {
    const s = setup();
    s.readLimits.mockResolvedValue({ kind: "sessionEnded" });
    await s.handler.handle(request("speech_config_get", {}));
    await s.handler.handle(start());
    expect(s.host.endSession).toHaveBeenCalledTimes(2);
  });

  it("refuses a second recording and leaves the first alone", async () => {
    const s = setup();
    await s.handler.handle(start());
    await s.handler.handle(start("other"));
    expect(s.sent()[0]).toMatchObject({
      payload: { id: "other", code: "invalid_sequence" },
    });
    await s.handler.handle(chunk(0));
    expect(s.sent()).toHaveLength(1);
  });

  it("refuses a start by limits, format and duration", async () => {
    const s = setup();
    s.readLimits.mockResolvedValueOnce({ kind: "limits", limits: null });
    await s.handler.handle(start("a"));
    await s.handler.handle(start("b", { mimeType: "video/mp4" }));
    await s.handler.handle(start("c", { durationMs: 99_999 }));
    expect(s.sent().map((frame) => frame.payload)).toEqual([
      { id: "a", code: "not_configured" },
      { id: "b", code: "unsupported_format" },
      { id: "c", code: "too_long" },
    ]);
  });

  it("does not answer when the connection closed meanwhile", async () => {
    const s = setup();
    s.host.isOpen?.mockReturnValueOnce(true).mockReturnValue(false);
    await s.handler.handle(request("speech_config_get", {}));
    expect(s.host.send).not.toHaveBeenCalled();
  });
});

describe("PicaMobileSpeechHandler chunks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses a chunk without a recording once, then drops quietly", async () => {
    const s = setup();
    await s.handler.handle(chunk(0));
    await s.handler.handle(chunk(1));
    expect(s.sent()).toHaveLength(1);
    expect(s.sent()[0]).toMatchObject({
      payload: { code: "invalid_sequence" },
    });
  });

  it("refuses a chunk out of order", async () => {
    const s = setup();
    await s.handler.handle(start());
    await s.handler.handle(chunk(3));
    expect(s.sent()[0]).toMatchObject({
      payload: { code: "invalid_sequence" },
    });
  });

  it("refuses a chunk beyond 64 KB", async () => {
    const s = setup();
    await s.handler.handle(start());
    await s.handler.handle(chunk(0, 70_000));
    expect(s.sent()[0]).toMatchObject({ payload: { code: "too_large" } });
  });

  it("refuses a recording beyond 25 MB", async () => {
    const s = setup();
    await s.handler.handle(start());
    for (let index = 0; index < 401; index += 1) {
      await s.handler.handle(chunk(index, 65_536));
    }
    expect(s.sent()).toHaveLength(1);
    expect(s.sent()[0]).toMatchObject({ payload: { code: "too_large" } });
  });

  it("drops a silent recording after a minute and tells the app", async () => {
    const s = setup();
    await recorded(s, 2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.sent()[0]).toMatchObject({
      requestId: null,
      payload: { id: "rec", code: "invalid_sequence" },
    });
  });

  it("remembers at most 32 refused recordings", async () => {
    const s = setup();
    for (let index = 0; index < 33; index += 1) {
      await s.handler.handle(chunk(0, 4, `x${index}`));
    }
    // The oldest was forgotten, so it is refused again.
    await s.handler.handle(chunk(1, 4, "x0"));
    expect(s.sent()).toHaveLength(34);
  });
});

describe("PicaMobileSpeechHandler finish", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("recognizes a recording and answers its text", async () => {
    const s = setup();
    await recorded(s, 2);
    await s.handler.handle(finish(2));
    await vi.waitFor(() => expect(s.sent()).toHaveLength(1));
    expect(s.sent()[0]).toMatchObject({
      type: "speech_result",
      payload: { id: "rec", text: "hello" },
    });
    const recording = s.transcribe.mock.calls[0]?.[1];
    expect(recording.mimeType).toBe("audio/wav");
    // The audio is cleared after use.
    expect(recording.audio.every((byte) => byte === 0)).toBe(true);
  });

  it("answers a recognition error", async () => {
    const s = setup();
    s.transcribe.mockResolvedValueOnce({
      kind: "result",
      outcome: { ok: false, code: "provider_failed" },
    });
    await recorded(s);
    await s.handler.handle(finish(1));
    await vi.waitFor(() => expect(s.sent()).toHaveLength(1));
    expect(s.sent()[0]).toMatchObject({
      type: "speech_error",
      payload: { code: "provider_failed" },
    });
  });

  it("ends the session when recognition finds it ended", async () => {
    const s = setup();
    s.transcribe.mockResolvedValueOnce({ kind: "sessionEnded" });
    await recorded(s);
    await s.handler.handle(finish(1));
    await vi.waitFor(() => expect(s.host.endSession).toHaveBeenCalled());
  });

  it("repeats the refusal of a failed recording once", async () => {
    const s = setup();
    await s.handler.handle(chunk(0));
    await s.handler.handle(finish(1));
    await s.handler.handle(finish(1));
    expect(s.sent().map((frame) => frame.payload)).toEqual([
      { id: "rec", code: "invalid_sequence" },
      { id: "rec", code: "invalid_sequence" },
      { id: "rec", code: "invalid_sequence" },
    ]);
  });
});

describe("PicaMobileSpeechHandler finish refusals", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses a finish with the wrong chunk count", async () => {
    const s = setup();
    await recorded(s);
    await s.handler.handle(finish(5));
    expect(s.sent()[0]).toMatchObject({
      payload: { code: "invalid_sequence" },
    });
  });

  it("refuses chunks and a second finish while converting", async () => {
    const s = setup();
    s.transcribe.mockImplementation(() => new Promise(() => undefined));
    await recorded(s);
    await s.handler.handle(finish(1));
    await s.handler.handle(chunk(1));
    await s.handler.handle(finish(1));
    expect(s.sent()).toHaveLength(2);
    // Refusing a chunk of the converting recording does not drop it.
    expect(s.sent()[0]).toMatchObject({
      payload: { code: "invalid_sequence" },
    });
  });

  it("reports a failing recognition", async () => {
    const s = setup();
    const failure = new Error("provider");
    s.transcribe.mockRejectedValueOnce(failure);
    await recorded(s);
    await s.handler.handle(finish(1));
    await vi.waitFor(() =>
      expect(s.host.reportFailure).toHaveBeenCalledWith("r", failure),
    );
  });

  it("ignores the end of a recognition that was cancelled", async () => {
    const s = setup();
    let resolve: (outcome: PicaMobileSpeechOutcome) => void = () => undefined;
    let reject: (error: Error) => void = () => undefined;
    s.transcribe
      .mockImplementationOnce(
        () =>
          new Promise<PicaMobileSpeechOutcome>((next) => {
            resolve = next;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<PicaMobileSpeechOutcome>((...callbacks) => {
            reject = callbacks[1];
          }),
      );
    await recorded(s);
    await s.handler.handle(finish(1));
    await s.handler.handle(cancel());
    const signal = (s.transcribe.mock.calls[0]?.[1]).signal;
    expect(signal.aborted).toBe(true);
    resolve({ kind: "result", outcome: { ok: true, text: "late" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(s.host.send).not.toHaveBeenCalled();
    await recorded(s);
    await s.handler.handle(finish(1));
    await s.handler.handle(cancel());
    reject(new Error("late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(s.host.reportFailure).not.toHaveBeenCalled();
  });

  it("ignores the end of a recognition after the connection closed", async () => {
    const s = setup();
    await recorded(s);
    s.transcribe.mockImplementationOnce(async () => {
      s.host.isOpen?.mockReturnValue(false);
      return { kind: "result", outcome: { ok: true, text: "x" } };
    });
    await s.handler.handle(finish(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(s.host.send).not.toHaveBeenCalled();
  });
});

describe("PicaMobileSpeechHandler cancel and stop", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("cancels the matching recording and forgets a refusal", async () => {
    const s = setup();
    await recorded(s);
    await s.handler.handle(cancel());
    await s.handler.handle(chunk(1));
    expect(s.sent()).toHaveLength(1);
    await s.handler.handle(cancel("never-started"));
    expect(s.host.acknowledge).toHaveBeenCalled();
  });

  it("keeps a recording another id cancels", async () => {
    const s = setup();
    await recorded(s);
    await s.handler.handle(cancel("other"));
    await s.handler.handle(chunk(1));
    expect(s.sent()).toHaveLength(0);
  });

  it("clears the audio of a closing connection", async () => {
    const s = setup();
    await recorded(s);
    s.handler.stop();
    await s.handler.handle(chunk(1));
    expect(s.sent()[0]).toMatchObject({
      payload: { code: "invalid_sequence" },
    });
    s.handler.stop();
  });
});
