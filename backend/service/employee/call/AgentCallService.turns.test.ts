import { expect, it, vi } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";
import { AGENT_CALL_MAXIMUM_UTTERANCE_MS } from "@/definition/AgentCall";

import { AgentCallService } from "./AgentCallService";

import type { AgentCallDependencies } from "./AgentCallService";
import type { AgentCallEvent } from "@/definition/AgentCall";
import type { User } from "@/definition/User";

type Mock = ReturnType<typeof vi.fn<(...args: never[]) => unknown>>;

const mocks = vi.hoisted(() => ({
  logged: vi.fn(),
  event: vi.fn(),
  measure: vi.fn(),
  silent: vi.fn(),
  noise: vi.fn(),
  liveOpen: vi.fn(),
  liveArguments: [] as unknown[],
  turns: [] as { options: Record<string, unknown> }[],
  turnInit: (): Record<string, unknown> => ({}),
}));

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logged,
  logEvent: mocks.event,
}));
vi.mock("./AgentCallAudio", () => ({
  measureUtterance: mocks.measure,
  isSilentUtterance: mocks.silent,
  noiseReasonOf: mocks.noise,
}));
vi.mock("./AgentCallLive", () => ({
  AgentCallLiveCalls: class {
    public open = mocks.liveOpen;

    public constructor(dependencies: unknown) {
      mocks.liveArguments.push(dependencies);
    }
  },
}));
vi.mock("./AgentCallTurn", () => ({
  AgentCallTurn: class {
    public readonly options: Record<string, unknown>;
    public sentences: unknown[] = [];
    public storedMessages = new Map<number, string>();
    public failedStep: string | null = null;
    public reportedCount = 0;
    public segment: number | null = null;
    public length: number | null = null;

    public constructor(options: Record<string, unknown>) {
      this.options = options;
      Object.assign(this, mocks.turnInit());
      mocks.turns.push(this);
    }

    public finish = async (): Promise<void> => undefined;

    /** Marks the transcript. */
    public markTranscript(): void {}

    /** Gives fixed timings. */
    public timings(): Record<string, number> {
      return { total: 5 };
    }

    /** Gives the configured last segment. */
    public lastSegmentOf(): number | null {
      return this.segment;
    }

    /** Gives the configured length. */
    public lengthOf(): number | null {
      return this.length;
    }
  },
}));

const person = { id: "p1" } as unknown as User;
const wav = Buffer.from("wav");

interface Setup {
  readonly service: AgentCallService;
  readonly sessions: Record<
    "startVoiceTurn" | "stop" | "directSessionId" | "voiceOf",
    Mock
  >;
  readonly recognition: Record<"transcribe" | "path", Mock>;
  readonly speech: Record<"speak" | "speakStream" | "readiness", Mock>;
  readonly messages: Record<
    "findByClientId" | "findMessage" | "replaceAnswerContent",
    Mock
  >;
  readonly emit: ReturnType<typeof vi.fn<(event: AgentCallEvent) => void>>;
}

function setup(overrides: Partial<AgentCallDependencies> = {}): Setup {
  mocks.turns.length = 0;
  mocks.liveArguments.length = 0;
  mocks.turnInit = () => ({});
  mocks.measure.mockReturnValue({ durationMs: 1000 });
  mocks.silent.mockReturnValue(false);
  mocks.noise.mockReturnValue(null);
  const sessions = {
    startVoiceTurn: vi.fn().mockResolvedValue(true),
    stop: vi.fn().mockResolvedValue(undefined),
    directSessionId: vi.fn().mockResolvedValue("sess"),
    voiceOf: vi.fn().mockResolvedValue({ voiceId: "v", speedTenths: 12 }),
  };
  const recognition = {
    transcribe: vi.fn().mockResolvedValue({ ok: true, text: " hello " }),
    path: vi.fn().mockResolvedValue("streaming"),
  };
  const speech = {
    speak: vi.fn().mockResolvedValue({
      ok: true,
      mimeType: "audio/mpeg",
      playbackRate: 1,
      audio: Buffer.from("abc"),
    }),
    speakStream: vi.fn(),
    readiness: vi.fn().mockResolvedValue({
      isConfigured: true,
      isVoiceMissing: false,
      path: "buffered",
    }),
  };
  const messages = {
    findByClientId: vi.fn().mockResolvedValue(null),
    findMessage: vi.fn(),
    replaceAnswerContent: vi.fn().mockResolvedValue(undefined),
  };
  const service = new AgentCallService({
    sessions,
    recognition,
    speech,
    messages,
    now: () => 100,
    ...overrides,
  });
  const emit = vi.fn<(event: AgentCallEvent) => void>();
  return { service, sessions, recognition, speech, messages, emit };
}

