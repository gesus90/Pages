import { beforeEach, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentCallLiveCalls } from "./AgentCallLive";

import type { AgentCallLiveDependencies } from "./AgentCallLive";
import type { AgentCallRecognition } from "./AgentCallRecognizer";
import type { AgentCallTranscribedUtterance } from "./AgentCallService";
import type {
  AgentCallEvent,
  AgentCallLiveEvent,
  AgentCallPhraseEvent,
  AgentCallTimings,
} from "@/definition/AgentCall";
import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => ({
  logged: vi.fn(),
  finish: (): Promise<AgentCallRecognition> =>
    Promise.resolve({ kind: "silent", reason: "silence" }),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("./AgentCallRecognizer", () => ({
  AgentCallRecognizer: class {
    public readonly push = vi.fn(() => true);
    public readonly pause = vi.fn();
    public readonly discard = vi.fn();
    public readonly finish = vi.fn(() => mocks.finish());
  },
}));

const person = { id: "person" } as unknown as User;
const identity = { agentId: "agent", callId: "call-1" };
const blocks = { total: 4, voiced: 3 };

interface Sink {
  readonly begin: (
    format: Omit<AgentCallPhraseEvent, "type" | "index" | "text">,
  ) => void;
  readonly block: (audio: Buffer) => void;
}

type SpeakStream = (
  request: { readonly text: string },
  sink: Sink,
) => Promise<{ readonly ok: true }>;

type Script = (
  input: AgentCallTranscribedUtterance,
  emit: (event: AgentCallEvent) => void,
) => Promise<void>;

function setup(script: Script): {
  calls: AgentCallLiveCalls;
  sent: AgentCallLiveEvent[];
  send: (event: AgentCallLiveEvent) => void;
  speakStream: Mock<SpeakStream>;
  stopAnswer: ReturnType<typeof vi.fn>;
} {
  const sent: AgentCallLiveEvent[] = [];
  const stopAnswer = vi.fn(() => Promise.resolve());
  const speakStream = vi.fn<SpeakStream>();
  const dependencies = {
    service: {
      transcribedTurn: (
        ...call: [
          User,
          AgentCallTranscribedUtterance,
          (event: AgentCallEvent) => void,
        ]
      ) => script(call[1], call[2]),
      stopAnswer,
      reportSpoken: vi.fn(),
      readiness: vi.fn(() => Promise.resolve({})),
    },
    recognition: { transcribe: vi.fn() },
    speech: { speakStream },
    now: () => 1000,
  } as unknown as AgentCallLiveDependencies;
  return {
    calls: new AgentCallLiveCalls(dependencies),
    sent,
    send: (event) => sent.push(event),
    speakStream,
    stopAnswer,
  };
}

const text: AgentCallRecognition = {
  kind: "text",
  text: "hello",
  isEarly: true,
  partials: 2,
  finalMs: 10,
};

interface TestPhrase {
  readonly index: number;
  readonly text: string;
  readonly signal: AbortSignal;
  readonly markAudio: Mock;
}

function phrase(
  index: number,
  signal = new AbortController().signal,
): TestPhrase {
  return { index, text: `phrase ${String(index)}`, signal, markAudio: vi.fn() };
}

beforeEach(() => {
  mocks.finish = () => Promise.resolve(text);
  vi.useRealTimers();
});

it("answers a recognized utterance with its timings", async () => {
  let timings: unknown;
  const { calls, send, sent } = setup((input, emit) => {
    timings = input.extraTimings?.();
    emit({ type: "transcript", text: "hello" });
    return Promise.resolve();
  });
  const { call } = await calls.open(person, identity, send);
  call.speech(1);
  sent.length = 0;

  await call.end(1, blocks);

  expect(timings).toEqual({
    partials: 2,
    isEarlyFinal: true,
    bufferedPhrases: 0,
  });
  expect(sent).toEqual([{ type: "transcript", text: "hello", turn: 1 }]);
});

it("streams the audio of a phrase and closes it", async () => {
  const pcm = phrase(0);
  const whole = phrase(1);
  const empty = phrase(1);
  const { calls, send, sent, speakStream } = setup(async (input) => {
    const speak = input.speaker({
      voiceId: "v",
      speedTenths: 12,
    });
    await speak(pcm);
    await speak(whole);
    await input.speaker(null)({ ...empty, text: "empty" });
  });
  speakStream.mockImplementation((request, sink) => {
    if (request.text === "phrase 0") {
      sink.begin({
        mimeType: "audio/pcm",
        sampleRate: 1000,
        channels: 1,
        playbackRate: 1,
      });
      sink.block(Buffer.alloc(40));
      sink.block(Buffer.alloc(40));
    } else if (request.text === "phrase 1") {
      sink.begin({
        mimeType: "audio/wav",
        sampleRate: 0,
        channels: 0,
        playbackRate: 1,
      });
      sink.block(Buffer.alloc(8));
    }
    return Promise.resolve({ ok: true });
  });
  const { call } = await calls.open(person, identity, send);
  call.speech(1);
  sent.length = 0;

  await call.end(1, blocks);

  expect(speakStream).toHaveBeenCalledWith(
    expect.objectContaining({ voiceId: "v", speedTenths: 12 }),
    expect.anything(),
  );
  expect(speakStream).toHaveBeenCalledWith(
    expect.objectContaining({ voiceId: null, speedTenths: 10 }),
    expect.anything(),
  );
  expect(pcm.markAudio).toHaveBeenCalledOnce();
  expect(sent.map((event) => event.type)).toEqual([
    "phrase",
    "audio",
    "audio",
    "phraseEnd",
    "phrase",
    "audio",
    "phraseEnd",
  ]);
  expect(sent[3]).toMatchObject({ type: "phraseEnd", blocks: 2 });
});

it("sends no audio of an aborted phrase and no end of it", async () => {
  const controller = new AbortController();
  const aborted = phrase(0, controller.signal);
  const { calls, send, sent, speakStream } = setup(async (input) => {
    await input.speaker(null)(aborted);
    controller.abort();
    await input.speaker(null)(phrase(1, controller.signal));
  });
  speakStream.mockImplementation((...call) => {
    const sink = call[1];
    sink.begin({
      mimeType: "audio/pcm",
      sampleRate: 0,
      channels: 1,
      playbackRate: 1,
    });
    controller.abort();
    sink.block(Buffer.alloc(4));
    return Promise.resolve({ ok: true });
  });
  const { call } = await calls.open(person, identity, send);
  call.speech(1);
  sent.length = 0;

  await call.end(1, blocks);

  expect(sent.map((event) => event.type)).toEqual(["phrase"]);
  expect(speakStream).toHaveBeenCalledOnce();
});

it("holds a phrase back until the browser played the one before", async () => {
  const waits: string[] = [];
  const { calls, send, speakStream } = setup(async (input) => {
    await input.speaker(null)(phrase(3));
    waits.push("three");
  });
  speakStream.mockResolvedValue({ ok: true });
  const { call } = await calls.open(person, identity, send);
  call.speech(1);

  const ending = call.end(1, blocks);
  await new Promise((resolve) => setTimeout(resolve, 5));
  call.played(2, 5);
  call.played(1, 0);
  call.played(1, 0);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(waits).toEqual([]);
  call.played(1, 1);
  await ending;

  expect(waits).toEqual(["three"]);
});

it("starts a phrase after the expected playing time without a confirmation", async () => {
  vi.useFakeTimers();
  const { calls, send, speakStream } = setup(async (input) => {
    const speak = input.speaker(null);
    await speak(phrase(0));
    await speak(phrase(2));
  });
  speakStream.mockImplementation((...call) => {
    const sink = call[1];
    sink.begin({
      mimeType: "audio/pcm",
      sampleRate: 1000,
      channels: 1,
      playbackRate: 1,
    });
    sink.block(Buffer.alloc(2000));
    return Promise.resolve({ ok: true });
  });
  const { call } = await calls.open(person, identity, send);
  call.speech(1);

  const ending = call.end(1, blocks);
  await vi.advanceTimersByTimeAsync(0);
  expect(speakStream).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2_600);
  await ending;

  expect(speakStream).toHaveBeenCalledTimes(2);
});

it("does not wait for a phrase of an answer that was stopped", async () => {
  const { calls, send, speakStream, stopAnswer } = setup(async (input) => {
    const controller = new AbortController();
    const waiting = input.speaker(null)(phrase(5, controller.signal));
    controller.abort();
    await waiting;
    await input.speaker(null)(phrase(6, controller.signal));
    await new Promise<void>((resolve) => {
      input.signal.addEventListener("abort", () => resolve());
    });
  });
  const { call } = await calls.open(person, identity, send);
  call.speech(1);

  const ending = call.end(1, blocks);
  await new Promise((resolve) => setTimeout(resolve, 5));
  call.speech(2);
  await ending;

  expect(speakStream).not.toHaveBeenCalled();
  expect(stopAnswer).toHaveBeenCalledWith(person, "agent");
});

it("keeps an answer that is newer than the new utterance", async () => {
  const { calls, send, stopAnswer } = setup(
    () => new Promise<void>(() => undefined),
  );
  const { call } = await calls.open(person, identity, send);
  call.speech(5);
  void call.end(5, blocks);
  await new Promise((resolve) => setTimeout(resolve, 5));

  call.speech(2);
  call.speech(5);

  expect(stopAnswer).not.toHaveBeenCalled();
  await call.played(9, 0);
});

it("drops the audio of a replaced answer but keeps its other events", async () => {
  const state: { emit?: (event: AgentCallEvent) => void } = {};
  const { calls, send, sent } = setup((input, emit) => {
    state.emit = emit;
    return new Promise<void>((resolve) => {
      input.signal.addEventListener("abort", () => resolve());
    });
  });
  const { call } = await calls.open(person, identity, send);
  call.speech(1);
  const ending = call.end(1, blocks);
  await new Promise((resolve) => setTimeout(resolve, 5));
  call.speech(2);
  await ending;
  sent.length = 0;

  state.emit?.({ type: "phraseEnd", index: 0, blocks: 1 });
  state.emit?.({ type: "done", timings: {} as unknown as AgentCallTimings });
  const sentBeforeClose = sent.length;
  await call.spoken(1, 0);
  const closable = call as unknown as { close: () => Promise<void> };
  await closable.close();
  state.emit?.({ type: "done", timings: {} as unknown as AgentCallTimings });

  expect(sent).toEqual([{ type: "done", timings: {}, turn: 1 }]);
  expect(sentBeforeClose).toBe(1);
});

it("logs a failing stop of the answer when the call closes", async () => {
  const failure = new Error("stop");
  const { calls, send, stopAnswer } = setup(
    () => new Promise<void>(() => undefined),
  );
  stopAnswer.mockRejectedValue(failure);
  const handle = await calls.open(person, identity, send);
  handle.call.speech(1);
  void handle.call.end(1, blocks);
  await new Promise((resolve) => setTimeout(resolve, 5));

  await handle.hangup();

  expect(mocks.logged).toHaveBeenCalledWith("AgentCallLive", failure);
});
