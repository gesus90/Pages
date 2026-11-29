import { beforeEach, expect, it, vi } from "vitest";

import { PicaAcpJobError } from "@/backend/error/PicaAcpJobError";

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

interface LiveAnswerDouble {
  start: Mock;
  journaled: Mock;
  cancelTools: Mock;
  confirmModel: Mock | undefined;
  thought: Mock;
}

function liveAnswerOf(fields: Record<string, unknown> = {}): LiveAnswerDouble {
  return {
    start: vi.fn(),
    journaled: vi.fn(),
    cancelTools: vi.fn(),
    confirmModel: vi.fn(),
    thought: vi.fn(),
    ...fields,
  };
}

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

it("replaces an agent session that cannot be resumed", async () => {
  const first = sessionOf({
    turn: Promise.resolve(turnOf({ errorCode: "acp_session_resume_failed" })),
  });
  m.openSession.mockResolvedValueOnce(first).mockResolvedValueOnce(sessionOf());
  const { job } = jobOf({}, { resumeSessionId: "r1" });

  await job.run(new AbortController().signal);

  expect(first.close).toHaveBeenCalled();
  expect(h.toolTurns.rebind).toHaveBeenCalledWith(
    expect.anything(),
    h.lease,
    message,
  );
  expect(h.credential.write).toHaveBeenCalledWith("rebound");
  expect(m.openSession).toHaveBeenCalledTimes(2);
  expect(h.journal.record).toHaveBeenCalledWith({
    kind: "session",
    isResumed: false,
  });
});

it("keeps a resumed session that failed for another reason", async () => {
  m.openSession.mockResolvedValue(
    sessionOf({ turn: Promise.resolve(turnOf({ errorCode: "other" })) }),
  );
  m.requireCompleted.mockImplementation(() => {
    throw new PicaAcpJobError("providerFailed");
  });
  const { job } = jobOf({}, { resumeSessionId: "r1" });

  await job.run(new AbortController().signal);

  expect(m.openSession).toHaveBeenCalledTimes(1);
  expect(h.answerStore.store).not.toHaveBeenCalled();
});

it("skips the model confirmation of a failed turn", async () => {
  const live = liveAnswerOf();
  m.openSession.mockResolvedValue(
    sessionOf({ turn: Promise.resolve(turnOf({ failure: "timeout" })) }),
  );
  const { job } = jobOf({ liveAnswer: live });

  await job.run(new AbortController().signal);

  expect(live.confirmModel).not.toHaveBeenCalled();
});

it("works with a live answer that cannot confirm a model", async () => {
  const live = liveAnswerOf({ confirmModel: undefined });
  const { job } = jobOf({ liveAnswer: live });

  await job.run(new AbortController().signal);

  expect(h.answerStore.store).toHaveBeenCalled();
});

it("keeps the credential of a turn that errored with a code", async () => {
  m.openSession.mockResolvedValue(
    sessionOf({ turn: Promise.resolve(turnOf({ errorCode: "x" })) }),
  );
  const live = liveAnswerOf();
  const { job } = jobOf({ liveAnswer: live });

  await job.run(new AbortController().signal);

  expect(live.confirmModel).not.toHaveBeenCalled();
});

it("answers a queued message in a follow-up turn", async () => {
  const queued = doubleOf<PicaAcpMessage>({ id: "m2", text: "more" });
  const live = liveAnswerOf();
  const next = vi.fn(async (...given: unknown[]) =>
    turnOf({ output: "second", given }),
  );
  m.openSession.mockResolvedValue(sessionOf({ next }));
  h.steering.next
    .mockResolvedValueOnce({ origin: "pages", message: queued })
    .mockResolvedValueOnce(null);
  const { job, dependencies } = jobOf({ liveAnswer: live });

  await job.run(new AbortController().signal);

  expect(next.mock.calls[0]?.[0]).toBe("follow-input");
  expect(next.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal);
  expect(next.mock.calls[0]?.[2]).toHaveProperty("identified");
  expect(h.journal.record).toHaveBeenCalledWith({
    kind: "turn",
    turn: 2,
    origin: "followUp",
    messageId: "m2",
  });
  expect(h.answerStore.store).toHaveBeenLastCalledWith(2, "second", {});
  expect(dependencies.steers.answer).toHaveBeenCalledWith("m2", "a1");
  expect(h.steering.answered).toHaveBeenCalledWith("m2");
});

it("fails a follow-up turn when the session cannot continue", async () => {
  const queued = doubleOf<PicaAcpMessage>({ id: "m2", text: "more" });
  h.steering.next.mockResolvedValueOnce({ origin: "pages", message: queued });
  const { job } = jobOf();

  await job.run(new AbortController().signal);

  expect(m.outcomeOf.mock.calls[0]?.[0]).toBeInstanceOf(PicaAcpJobError);
  expect(m.outcomeOf.mock.calls[0]?.[1]).toMatchObject({ stage: "followUp" });
});

it("follows the turn the adapter started on its own", async () => {
  const queued = doubleOf<PicaAcpMessage>({ id: "m2", text: "more" });
  h.steering.next
    .mockResolvedValueOnce({ origin: "adapter", message: queued })
    .mockResolvedValueOnce(null);
  h.credential.bind.mockImplementation(() => {
    h.credential.boundTurn = 2;
  });
  const { job } = jobOf();

  await job.run(new AbortController().signal);

  expect(h.thread.ended).toHaveBeenCalled();
  expect(h.credential.revoke).toHaveBeenCalled();
  expect(h.usage.recordTokens).toHaveBeenCalledWith(2, null);
  expect(h.updates.endAdapterTurn).toHaveBeenCalled();
  expect(h.thread.reset).toHaveBeenCalled();
  expect(h.answerStore.store).toHaveBeenLastCalledWith(2, "partial", {});
});

it("keeps a credential that belongs to another turn", async () => {
  const queued = doubleOf<PicaAcpMessage>({ id: "m2", text: "more" });
  h.steering.next
    .mockResolvedValueOnce({ origin: "adapter", message: queued })
    .mockResolvedValueOnce(null);
  h.credential.bind.mockImplementation(() => {
    h.credential.boundTurn = 99;
  });
  const { job } = jobOf();

  await job.run(new AbortController().signal);

  expect(h.thread.ended).toHaveBeenCalled();
  expect(h.usage.recordTokens).toHaveBeenCalledWith(2, null);
});