interface UtteranceInput {
  readonly agentId: string;
  readonly callId: string;
  readonly turn: number;
  readonly audio: Buffer;
  readonly signal: AbortSignal;
}

function utterance(overrides: Partial<UtteranceInput> = {}): UtteranceInput {
  return {
    agentId: "agent-1",
    callId: "call-1",
    turn: 1,
    audio: wav,
    signal: new AbortController().signal,
    ...overrides,
  };
}

function events(emit: Setup["emit"]): unknown[] {
  return emit.mock.calls.map((call) => call[0]);
}

it("opens the live path only for well formed identifiers", async () => {
  const { service } = setup();
  mocks.liveOpen.mockResolvedValue("handle");
  const send = vi.fn();

  await expect(
    service.openLive(person, { agentId: "bad id", callId: "c" }, send),
  ).rejects.toMatchObject({ code: "invalidInput" });
  await expect(
    service.openLive(person, { agentId: "a", callId: "" }, send),
  ).rejects.toBeInstanceOf(AgentEmployeeError);
  expect(
    await service.openLive(person, { agentId: "a", callId: "c" }, send),
  ).toBe("handle");
  expect(mocks.liveArguments).toHaveLength(1);
});

it("reports the readiness of a call", async () => {
  const { service, sessions, recognition, speech } = setup();

  expect(await service.readiness("a")).toEqual({
    recognition: "ready",
    synthesis: "ready",
    isVoiceMissing: false,
    recognitionPath: "streaming",
    synthesisPath: "buffered",
  });
  recognition.path.mockResolvedValue(null);
  speech.readiness.mockResolvedValue({
    isConfigured: false,
    isVoiceMissing: true,
    path: "x",
  });
  expect(await service.readiness("a")).toMatchObject({
    recognition: "not_configured",
    synthesis: "not_configured",
    recognitionPath: "buffered",
  });
  sessions.voiceOf.mockResolvedValue(null);
  await expect(service.readiness("a")).rejects.toMatchObject({
    code: "notFound",
  });
});

it("refuses malformed utterances", async () => {
  const { service, emit } = setup();

  for (const bad of [
    { agentId: "bad id" },
    { callId: "bad id" },
    { turn: 1.5 },
    { turn: 0 },
  ])
    await service.turn(person, utterance(bad), emit);

  expect(events(emit)).toEqual(
    Array(4).fill({ type: "failed", code: "invalid" }),
  );
});

it("answers a recorded utterance with transcript, sentences and done", async () => {
  const { service, emit, recognition, sessions, speech } = setup();
  mocks.turnInit = () => ({ sentences: [{}, {}], reportedCount: 2 });

  await service.turn(person, utterance(), emit);

  expect(recognition.transcribe).toHaveBeenCalledWith(
    expect.objectContaining({ mimeType: "audio/wav" }),
  );
  expect(sessions.startVoiceTurn).toHaveBeenCalledWith(
    person,
    expect.objectContaining({
      agentId: "agent-1",
      text: "hello",
      clientMessageId: "call-call-1-1",
    }),
  );
  expect(events(emit)).toEqual([
    { type: "transcript", text: "hello" },
    { type: "done", timings: { total: 5 } },
  ]);
  expect(mocks.event.mock.lastCall?.[0]).toMatchObject({
    metadata: { sentences: 2, reportedSentences: 2, isInterrupted: false },
  });

  const speak = mocks.turns[0]?.options.speak as (
    phrase: unknown,
  ) => Promise<unknown>;
  const markAudio = vi.fn();
  const phrase = {
    index: 3,
    text: "Hi.",
    signal: new AbortController().signal,
    markAudio,
  };
  expect(await speak(phrase)).toEqual({ ok: true });
  expect(markAudio).toHaveBeenCalled();
  expect(speech.speak).toHaveBeenCalledWith(
    expect.objectContaining({ voiceId: "v", speedTenths: 12 }),
  );
  expect(events(emit).at(-1)).toMatchObject({
    type: "sentence",
    index: 3,
    audio: Buffer.from("abc").toString("base64"),
  });
});

