import { expect, it, vi } from "vitest";

import { AGENT_CALL_INTERRUPTION_MARKER } from "@/definition/AgentCall";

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

async function reported(
  init: Record<string, unknown>,
  message: unknown,
  spokenCharacters: number,
  options: { skipStore?: boolean } = {},
): Promise<Setup> {
  const context = setup();
  mocks.turnInit = () => init;
  if (options.skipStore)
    context.sessions.directSessionId
      .mockResolvedValueOnce("sess")
      .mockResolvedValueOnce("sess")
      .mockResolvedValue(null);
  context.messages.findMessage.mockResolvedValue(message);
  await context.service.transcribedTurn(person, transcribed(), context.emit);
  await context.service.reportSpoken(person, {
    agentId: "agent-1",
    callId: "call-1",
    turn: 1,
    spokenCharacters,
  });
  return context;
}

const sentence = {
  turn: 1,
  segment: 2,
  start: 0,
  end: 10,
  speechLength: 10,
};
const base = {
  sentences: [sentence],
  segment: 2,
  length: 10,
  storedMessages: new Map([[1, "m1"]]),
};
const assistant = (content: string): { role: string; content: string } => ({
  role: "assistant",
  content,
});

it("marks the place where the speech of an answer ended", async () => {
  const { messages } = await reported(base, assistant("hello world"), 5);

  expect(messages.findMessage).toHaveBeenCalledWith("sess", "m1");
  expect(messages.replaceAnswerContent).toHaveBeenCalledWith(
    "sess",
    "m1",
    `hello${AGENT_CALL_INTERRUPTION_MARKER}world`.trim(),
  );
});

it("cuts the marker at word boundaries and text edges", async () => {
  const start = await reported(base, assistant("hello world"), 0);
  expect(start.messages.replaceAnswerContent.mock.calls[0]?.[2]).toBe(
    `${AGENT_CALL_INTERRUPTION_MARKER}hello world`.trim(),
  );

  const long = {
    ...base,
    sentences: [{ ...sentence, speechLength: 100 }],
  };
  const end = await reported(long, assistant("hello world"), 99);
  expect(end.messages.replaceAnswerContent.mock.calls[0]?.[2]).toBe(
    `hello world${AGENT_CALL_INTERRUPTION_MARKER}`.trim(),
  );

  const exact = {
    ...base,
    sentences: [{ ...sentence, end: 11, speechLength: 11 }],
    length: 11,
  };
  const space = await reported(exact, assistant("hello world"), 5);
  expect(space.messages.replaceAnswerContent.mock.calls[0]?.[2]).toBe(
    `hello${AGENT_CALL_INTERRUPTION_MARKER}world`.trim(),
  );

  const none = await reported(base, assistant("helloworld"), 5);
  expect(none.messages.replaceAnswerContent.mock.calls[0]?.[2]).toBe(
    `${AGENT_CALL_INTERRUPTION_MARKER}helloworld`.trim(),
  );
});

it("changes nothing when the report does not fit the stored answer", async () => {
  const cases: [Record<string, unknown>, unknown, number][] = [
    [base, assistant("hello world"), 50],
    [{ ...base, segment: 9 }, assistant("hello world"), 5],
    [{ ...base, storedMessages: new Map() }, assistant("hello world"), 5],
    [{ ...base, length: null }, assistant("hello world"), 5],
    [{ ...base, length: 0 }, assistant("hello world"), 5],
    [base, null, 5],
    [base, { role: "user", content: "x" }, 5],
    [base, assistant(`a${AGENT_CALL_INTERRUPTION_MARKER}b`), 5],
  ];
  for (const [init, message, spoken] of cases) {
    const { messages } = await reported(init, message, spoken);

    expect(messages.replaceAnswerContent).not.toHaveBeenCalled();
  }
});

it("ignores unknown and repeated reports", async () => {
  const { service, messages } = await reported(
    base,
    assistant("hello world"),
    5,
  );

  await service.reportSpoken(person, {
    agentId: "agent-1",
    callId: "call-1",
    turn: 1,
    spokenCharacters: 5,
  });
  await service.reportSpoken(person, {
    agentId: "agent-1",
    callId: "other",
    turn: 1,
    spokenCharacters: 5,
  });

  expect(messages.replaceAnswerContent).toHaveBeenCalledTimes(1);
});

