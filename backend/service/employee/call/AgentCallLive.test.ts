import { beforeEach, expect, it, vi } from "vitest";

import { AgentCallLiveCalls } from "./AgentCallLive";

import type { AgentCallLiveDependencies } from "./AgentCallLive";
import type {
  AgentCallRecognition,
  AgentCallRecognizerOptions,
} from "./AgentCallRecognizer";
import type { AgentCallTranscribedUtterance } from "./AgentCallService";
import type {
  AgentCallEvent,
  AgentCallLiveEvent,
} from "@/definition/AgentCall";
import type { User } from "@/definition/User";

interface FakeRecognizer {
  readonly options: AgentCallRecognizerOptions;
  readonly push: ReturnType<typeof vi.fn>;
  readonly pause: ReturnType<typeof vi.fn>;
  readonly discard: ReturnType<typeof vi.fn>;
  readonly finish: ReturnType<typeof vi.fn>;
}

const mocks = vi.hoisted(() => {
  const finishWith: (
    signal: AbortSignal,
  ) => Promise<AgentCallRecognition> = () =>
    Promise.resolve({ kind: "silent", reason: "silence" });
  return {
    logged: vi.fn(),
    instances: [] as FakeRecognizer[],
    isPushAccepted: true,
    finishWith,
  };
});

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("./AgentCallRecognizer", () => ({
  AgentCallRecognizer: class {
    public readonly push = vi.fn(() => mocks.isPushAccepted);
    public readonly pause = vi.fn();
    public readonly discard = vi.fn();
    public readonly finish = vi.fn((...call: [number, number, AbortSignal]) =>
      mocks.finishWith(call[2]),
    );

    public readonly options: AgentCallRecognizerOptions;

    public constructor(options: AgentCallRecognizerOptions) {
      this.options = options;
      mocks.instances.push(this);
    }
  },
}));

const person = { id: "person" } as unknown as User;
const identity = { agentId: "agent", callId: "call-1" };
const blocks = { total: 4, voiced: 3 };

type Script = (
  input: AgentCallTranscribedUtterance,
  emit: (event: AgentCallEvent) => void,
) => Promise<void>;

interface Harness {
  readonly calls: AgentCallLiveCalls;
  readonly sent: AgentCallLiveEvent[];
  readonly send: (event: AgentCallLiveEvent) => void;
  readonly service: {
    readonly transcribedTurn: ReturnType<typeof vi.fn>;
    readonly stopAnswer: ReturnType<typeof vi.fn>;
    readonly reportSpoken: ReturnType<typeof vi.fn>;
    readonly readiness: ReturnType<typeof vi.fn>;
  };
  readonly speakStream: ReturnType<typeof vi.fn>;
  script: Script;
}

function harness(): Harness {
  const sent: AgentCallLiveEvent[] = [];
  const state = { script: (() => Promise.resolve()) as Script };
  const service = {
    transcribedTurn: vi.fn(
      (
        ...call: [
          User,
          AgentCallTranscribedUtterance,
          (event: AgentCallEvent) => void,
        ]
      ) => state.script(call[1], call[2]),
    ),
    stopAnswer: vi.fn(() => Promise.resolve()),
    reportSpoken: vi.fn(() => Promise.resolve()),
    readiness: vi.fn(() => Promise.resolve({ isReady: true })),
  };
  const speakStream = vi.fn();
  const dependencies = {
    service,
    recognition: { transcribe: vi.fn(() => Promise.resolve({ ok: true })) },
    speech: { speakStream },
    now: () => 1000,
  } as unknown as AgentCallLiveDependencies;
  return {
    calls: new AgentCallLiveCalls(dependencies),
    sent,
    send: (event) => sent.push(event),
    service,
    speakStream,
    get script() {
      return state.script;
    },
    set script(script: Script) {
      state.script = script;
    },
  };
}

const text: AgentCallRecognition = {
  kind: "text",
  text: "hello",
  isEarly: true,
  partials: 2,
  finalMs: 10,
};

beforeEach(() => {
  mocks.instances.length = 0;
  mocks.isPushAccepted = true;
  mocks.finishWith = () =>
    Promise.resolve({ kind: "silent", reason: "silence" });
  mocks.logged.mockClear();
  vi.useRealTimers();
});

it("opens a call and tells its readiness", async () => {
  const { calls, sent, send } = harness();

  const handle = await calls.open(person, identity, send);

  expect(sent).toEqual([{ type: "ready", readiness: { isReady: true } }]);
  expect(handle.call).toBeDefined();
});

