import { expect, it, vi } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";
import { ChatError } from "@/backend/error/ChatErrors";

import { AgentCallService } from "./AgentCallService";

import type {
  AgentCallDependencies,
  AgentCallTranscribedUtterance,
} from "./AgentCallService";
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

function transcribed(
  overrides: Partial<AgentCallTranscribedUtterance> = {},
): AgentCallTranscribedUtterance {
  return {
    agentId: "agent-1",
    callId: "call-1",
    turn: 1,
    text: " Hallo ",
    startedAt: 50,
    signal: new AbortController().signal,
    speaker: vi.fn().mockReturnValue(vi.fn()),
    ...overrides,
  };
}

function events(emit: Setup["emit"]): unknown[] {
  return emit.mock.calls.map((call) => call[0]);
}

it("answers a transcribed utterance", async () => {
  const { service, emit, sessions } = setup();
  const extraTimings = vi.fn().mockReturnValue({ live: 7 });
  const speaker = vi.fn().mockReturnValue(vi.fn());

  await service.transcribedTurn(
    person,
    transcribed({ extraTimings, speaker }),
    emit,
  );

  expect(sessions.startVoiceTurn).toHaveBeenCalledWith(
    person,
    expect.objectContaining({ text: "Hallo" }),
  );
  expect(speaker).toHaveBeenCalledWith({ voiceId: "v", speedTenths: 12 });
  expect(events(emit)).toEqual([
    { type: "transcript", text: "Hallo" },
    { type: "done", timings: { total: 5, live: 7 } },
  ]);
});

it("refuses a transcribed utterance in every early case", async () => {
  const { service, emit, messages, speech, sessions } = setup();

  messages.findByClientId.mockResolvedValueOnce({ id: "m" });
  await service.transcribedTurn(person, transcribed(), emit);
  speech.readiness.mockResolvedValueOnce({
    isConfigured: false,
    isVoiceMissing: false,
    path: "x",
  });
  await service.transcribedTurn(person, transcribed(), emit);
  mocks.noise.mockReturnValueOnce("noise");
  await service.transcribedTurn(person, transcribed(), emit);
  const aborted = new AbortController();
  speech.readiness.mockImplementationOnce(async () => {
    aborted.abort();
    return { isConfigured: true, isVoiceMissing: false, path: "x" };
  });
  await service.transcribedTurn(
    person,
    transcribed({ signal: aborted.signal }),
    emit,
  );

  expect(events(emit)).toEqual([
    { type: "duplicate" },
    { type: "failed", code: "synthesis_not_configured" },
    { type: "silent", reason: "noise" },
  ]);
  expect(sessions.startVoiceTurn).not.toHaveBeenCalled();
});

it("reports a busy agent and failures of the turn", async () => {
  const { service, emit, sessions } = setup();

  sessions.startVoiceTurn.mockResolvedValueOnce(false);
  await service.transcribedTurn(person, transcribed(), emit);
  sessions.startVoiceTurn.mockRejectedValueOnce(
    new ChatError("messageAlreadySent"),
  );
  await service.transcribedTurn(person, transcribed(), emit);
  sessions.startVoiceTurn.mockRejectedValueOnce(
    new ChatError("tooLong" as never),
  );
  await service.transcribedTurn(person, transcribed(), emit);
  sessions.startVoiceTurn.mockRejectedValueOnce(new AgentEmployeeError("busy"));
  await service.transcribedTurn(person, transcribed(), emit);
  sessions.startVoiceTurn.mockRejectedValueOnce(
    new AgentEmployeeError("invalidInput"),
  );
  await service.transcribedTurn(person, transcribed(), emit);
  sessions.startVoiceTurn.mockRejectedValueOnce(
    new AgentEmployeeError("stopped"),
  );
  await service.transcribedTurn(person, transcribed(), emit);

  const outcomes = events(emit).filter(
    (event) => (event as { type: string }).type !== "transcript",
  );
  expect(outcomes).toEqual([
    { type: "failed", code: "agent_busy" },
    { type: "duplicate" },
    { type: "failed", code: "agent_unavailable" },
    { type: "failed", code: "agent_busy" },
    { type: "failed", code: "invalid" },
    { type: "failed", code: "agent_unavailable" },
  ]);
  expect(mocks.logged).toHaveBeenCalled();
});