it("keeps no turn without a direct session", async () => {
  const { service, emit, sessions, messages } = setup();
  mocks.turnInit = () => base;
  messages.findMessage.mockResolvedValue(assistant("hello world"));
  sessions.directSessionId.mockResolvedValue(null);

  await service.transcribedTurn(person, transcribed(), emit);
  await service.reportSpoken(person, {
    agentId: "agent-1",
    callId: "call-1",
    turn: 1,
    spokenCharacters: 5,
  });

  expect(messages.replaceAnswerContent).not.toHaveBeenCalled();
});

it("remembers only the newest finished turns", async () => {
  const { service, emit, messages } = setup();
  mocks.turnInit = () => base;
  messages.findMessage.mockResolvedValue(assistant("hello world"));

  for (let turn = 1; turn <= 201; turn += 1)
    await service.transcribedTurn(person, transcribed({ turn }), emit);
  const report = (turn: number): Promise<void> =>
    service.reportSpoken(person, {
      agentId: "agent-1",
      callId: "call-1",
      turn,
      spokenCharacters: 5,
    });
  await report(1);
  expect(messages.replaceAnswerContent).not.toHaveBeenCalled();
  await report(201);

  expect(messages.replaceAnswerContent).toHaveBeenCalledTimes(1);
});

it("settles a kept turn that has no pending marker", async () => {
  const { service, sessions, messages } = setup();
  const keep: unknown = Reflect.get(service, "keep");
  sessions.directSessionId.mockResolvedValue("sess");
  messages.findMessage.mockResolvedValue(assistant("hello world"));
  if (typeof keep !== "function") throw new Error("keep is missing");

  await Reflect.apply(keep, service, [
    person,
    { agentId: "x", callId: "c", turn: 1 },
    {
      sentences: base.sentences,
      storedMessages: base.storedMessages,
      lastSegmentOf: (): number => 2,
      lengthOf: (): number => 10,
    },
  ]);
  await service.reportSpoken(person, {
    agentId: "agent-1",
    callId: "c",
    turn: 1,
    spokenCharacters: 5,
  });

  expect(messages.findMessage).toHaveBeenCalledWith("sess", "m1");
});

const probe = Buffer.from("probe");

function interruption(
  context: Setup,
  signal: AbortSignal = new AbortController().signal,
): Promise<string | null> {
  return context.service.recognizeInterruption(
    person,
    "agent-1",
    probe,
    signal,
  );
}

it("recognizes a short excerpt of an interruption", async () => {
  const context = setup();

  await expect(interruption(context)).resolves.toBe("hello");
  expect(context.sessions.directSessionId).toHaveBeenCalledWith(
    "agent-1",
    "p1",
  );
});

it("refuses a malformed agent, recording or length of an excerpt", async () => {
  const context = setup();
  const refusal = { code: "invalidInput" };

  await expect(
    context.service.recognizeInterruption(
      person,
      "no id",
      probe,
      new AbortController().signal,
    ),
  ).rejects.toMatchObject(refusal);
  mocks.measure.mockReturnValueOnce(null);
  await expect(interruption(context)).rejects.toMatchObject(refusal);
  mocks.measure.mockReturnValueOnce({ durationMs: 3_600_000 });
  await expect(interruption(context)).rejects.toMatchObject(refusal);
  expect(context.recognition.transcribe).not.toHaveBeenCalled();
});

it("asks no provider for silence, a cancel or a call without a chat", async () => {
  const context = setup();

  await expect(interruption(context, AbortSignal.abort())).resolves.toBeNull();
  mocks.silent.mockReturnValueOnce(true);
  await expect(interruption(context)).resolves.toBeNull();
  context.sessions.directSessionId.mockResolvedValueOnce(null);
  await expect(interruption(context)).resolves.toBeNull();
  const cancel = new AbortController();
  context.sessions.directSessionId.mockImplementationOnce(async () => {
    cancel.abort();
    return "sess";
  });
  await expect(interruption(context, cancel.signal)).resolves.toBeNull();

  expect(context.recognition.transcribe).not.toHaveBeenCalled();
});

it("hears no interruption in a failed, cancelled or noisy excerpt", async () => {
  const context = setup();

  context.recognition.transcribe.mockResolvedValueOnce({ ok: false });
  await expect(interruption(context)).resolves.toBeNull();
  const cancel = new AbortController();
  context.recognition.transcribe.mockImplementationOnce(async () => {
    cancel.abort();
    return { ok: true, text: "stop" };
  });
  await expect(interruption(context, cancel.signal)).resolves.toBeNull();
  mocks.noise.mockReturnValueOnce("noise");
  await expect(interruption(context)).resolves.toBeNull();
});