it("does not tell the readiness to a call that closed meanwhile", async () => {
  const { calls, send, sent, service } = harness();
  let resolveReadiness: (value: unknown) => void = () => undefined;
  service.readiness.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveReadiness = resolve;
    }),
  );

  const opening = calls.open(person, identity, send);
  await calls.open(person, { ...identity, callId: "call-2" }, send);
  resolveReadiness({ isReady: true });
  await opening;

  expect(sent).toHaveLength(1);
});

it("resumes the call of the same ID and replaces one with another ID", async () => {
  const { calls, send, sent } = harness();
  const first = await calls.open(person, identity, send);

  const resumed = await calls.open(person, identity, send);
  const replaced = await calls.open(
    person,
    { ...identity, callId: "call-2" },
    send,
  );

  expect(resumed.call).toBe(first.call);
  expect(replaced.call).not.toBe(first.call);
  expect(sent).toHaveLength(3);
});

it("clears the grace timer of a replaced call", async () => {
  vi.useFakeTimers();
  const { calls, send } = harness();
  const first = await calls.open(person, identity, send);
  first.release();

  await calls.open(person, { ...identity, callId: "call-2" }, send);

  await vi.advanceTimersByTimeAsync(30_000);
  expect(mocks.logged).not.toHaveBeenCalled();
});

it("ends a call whose browser does not come back", async () => {
  vi.useFakeTimers();
  const { calls, send, service } = harness();
  const first = await calls.open(person, identity, send);
  first.call.speech(1);

  first.release();
  first.release();
  await vi.advanceTimersByTimeAsync(20_001);

  const second = await calls.open(person, identity, send);
  expect(second.call).not.toBe(first.call);
  expect(service.stopAnswer).not.toHaveBeenCalled();
});

it("resumes a call that waits for its browser", async () => {
  vi.useFakeTimers();
  const { calls, send } = harness();
  const first = await calls.open(person, identity, send);
  first.release();

  const again = await calls.open(person, identity, send);
  await vi.advanceTimersByTimeAsync(30_000);

  expect(again.call).toBe(first.call);
});

it("keeps a call whose browser came back or was replaced", async () => {
  vi.useFakeTimers();
  const { calls, send } = harness();
  const first = await calls.open(person, identity, send);
  const other = vi.fn();
  await calls.open(person, identity, other);

  first.release();
  await vi.advanceTimersByTimeAsync(30_000);
  const again = await calls.open(person, identity, send);

  expect(again.call).toBe(first.call);
  await again.hangup();
  first.release();
  await vi.advanceTimersByTimeAsync(30_000);
});

it("clears the timer when the person hangs up", async () => {
  vi.useFakeTimers();
  const { calls, send } = harness();
  const handle = await calls.open(person, identity, send);
  handle.release();

  await handle.hangup();
  await handle.hangup();
});

it("logs a failure of the delayed end", async () => {
  vi.useFakeTimers();
  const { calls, send, service } = harness();
  const handle = await calls.open(person, identity, send);
  service.transcribedTurn.mockReturnValue(new Promise(() => undefined));
  mocks.finishWith = () => Promise.resolve(text);
  handle.call.speech(1);
  void handle.call.end(1, blocks);
  await vi.advanceTimersByTimeAsync(0);
  const failure = new Error("sync");
  service.stopAnswer.mockImplementation(() => {
    throw failure;
  });

  handle.release();
  await vi.advanceTimersByTimeAsync(20_001);

  expect(mocks.logged).toHaveBeenCalledWith("AgentCallLive", failure);
});

it("answers a repeated or unknown turn", async () => {
  const { calls, send, sent } = harness();
  const { call } = await calls.open(person, identity, send);
  sent.length = 0;

  await call.end(5, blocks);
  call.speech(1);
  await call.end(1, blocks);
  await call.end(1, blocks);
  call.speech(1);

  expect(sent).toEqual([
    { type: "failed", code: "invalid", turn: 5 },
    { type: "silent", reason: "silence", turn: 1 },
    { type: "duplicate", turn: 1 },
    { type: "duplicate", turn: 1 },
  ]);
});

it("ignores a turn that ends while it is answered", async () => {
  const { calls, send, sent } = harness();
  const { call } = await calls.open(person, identity, send);
  let release: (value: AgentCallRecognition) => void = () => undefined;
  mocks.finishWith = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  call.speech(1);
  sent.length = 0;

  const ending = call.end(1, blocks);
  call.speech(1);
  await call.end(1, blocks);
  release({ kind: "failed", code: "recognition_failed" });
  await ending;

  expect(sent).toEqual([
    { type: "failed", code: "recognition_failed", turn: 1 },
  ]);
});