it("reports a failure before the turn starts", async () => {
  const { service, emit, sessions } = setup();
  sessions.voiceOf.mockResolvedValue(null);

  await service.transcribedTurn(person, transcribed(), emit);

  expect(events(emit)).toEqual([{ type: "failed", code: "agent_unavailable" }]);
});

it("stays silent when a failing turn was cancelled", async () => {
  const { service, emit, sessions } = setup();
  const controller = new AbortController();
  sessions.startVoiceTurn.mockImplementationOnce(async () => {
    controller.abort();
    throw new Error("cancelled");
  });

  await service.transcribedTurn(
    person,
    transcribed({ signal: controller.signal }),
    emit,
  );

  expect(events(emit)).toEqual([{ type: "transcript", text: "Hallo" }]);
});

it("does not announce done for a failed or cancelled answer", async () => {
  const { service, emit } = setup();

  mocks.turnInit = () => ({ failedStep: "synthesis_failed" });
  await service.transcribedTurn(person, transcribed(), emit);
  mocks.turnInit = () => ({});
  const controller = new AbortController();
  mocks.turnInit = () => ({
    finish: async (): Promise<void> => controller.abort(),
  });
  await service.transcribedTurn(
    person,
    transcribed({ signal: controller.signal, turn: 2 }),
    emit,
  );

  expect(
    events(emit).filter((e) => (e as { type: string }).type === "done"),
  ).toEqual([]);
  expect(mocks.event.mock.lastCall?.[0]).toMatchObject({
    metadata: { isInterrupted: true },
  });
});

it("stops the session of a cancelled answer and logs a failing stop", async () => {
  const { service, emit, sessions } = setup();
  const controller = new AbortController();
  sessions.stop.mockRejectedValueOnce(new Error("stop"));
  mocks.turnInit = () => ({
    finish: async (): Promise<void> => {
      controller.abort();
      await Promise.resolve();
    },
  });

  await service.transcribedTurn(
    person,
    transcribed({ signal: controller.signal }),
    emit,
  );
  await Promise.resolve();

  expect(sessions.stop).toHaveBeenCalledWith(person, "agent-1");
  expect(mocks.logged).toHaveBeenCalled();
});

it("stops at once when the signal ended while starting", async () => {
  const { service, emit, sessions } = setup();
  const controller = new AbortController();
  sessions.startVoiceTurn.mockImplementationOnce(async () => {
    controller.abort();
    return true;
  });

  await service.transcribedTurn(
    person,
    transcribed({ signal: controller.signal }),
    emit,
  );

  expect(sessions.stop).toHaveBeenCalledTimes(1);
});

function hangingTurn(sessions: ReturnType<typeof setup>["sessions"]): void {
  sessions.startVoiceTurn.mockImplementationOnce(
    (starter: User, input: { signal: AbortSignal }) =>
      new Promise<boolean>((resolve) => {
        input.signal.addEventListener("abort", () => resolve(true), {
          once: true,
        });
      }),
  );
}

it("lets a new turn stop the running one", async () => {
  const { service, emit, sessions } = setup();
  hangingTurn(sessions);
  const first = service.transcribedTurn(person, transcribed(), emit);
  await vi.waitFor(() => expect(sessions.startVoiceTurn).toHaveBeenCalled());

  await service.transcribedTurn(person, transcribed({ turn: 2 }), emit);
  await first;

  expect(sessions.stop).toHaveBeenCalled();
  expect(
    events(emit).filter((e) => (e as { type: string }).type === "done"),
  ).toHaveLength(1);
});

