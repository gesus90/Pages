import { beforeEach, expect, it, vi } from "vitest";

import { PicaAcpJob } from "./PicaAcpJob";

import type { Mock } from "vitest";
import type { PlanSessionTurn } from "@/backend/agents/AgentPlanExecution";
import type { PicaAcpJobDependencies } from "./PicaAcpJobDependencies";
import type { PicaAcpJobSpecification } from "./PicaAcpJobSpecification";
import type { PicaAcpMessage } from "./PicaAcpSteering";

const h = vi.hoisted(() => {
  const args = new Map<string, unknown[]>();
  const asDouble = <Type>(value: unknown): Type => value as Type;
  const fakeOf = <Name extends string>(...names: Name[]): Record<Name, Mock> =>
    asDouble(Object.fromEntries(names.map((name) => [name, vi.fn()])));
  return {
    args,
    holder: (name: string, fake: object) =>
      class {
        public constructor(...given: unknown[]) {
          args.set(name, given);
          return fake;
        }
      },
    lease: fakeOf("settle"),
    toolSignal: new AbortController().signal,
    journal: fakeOf("record", "note", "text", "drain"),
    usage: fakeOf("recordContext", "recordTokens", "idle"),
    credential: {
      boundTurn: null as number | null,
      ...fakeOf(
        "open",
        "requireLease",
        "bind",
        "usage",
        "write",
        "revoke",
        "settle",
        "close",
      ),
    },
    answerOutput: fakeOf("runId", "stageImages", "discard"),
    answerStore: fakeOf("store", "steer"),
    selections: fakeOf("select"),
    prompt: fakeOf("read"),
    steering: fakeOf(
      "isAccepting",
      "accept",
      "settle",
      "next",
      "answered",
      "stopIntake",
      "close",
    ),
    toolTurns: fakeOf("catalog", "bind", "rebind", "reserve", "activate"),
    thread: fakeOf("reset", "ended"),
    updates: fakeOf("answer", "endAdapterTurn"),
    module: fakeOf(
      "createContext",
      "openSession",
      "outcomeOf",
      "requireCompleted",
      "logStart",
      "logEnd",
      "logResult",
      "logCaught",
      "savedSession",
      "consumed",
      "sessionPromptInput",
      "followUpPromptInput",
      "continuedBrief",
      "steerText",
    ),
  };
});
const m = h.module;