it("drops older utterances and keeps newer ones when speaking again", async () => {
  const { calls, send } = harness();
  const { call } = await calls.open(person, identity, send);

  call.speech(2);
  call.speech(2);
  call.speech(1);
  const [two, one] = mocks.instances;
  expect(mocks.instances).toHaveLength(2);
  expect(two?.discard).not.toHaveBeenCalled();
  call.speech(3);

  expect(two?.discard).toHaveBeenCalledOnce();
  expect(one?.discard).toHaveBeenCalledOnce();
});

it("forwards audio, pauses and cancels to the utterance", async () => {
  const { calls, send, sent } = harness();
  const { call } = await calls.open(person, identity, send);
  call.audio(1, 0, Buffer.alloc(2));
  call.pause(9, 1);
  call.cancel(9);
  call.speech(1);
  sent.length = 0;

  call.audio(1, 0, Buffer.alloc(2));
  call.pause(1, 2);
  const [recognizer] = mocks.instances;
  call.cancel(1);

  expect(recognizer?.push).toHaveBeenCalledWith(0, Buffer.alloc(2));
  expect(recognizer?.pause).toHaveBeenCalledWith(2);
  expect(recognizer?.discard).toHaveBeenCalledOnce();
  expect(sent).toEqual([]);
});

it("fails an utterance whose audio is refused and ignores later audio", async () => {
  const { calls, send, sent } = harness();
  const { call } = await calls.open(person, identity, send);
  call.speech(1);
  sent.length = 0;
  mocks.isPushAccepted = false;

  call.audio(1, 0, Buffer.alloc(2));
  call.audio(1, 1, Buffer.alloc(2));
  call.speech(1);

  expect(sent).toEqual([
    { type: "failed", code: "invalid", turn: 1 },
    { type: "duplicate", turn: 1 },
  ]);
});

it("ignores audio of an utterance that ended", async () => {
  const { calls, send } = harness();
  const { call } = await calls.open(person, identity, send);
  call.speech(1);
  void call.end(1, blocks);
  const [recognizer] = mocks.instances;

  call.audio(1, 0, Buffer.alloc(2));

  expect(recognizer?.push).not.toHaveBeenCalled();
});

it("sends the partials and recognizes with the wav type", async () => {
  const { calls, send, sent } = harness();
  const { call } = await calls.open(person, identity, send);
  call.speech(1);
  const [recognizer] = mocks.instances;
  const signal = new AbortController().signal;

  recognizer?.options.onPartial("par");
  await recognizer?.options.transcribe(Buffer.alloc(1), signal);

  expect(sent.at(-1)).toEqual({ type: "partial", text: "par", turn: 1 });
  expect(recognizer?.options.now()).toBe(1000);
});

it("reports what the person heard", async () => {
  const { calls, send, service } = harness();
  const { call } = await calls.open(person, identity, send);

  await call.spoken(2, 17);

  expect(service.reportSpoken).toHaveBeenCalledWith(person, {
    agentId: "agent",
    callId: "call-1",
    turn: 2,
    spokenCharacters: 17,
  });
});

it("logs a failed recognition unless the utterance was cancelled", async () => {
  const { calls, send, sent } = harness();
  const { call } = await calls.open(person, identity, send);
  const failure = new Error("recognition");
  mocks.finishWith = () => Promise.reject(failure);
  call.speech(1);
  sent.length = 0;

  await call.end(1, blocks);
  call.speech(2);
  mocks.finishWith = (signal) =>
    new Promise((...callbacks) => {
      signal.addEventListener("abort", () =>
        callbacks[1](new Error("aborted")),
      );
    });
  const ending = call.end(2, blocks);
  call.speech(3);
  await ending;

  expect(mocks.logged).toHaveBeenCalledTimes(1);
  expect(mocks.logged).toHaveBeenCalledWith("AgentCallLive", failure);
  expect(sent).toEqual([
    { type: "failed", code: "recognition_failed", turn: 1 },
  ]);
});

it("sends nothing for a call that closed during the recognition", async () => {
  const { calls, send, sent } = harness();
  const { call } = await calls.open(person, identity, send);
  let release: (value: AgentCallRecognition) => void = () => undefined;
  mocks.finishWith = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  call.speech(1);
  sent.length = 0;

  const ending = call.end(1, blocks);
  const handle = await calls.open(person, { ...identity, callId: "x" }, send);
  sent.length = 0;
  release(text);
  await ending;
  call.speech(2);

  expect(sent).toEqual([]);
  expect(handle.call).not.toBe(call);
});

it("ends a call only once", async () => {
  const { calls, send, sent } = harness();
  const { call } = await calls.open(person, identity, send);
  const closable = call as unknown as { close: () => Promise<void> };

  await closable.close();
  await closable.close();
  sent.length = 0;
  call.speech(1);

  expect(sent).toEqual([]);
  expect(mocks.instances).toHaveLength(0);
});
