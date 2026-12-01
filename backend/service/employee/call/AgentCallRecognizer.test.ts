import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AgentCallRecognizer } from "./AgentCallRecognizer";

import type * as AudioModule from "./AgentCallAudio";
import type {
  SpeechErrorCode,
  SpeechTestOutcome,
} from "@/definition/SpeechRecognition";

const mocks = vi.hoisted(() => ({ logged: vi.fn(), measure: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("./AgentCallAudio", async (importOriginal) => {
  const actual = await importOriginal<typeof AudioModule>();
  mocks.measure.mockImplementation(actual.measureUtterance);
  return { ...actual, measureUtterance: mocks.measure };
});

const BLOCK_BYTES = 3_200;

interface Pending {
  readonly signal: AbortSignal;
  readonly audio: Buffer;
  readonly resolve: (outcome: SpeechTestOutcome) => void;
  readonly reject: (error: Error) => void;
}

function failure(code: SpeechErrorCode): SpeechTestOutcome {
  return { ok: false, code };
}

function text(value: string): SpeechTestOutcome {
  return { ok: true, text: value };
}

/** One block of 100 ms; a voiced syllable at 125 Hz unless silent. */
function block(isLoud = true): Buffer {
  const pcm = Buffer.alloc(BLOCK_BYTES);
  if (!isLoud) return pcm;
  const samples = BLOCK_BYTES / 2;
  for (let index = 0; index < samples; index += 1) {
    const envelope = Math.sin((Math.PI * index) / samples) ** 2;
    const time = index / 16_000;
    let tone = 0;
    for (let harmonic = 1; harmonic <= 4; harmonic += 1)
      tone += Math.sin(2 * Math.PI * 125 * harmonic * time) / harmonic;
    pcm.writeInt16LE(Math.round(envelope * tone * 8_000), index * 2);
  }
  return pcm;
}

function setup(respectAbort = true): {
  readonly recognizer: AgentCallRecognizer;
  readonly pending: Pending[];
  readonly onPartial: ReturnType<typeof vi.fn>;
  readonly push: (from: number, count: number) => void;
} {
  const pending: Pending[] = [];
  const onPartial = vi.fn();
  const recognizer = new AgentCallRecognizer({
    transcribe: (audio, signal) =>
      new Promise<SpeechTestOutcome>((resolve, reject) => {
        if (respectAbort)
          signal.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        pending.push({ signal, audio, resolve, reject });
      }),
    onPartial,
    now: () => Date.now(),
  });
  const push = (from: number, count: number): void => {
    for (let index = from; index < from + count; index += 1)
      recognizer.push(index, block());
  };
  return { recognizer, pending, onPartial, push };
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.logged.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const live = new AbortController().signal;

it("reports a preliminary transcript and transcribes the end", async () => {
  const { recognizer, pending, onPartial, push } = setup();

  push(0, 7);
  pending[0]?.resolve(text(" hallo "));
  await flush();
  recognizer.push(7, block());
  const finished = recognizer.finish(8, 8, live);
  await flush();
  pending[1]?.resolve(text(" hallo welt "));

  expect(onPartial).toHaveBeenCalledExactlyOnceWith("hallo");
  expect(await finished).toMatchObject({
    kind: "text",
    text: "hallo welt",
    isEarly: false,
    partials: 1,
  });
});

it("ignores duplicates and rejects too long an utterance", () => {
  const { recognizer } = setup();

  expect(recognizer.push(0, block())).toBe(true);
  expect(recognizer.push(0, block())).toBe(true);
  expect(recognizer.push(1, Buffer.alloc(2_000_000))).toBe(false);
});

it("uses the running recognition as the final transcript", async () => {
  const { recognizer, pending, push } = setup();

  push(0, 7);
  const finished = recognizer.finish(7, 7, live);
  await flush();
  pending[0]?.resolve(text("fertig"));

  expect(await finished).toMatchObject({
    kind: "text",
    text: "fertig",
    isEarly: true,
    finalMs: 0,
  });
  expect(pending).toHaveLength(1);
});

it("transcribes again when the running recognition failed", async () => {
  const { recognizer, pending, push } = setup();

  push(0, 7);
  const finished = recognizer.finish(7, 7, live);
  await flush();
  pending[0]?.resolve(failure("not_configured"));
  await flush();
  pending[1]?.resolve(failure("not_configured"));

  expect(await finished).toEqual({
    kind: "failed",
    code: "recognition_not_configured",
  });
});

it("reports a failed recognition", async () => {
  const { recognizer, pending, push } = setup();

  push(0, 3);
  const finished = recognizer.finish(3, 3, live);
  await flush();
  pending[0]?.resolve(failure("provider_failed"));

  expect(await finished).toEqual({
    kind: "failed",
    code: "recognition_failed",
  });
});

it("takes the recognition of the pause when it covered the speech", async () => {
  const { recognizer, pending, push } = setup();

  push(0, 7);
  pending[0]?.resolve(text("fertig"));
  await flush();
  const result = await recognizer.finish(7, 7, live);

  expect(result).toMatchObject({ kind: "text", isEarly: true });
  expect(pending).toHaveLength(1);
});

it("transcribes again when the finished recognition failed", async () => {
  const { recognizer, pending, push } = setup();

  push(0, 7);
  pending[0]?.resolve(failure("provider_failed"));
  await flush();
  const finished = recognizer.finish(7, 7, live);
  await flush();
  pending[1]?.resolve(text("zweiter Versuch"));

  expect(await finished).toMatchObject({ text: "zweiter Versuch" });
});

it("aborts a recognition that did not cover all speech", async () => {
  const running = setup();
  running.push(0, 7);
  running.recognizer.push(7, block());
  const finished = running.recognizer.finish(8, 8, live);
  await flush();
  expect(running.pending[0]?.signal.aborted).toBe(true);
  running.pending[1]?.resolve(text("ganz"));

  expect(await finished).toMatchObject({ text: "ganz", isEarly: false });
  expect(mocks.logged).not.toHaveBeenCalled();
});

it("starts a recognition at a pause and not twice", async () => {
  const { recognizer, pending, push } = setup();

  push(0, 3);
  recognizer.pause(5);
  recognizer.pause(3);
  pending[0]?.resolve(text("pause"));
  await flush();
  recognizer.pause(3);

  expect(pending).toHaveLength(1);
});

it("recognizes a pause that came while a recognition ran", async () => {
  const { recognizer, pending, push } = setup();

  push(0, 9);
  recognizer.pause(9);
  pending[0]?.resolve(text("eins"));
  await flush();

  expect(pending).toHaveLength(2);
  expect(pending[1]?.audio.length).toBeGreaterThan(
    pending[0]?.audio.length ?? 0,
  );
});

it("recognizes again once the audio grew enough while one ran", async () => {
  const { pending, push } = setup();

  push(0, 17);
  pending[0]?.resolve(text("eins"));
  await flush();

  expect(pending).toHaveLength(2);
});

it("does not recognize again when nothing is new", async () => {
  const { recognizer, pending, push } = setup();

  push(0, 7);
  pending[0]?.resolve(text("eins"));
  await flush();
  recognizer.pause(7);

  expect(pending).toHaveLength(1);
});

it("reports a repeated or noisy transcript once or not at all", async () => {
  const { pending, onPartial, push } = setup();

  push(0, 7);
  pending[0]?.resolve(text("eins"));
  await flush();
  push(7, 10);
  pending[1]?.resolve(text("eins"));
  await flush();
  push(17, 20);
  pending[2]?.resolve(text("[Musik]"));
  await flush();
  push(37, 40);
  pending[3]?.resolve(failure("provider_failed"));
  await flush();

  expect(onPartial).toHaveBeenCalledExactlyOnceWith("eins");
});

it("logs a failing recognition but not an aborted one", async () => {
  const { recognizer, pending, push } = setup();

  push(0, 7);
  pending[0]?.reject(new Error("down"));
  await flush();
  expect(mocks.logged).toHaveBeenCalledTimes(1);

  push(7, 10);
  recognizer.discard();
  await flush();

  expect(mocks.logged).toHaveBeenCalledTimes(1);
  expect(pending[1]?.signal.aborted).toBe(true);
});

it("drops a recognition that finishes after the discard", async () => {
  const { recognizer, pending, onPartial, push } = setup(false);

  push(0, 7);
  recognizer.discard();
  recognizer.discard();
  pending[0]?.resolve(text("zu spät"));
  await flush();

  expect(onPartial).not.toHaveBeenCalled();
  expect(recognizer.push(9, block())).toBe(true);
  recognizer.pause(3);
});

it("finishes a discarded utterance as silence", async () => {
  const { recognizer } = setup();

  recognizer.push(0, block());
  recognizer.discard();

  expect(await recognizer.finish(1, 1, live)).toEqual({
    kind: "silent",
    reason: "silence",
  });
});

it("ignores a pause after the end", async () => {
  const { recognizer, pending, push } = setup();

  push(0, 3);
  const finished = recognizer.finish(3, 3, live);
  recognizer.pause(3);
  await flush();
  pending[0]?.resolve(text("hallo"));

  expect(await finished).toMatchObject({ kind: "text" });
  expect(pending).toHaveLength(1);
});

it("reports silence without asking a provider", async () => {
  const { recognizer, pending } = setup();

  recognizer.push(0, block(false));

  expect(await recognizer.finish(1, 1, live)).toEqual({
    kind: "silent",
    reason: "silence",
  });
  expect(pending).toHaveLength(0);
});

it("reports noise a recognizer invented", async () => {
  const { recognizer, pending, push } = setup();

  push(0, 3);
  const finished = recognizer.finish(3, 3, live);
  await flush();
  pending[0]?.resolve(text("Untertitel der Community"));

  expect(await finished).toEqual({ kind: "silent", reason: "noise" });
});

it("fails for a recording that cannot be measured or is too long", async () => {
  const { recognizer, push } = setup();
  push(0, 3);
  mocks.measure.mockReturnValueOnce(null);
  mocks.measure.mockReturnValueOnce({
    durationMs: 60_001,
    activeMs: 1,
    peak: 1,
  });

  expect(await recognizer.finish(3, 3, live)).toEqual({
    kind: "failed",
    code: "invalid",
  });
  expect(await recognizer.finish(3, 3, live)).toEqual({
    kind: "failed",
    code: "invalid",
  });
});

it("waits for missing blocks until they arrive", async () => {
  const { recognizer, pending, push } = setup();

  push(0, 2);
  const finished = recognizer.finish(3, 3, live);
  await vi.advanceTimersByTimeAsync(250);
  recognizer.push(2, block());
  await flush();
  pending[0]?.resolve(text("komplett"));

  expect(await finished).toMatchObject({ text: "komplett" });
  expect(pending[0]?.audio.length).toBe(44 + 3 * BLOCK_BYTES);
});

it("stops waiting at the deadline, a hang-up or a discard", async () => {
  const late = setup();
  late.push(0, 2);
  const lateFinished = late.recognizer.finish(5, 5, live);
  await vi.advanceTimersByTimeAsync(2_500);
  await flush();
  expect(late.pending[0]?.audio.length).toBe(44 + 2 * BLOCK_BYTES);
  late.pending[0]?.resolve(text("teil"));
  expect(await lateFinished).toMatchObject({ text: "teil" });

  const aborted = setup();
  aborted.push(0, 2);
  const controller = new AbortController();
  controller.abort();
  const abortedFinished = aborted.recognizer.finish(5, 5, controller.signal);
  await flush();
  aborted.pending[0]?.resolve(text("abbruch"));
  expect(await abortedFinished).toMatchObject({ text: "abbruch" });

  const dropped = setup();
  dropped.push(0, 2);
  const droppedFinished = dropped.recognizer.finish(5, 5, live);
  await vi.advanceTimersByTimeAsync(150);
  dropped.recognizer.discard();
  expect(await droppedFinished).toEqual({ kind: "silent", reason: "silence" });
});

it("counts a block as empty when it cannot be read back", () => {
  const { recognizer } = setup();
  vi.spyOn(Map.prototype, "get").mockReturnValueOnce(undefined);

  expect(recognizer.push(0, block())).toBe(true);
});

it("keeps the first outcome when a pause names no number of blocks", async () => {
  const { recognizer, pending, onPartial } = setup();

  recognizer.pause(Number.NaN);
  pending[0]?.resolve(text("ohne Zahl"));
  await flush();

  expect(onPartial).toHaveBeenCalledWith("ohne Zahl");
});