vi.mock("@/backend/agents/runtime/RuntimeExecutionContext", () => ({
  createRuntimeExecutionContext: h.module.createContext,
}));
vi.mock("@/backend/logging/DatabaseLogMetrics", () => ({
  withDatabaseLogMetrics: (task: (metrics: unknown) => unknown) =>
    task({ finish: () => "metrics" }),
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: h.module.logCaught,
  withLogContext: (...given: [unknown, () => unknown]) => given[1](),
}));
vi.mock("./PicaAcpContent", () => ({
  continuedPicaBrief: h.module.continuedBrief,
  picaSteerText: h.module.steerText,
}));
vi.mock("./PicaAcpJobInputs", () => ({
  followUpPromptInput: h.module.followUpPromptInput,
  sessionPromptInput: h.module.sessionPromptInput,
}));
vi.mock("./PicaAcpJournal", () => ({
  PicaAcpJournal: h.holder("journal", h.journal),
}));
vi.mock("./PicaAcpCredential", () => ({
  PicaAcpCredential: h.holder("credential", h.credential),
}));
vi.mock("./PicaAcpUsage", () => ({
  PicaAcpUsage: h.holder("usage", h.usage),
}));
vi.mock("./PicaAcpCloseout", () => ({
  attemptPicaCloseoutStep: async (task: () => Promise<void>) => task(),
  consumePicaAcpAnswer: h.module.consumed,
  savePicaAcpSession: h.module.savedSession,
}));
vi.mock("./PicaAcpAnswerOutput", () => ({
  PicaAcpAnswerOutput: h.holder("answerOutput", h.answerOutput),
}));
vi.mock("./PicaAcpAnswerStore", () => ({
  PicaAcpAnswerStore: h.holder("answerStore", h.answerStore),
}));
vi.mock("./PicaAcpSelections", () => ({
  PicaAcpSelections: h.holder("selections", h.selections),
}));
vi.mock("./PicaAcpSteering", () => ({
  PicaAcpSteering: h.holder("steering", h.steering),
}));
vi.mock("./PicaAcpToolTurns", () => ({
  PicaAcpToolTurns: h.holder(
    "toolTurns",
    Object.assign(h.toolTurns, { signal: h.toolSignal }),
  ),
}));
vi.mock("./PicaAcpThreadWatch", () => ({
  PicaAcpThreadWatch: h.holder("thread", h.thread),
}));
vi.mock("./PicaAcpTurnResult", () => ({
  logPicaJobEnd: h.module.logEnd,
  logPicaJobStart: h.module.logStart,
  logPicaRunnerResult: h.module.logResult,
  picaAcpOutcome: h.module.outcomeOf,
  requireCompleted: h.module.requireCompleted,
  turnBeganEvent: (turn: number, origin: string, messageId: string) => ({
    kind: "turn",
    turn,
    origin,
    messageId,
  }),
}));
vi.mock("./PicaAcpPrompt", () => ({
  PicaAcpPrompt: h.holder("prompt", h.prompt),
}));
vi.mock("./PicaAcpJobUpdates", () => ({
  createPicaAcpUpdates: (target: unknown) => {
    h.args.set("updates", [target]);
    return h.updates;
  },
}));
vi.mock("./PicaAcpPoolOpening", () => ({
  openPicaSession: h.module.openSession,
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function turnOf(fields: Record<string, unknown> = {}): PlanSessionTurn {
  return doubleOf<PlanSessionTurn>({
    output: "out",
    failure: null,
    errorCode: null,
    effective: { model: "m" },
    ...fields,
  });
}

interface SessionDouble {
  turn: Promise<PlanSessionTurn>;
  steer?: Mock;
  next?: Mock;
  cancelTool?: Mock;
  close: Mock;
}

function sessionOf(fields: Partial<SessionDouble> = {}): SessionDouble {
  return {
    turn: Promise.resolve(turnOf()),
    close: vi.fn(async () => ({ isConfirmed: true })),
    ...fields,
  };
}

const message = doubleOf<PicaAcpMessage>({
  id: "m0",
  text: "hi",
  attachments: [],
});

function jobOf(
  dependencyFields: Record<string, unknown> = {},
  specificationFields: Record<string, unknown> = {},
): {
  dependencies: PicaAcpJobDependencies;
  specification: PicaAcpJobSpecification;
  job: PicaAcpJob;
} {
  const dependencies = doubleOf<PicaAcpJobDependencies>({
    jobs: { finish: vi.fn(async () => undefined) },
    steers: { select: vi.fn(), answer: vi.fn(async () => undefined) },
    bridge: { open: vi.fn(() => h.lease) },
    sessions: {},
    access: { requireUser: vi.fn(async () => undefined) },
    plans: {},
    attachments: {},
    ...dependencyFields,
  });
  const specification = doubleOf<PicaAcpJobSpecification>({
    id: "j1",
    actor: { id: "u1" },
    sessionId: "s1",
    agent: { connection: { id: "c1" }, supportsImages: true },
    run: { runner: {}, options: { access: "safe" } },
    directory: "/d",
    message,
    brief: { id: "brief" },
    resumeSessionId: null,
    gate: async (task: () => Promise<unknown>) => task(),
    ...specificationFields,
  });
  return {
    dependencies,
    specification,
    job: new PicaAcpJob(dependencies, specification),
  };
}

function callbackOf<Callback>(name: string, index: number): Callback {
  return doubleOf<Callback>(h.args.get(name)?.[index]);
}

function requestOf(): {
  prepare?: (afterSequence: number | null) => Promise<number>;
  observer: { started: () => void; identified: (sessionId: string) => void };
  hasBridgeMcp: boolean;
  input: (start?: unknown) => unknown;
  turn: () => unknown;
} {
  return doubleOf(m.openSession.mock.calls.at(-1)?.[0]);
}

function updateTarget(): {
  context: () => { signal: AbortSignal; authorize: () => Promise<void> };
  onSteering: (canSteer: boolean) => void;
  onPromptEnded: (turn: number) => void;
} {
  return callbackOf("updates", 0);
}

beforeEach(() => {
  vi.resetAllMocks();
  h.args.clear();
  h.credential.boundTurn = null;
  h.credential.bind.mockImplementation((turn: number | null) => {
    h.credential.boundTurn = turn;
  });
  h.credential.requireLease.mockReturnValue(h.lease);
  h.credential.usage.mockReturnValue("credential");
  h.answerOutput.runId.mockImplementation((turn: number) => `run${turn}`);
  h.answerStore.store.mockResolvedValue("a1");
  h.prompt.read.mockResolvedValue({ items: ["item"], blocks: [{ b: 1 }] });
  h.steering.isAccepting.mockReturnValue(true);
  h.steering.accept.mockResolvedValue("accepted");
  h.steering.next.mockResolvedValue(null);
  h.toolTurns.catalog.mockResolvedValue(["tool"]);
  h.toolTurns.bind.mockReturnValue("bound");
  h.toolTurns.rebind.mockReturnValue("rebound");
  h.toolTurns.reserve.mockReturnValue("reserved");
  h.toolTurns.activate.mockReturnValue(true);
  h.updates.answer.mockReturnValue("partial");
  m.createContext.mockImplementation(
    async (input: { signal: AbortSignal }) => ({
      signal: input.signal,
      authorize: vi.fn(async () => undefined),
    }),
  );
  m.openSession.mockImplementation(async () => sessionOf());
  m.outcomeOf.mockReturnValue({ state: "failed", errorCode: "boom" });
  m.steerText.mockImplementation((text: string) => `steer:${text}`);
  m.continuedBrief.mockReturnValue({ id: "continued" });
  m.sessionPromptInput.mockReturnValue("session-input");
  m.followUpPromptInput.mockReturnValue("follow-input");
});

it("keeps the stopped answer written so far", async () => {
  m.outcomeOf.mockReturnValue({ state: "stopped", errorCode: null });
  m.openSession.mockRejectedValue(new Error("stop"));
  const { job } = jobOf();

  await job.run(new AbortController().signal);

  expect(h.answerStore.store).toHaveBeenCalledWith(1, "partial", {
    isStopped: true,
  });
});

it("stores no stopped answer without text", async () => {
  m.outcomeOf.mockReturnValue({ state: "stopped", errorCode: null });
  m.openSession.mockRejectedValue(new Error("stop"));
  h.updates.answer.mockReturnValue("  ");
  const { job } = jobOf();

  await job.run(new AbortController().signal);

  expect(h.answerStore.store).not.toHaveBeenCalled();
});

it("does not close the workspace when the session end is unconfirmed", async () => {
  const workspaceClosed = vi.fn(async () => undefined);
  m.openSession.mockResolvedValue(
    sessionOf({ close: vi.fn(async () => ({ isConfirmed: false })) }),
  );
  const { job } = jobOf({ workspaceClosed });

  await job.run(new AbortController().signal);

  expect(workspaceClosed).not.toHaveBeenCalled();
});

it("closes the workspace after a confirmed session end", async () => {
  const workspaceClosed = vi.fn(async () => undefined);
  const { job } = jobOf({ workspaceClosed });

  await job.run(new AbortController().signal);

  expect(workspaceClosed).toHaveBeenCalledTimes(1);
});

it("saves the agent session the adapter identified", async () => {
  m.openSession.mockImplementation(
    async (request: ReturnType<typeof requestOf>) => {
      request.observer.started();
      request.observer.identified("native");
      return sessionOf();
    },
  );
  const { job, dependencies, specification } = jobOf();

  await job.run(new AbortController().signal);
  requestOf().observer.identified("later");

  expect(m.savedSession).toHaveBeenCalledWith(
    dependencies,
    specification,
    "native",
  );
});

it("names the turn stage when the turn fails after the session was identified", async () => {
  m.openSession.mockImplementation(
    async (request: ReturnType<typeof requestOf>) => {
      request.observer.identified("native");
      return sessionOf({ turn: Promise.reject(new Error("turn")) });
    },
  );
  const { job } = jobOf();

  await job.run(new AbortController().signal);

  expect(m.outcomeOf).toHaveBeenCalledWith(
    expect.any(Error),
    expect.objectContaining({ stage: "turn" }),
  );
});

it("opens a session of the job alone without a prepare step", async () => {
  const { job } = jobOf();
  await job.run(new AbortController().signal);
  const request = requestOf();

  expect(request.prepare).toBeUndefined();
  expect(request.hasBridgeMcp).toBe(false);
  expect(request.input("pooled")).toBe("session-input");
  expect(m.sessionPromptInput).toHaveBeenCalledWith(
    {
      message,
      brief: { id: "brief" },
      resumeSessionId: null,
      pooled: "pooled",
    },
    expect.objectContaining({ userId: "u1" }),
  );
  expect(request.turn()).toBe("follow-input");
  expect(m.followUpPromptInput).toHaveBeenCalledWith(
    message,
    expect.objectContaining({ userId: "u1" }),
  );
});

it("exposes the context and authorization to the prompt inputs", async () => {
  const { job } = jobOf();
  await job.run(new AbortController().signal);
  requestOf().turn();
  const sources = doubleOf<{
    context: () => unknown;
    authorize: () => Promise<void>;
  }>(m.followUpPromptInput.mock.calls[0]?.[1]);

  expect(sources.context()).toBe(updateTarget().context());
  await expect(sources.authorize()).resolves.toBeUndefined();
});

it("prepares a new session with the conversation turn", async () => {
  const prepareTurn = vi.fn(async () => ({
    text: "prepared",
    attachments: [],
    throughSequence: 9,
  }));
  const { job } = jobOf(
    {},
    {
      prepareTurn,
      run: { runner: { hasBridgeMcp: true }, options: {} },
    },
  );
  await job.run(new AbortController().signal);
  const request = requestOf();

  await expect(request.prepare?.(5)).resolves.toBe(9);
  request.input();

  expect(request.hasBridgeMcp).toBe(true);
  expect(prepareTurn).toHaveBeenCalledWith(5);
  expect(m.sessionPromptInput.mock.lastCall?.[0].message).toMatchObject({
    text: "prepared",
  });
});

it("prepares a continued session as resumed with a continued brief", async () => {
  const prepareTurn = vi.fn(async () => ({
    text: "prepared",
    attachments: [],
    throughSequence: 3,
  }));
  const { job } = jobOf({}, { prepareTurn, resumeSessionId: "r1" });
  await job.run(new AbortController().signal);
  const request = requestOf();

  await request.prepare?.(1);
  request.input();

  expect(prepareTurn).toHaveBeenCalledWith(1, true);
  expect(m.continuedBrief).toHaveBeenCalledWith({ id: "brief" });
  expect(m.sessionPromptInput).toHaveBeenLastCalledWith(
    expect.objectContaining({
      brief: { id: "continued" },
      resumeSessionId: "r1",
    }),
    expect.anything(),
  );
  expect(h.journal.record).toHaveBeenCalledWith({
    kind: "session",
    isResumed: true,
  });
});