it("speaks with the default voice and keeps failures and aborts quiet", async () => {
  const { service, emit, sessions, speech } = setup();
  sessions.voiceOf
    .mockResolvedValueOnce({ voiceId: "v", speedTenths: 10 })
    .mockResolvedValueOnce(null);
  await service.turn(person, utterance(), emit);
  const speak = mocks.turns[0]?.options.speak as (
    phrase: unknown,
  ) => Promise<unknown>;
  const signal = new AbortController().signal;
  const phrase = { index: 0, text: "t", signal, markAudio: vi.fn() };

  await speak(phrase);
  expect(speech.speak).toHaveBeenCalledWith(
    expect.objectContaining({ voiceId: null, speedTenths: 10 }),
  );

  const failure = { ok: false, code: "failed" };
  speech.speak.mockResolvedValueOnce(failure);
  expect(await speak(phrase)).toBe(failure);

  const controller = new AbortController();
  controller.abort();
  const count = emit.mock.calls.length;
  expect(await speak({ ...phrase, signal: controller.signal })).toEqual({
    ok: true,
  });
  expect(emit.mock.calls).toHaveLength(count);
});

it("uses the monotonic clock by default", async () => {
  const { service, emit } = setup({ now: undefined });

  await service.turn(person, utterance(), emit);

  expect(mocks.turns[0]?.options.startedAt).toEqual(expect.any(Number));
});

it("answers duplicate for a stored turn", async () => {
  const { service, emit, messages, sessions } = setup();
  messages.findByClientId.mockResolvedValue({ id: "m" });

  await service.turn(person, utterance(), emit);
  expect(events(emit)).toEqual([{ type: "duplicate" }]);

  sessions.directSessionId.mockResolvedValue(null);
  emit.mockClear();
  await service.turn(person, utterance(), emit);
  expect(events(emit)).not.toContainEqual({ type: "duplicate" });
});

it("reports missing recognition or synthesis", async () => {
  const { service, emit, recognition, speech } = setup();

  recognition.path.mockResolvedValue(null);
  await service.turn(person, utterance(), emit);
  recognition.path.mockResolvedValue("p");
  speech.readiness.mockResolvedValue({
    isConfigured: false,
    isVoiceMissing: false,
    path: "x",
  });
  await service.turn(person, utterance(), emit);

  expect(events(emit)).toEqual([
    { type: "failed", code: "recognition_not_configured" },
    { type: "failed", code: "synthesis_not_configured" },
  ]);
});

it("rejects unusable and silent recordings", async () => {
  const { service, emit } = setup();

  mocks.measure.mockReturnValueOnce(null);
  await service.turn(person, utterance(), emit);
  mocks.measure.mockReturnValueOnce({
    durationMs: AGENT_CALL_MAXIMUM_UTTERANCE_MS + 1,
  });
  await service.turn(person, utterance(), emit);
  mocks.silent.mockReturnValueOnce(true);
  await service.turn(person, utterance(), emit);

  expect(events(emit)).toEqual([
    { type: "failed", code: "invalid" },
    { type: "failed", code: "invalid" },
    { type: "silent", reason: "silence" },
  ]);
});

it("handles recognition failures, noise and abort", async () => {
  const { service, emit, recognition, sessions } = setup();

  recognition.transcribe.mockResolvedValueOnce({
    ok: false,
    code: "not_configured",
  });
  await service.turn(person, utterance(), emit);
  recognition.transcribe.mockResolvedValueOnce({ ok: false, code: "other" });
  await service.turn(person, utterance(), emit);
  recognition.transcribe.mockResolvedValueOnce({ ok: true, text: "..." });
  mocks.noise.mockReturnValueOnce("noise");
  await service.turn(person, utterance(), emit);
  const controller = new AbortController();
  recognition.transcribe.mockImplementationOnce(async () => {
    controller.abort();
    return { ok: true, text: "x" };
  });
  await service.turn(person, utterance({ signal: controller.signal }), emit);

  expect(events(emit)).toEqual([
    { type: "failed", code: "recognition_not_configured" },
    { type: "failed", code: "recognition_failed" },
    { type: "silent", reason: "noise" },
  ]);
  expect(sessions.startVoiceTurn).not.toHaveBeenCalled();
});

it("stays silent when a failing step ended because the turn was cancelled", async () => {
  const { service, emit, recognition } = setup();
  const controller = new AbortController();
  recognition.transcribe.mockImplementationOnce(async () => {
    controller.abort();
    throw new Error("cancelled");
  });

  await service.turn(person, utterance({ signal: controller.signal }), emit);

  expect(events(emit)).toEqual([]);
});