it("stops the running answer on request", async () => {
  const { service, emit, sessions } = setup();

  await service.stopAnswer(person, "agent-1");
  expect(sessions.stop).not.toHaveBeenCalled();

  hangingTurn(sessions);
  const running = service.transcribedTurn(person, transcribed(), emit);
  await vi.waitFor(() => expect(sessions.startVoiceTurn).toHaveBeenCalled());
  await service.stopAnswer(person, "agent-1");
  await running;

  expect(sessions.stop).toHaveBeenCalledWith(person, "agent-1");
});

it("aborts the turn when the request signal ends", async () => {
  const { service, emit, sessions } = setup();
  const request = new AbortController();
  hangingTurn(sessions);
  const running = service.transcribedTurn(
    person,
    transcribed({ signal: request.signal }),
    emit,
  );
  await vi.waitFor(() => expect(sessions.startVoiceTurn).toHaveBeenCalled());

  request.abort();
  await running;

  expect(sessions.stop).toHaveBeenCalled();
});

it("releases the settle marker even if its executor never ran", async () => {
  const { service, sessions } = setup();
  const NativePromise = globalThis.Promise;
  class SkippedExecutor<T> extends NativePromise<T> {
    public constructor() {
      super(() => undefined);
    }
  }
  const emit = vi.fn((event: AgentCallEvent): void => {
    if (event.type === "transcript") globalThis.Promise = SkippedExecutor;
  });
  sessions.startVoiceTurn.mockImplementationOnce(async () => {
    globalThis.Promise = NativePromise;
    return true;
  });

  try {
    await service.transcribedTurn(person, transcribed(), emit);
  } finally {
    globalThis.Promise = NativePromise;
  }

  expect(emit).toHaveBeenCalledWith({
    type: "done",
    timings: { total: 5 },
  });
});

it("keeps the running answer on a report about another call or turn", async () => {
  const { service, emit, sessions } = setup();
  const request = new AbortController();
  hangingTurn(sessions);
  const running = service.transcribedTurn(
    person,
    transcribed({ signal: request.signal }),
    emit,
  );
  await vi.waitFor(() => expect(sessions.startVoiceTurn).toHaveBeenCalled());

  await service.stopAnswer(person, "agent-1", { callId: "other", turn: 1 });
  await service.stopAnswer(person, "agent-1", { callId: "call-1", turn: 2 });
  expect(sessions.stop).not.toHaveBeenCalled();

  await service.stopAnswer(person, "agent-1", { callId: "call-1", turn: 1 });
  await running;
  expect(sessions.stop).toHaveBeenCalledOnce();
});

it("starts nothing for a turn that ended before its work began", async () => {
  const { service, emit, sessions } = setup();

  await service.transcribedTurn(
    person,
    transcribed({ signal: AbortSignal.abort() }),
    emit,
  );
  const request = new AbortController();
  const replaced = service.transcribedTurn(
    person,
    transcribed({ turn: 2 }),
    emit,
  );
  const waiting = service.transcribedTurn(
    person,
    transcribed({ turn: 3, signal: request.signal }),
    emit,
  );
  request.abort();
  await Promise.all([replaced, waiting]);

  expect(sessions.startVoiceTurn).not.toHaveBeenCalled();
  expect(emit).not.toHaveBeenCalled();
});

it("starts no agent turn when the caller left while the voice was read", async () => {
  const { service, emit, sessions } = setup();
  const request = new AbortController();
  const voice = { voiceId: "v", speedTenths: 10 };
  sessions.voiceOf
    .mockResolvedValueOnce(voice)
    .mockImplementationOnce(async () => {
      request.abort();
      return voice;
    });

  await service.transcribedTurn(
    person,
    transcribed({ signal: request.signal }),
    emit,
  );

  expect(sessions.startVoiceTurn).not.toHaveBeenCalled();
  expect(emit).not.toHaveBeenCalled();
});
