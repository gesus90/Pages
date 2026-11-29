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

interface Deferred<Value> {
  readonly promise: Promise<Value>;
  readonly resolve: (value: Value) => void;
}

function deferred<Value>(): Deferred<Value> {
  let resolve: (value: Value) => void = () => undefined;
  const promise = new Promise<Value>((onResolve) => {
    resolve = onResolve;
  });
  return { promise, resolve };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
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

function callbackOf<Callback>(name: string, index: number): Callback {
  return doubleOf<Callback>(h.args.get(name)?.[index]);
}

function steeringHost(): {
  status: (messageId: string, status: string) => Promise<void>;
  isTurnRunning: () => boolean;
  deliver: (message: PicaAcpMessage) => Promise<string>;
} {
  return callbackOf("steering", 0);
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

interface RunningJob {
  readonly job: PicaAcpJob;
  readonly dependencies: PicaAcpJobDependencies;
  readonly turn: Deferred<PlanSessionTurn>;
  readonly session: SessionDouble;
  readonly finished: Promise<void>;
}

async function startRunning(
  dependencyFields: Record<string, unknown> = {},
  sessionFields: Partial<SessionDouble> = {},
): Promise<RunningJob> {
  const turn = deferred<PlanSessionTurn>();
  const session = sessionOf({ turn: turn.promise, ...sessionFields });
  m.openSession.mockResolvedValue(session);
  const { job, dependencies } = jobOf(dependencyFields);
  const finished = job.run(new AbortController().signal);
  await vi.waitFor(() =>
    expect(h.journal.record).toHaveBeenCalledWith({
      kind: "phase",
      phase: "running",
    }),
  );
  await flush();
  return { job, dependencies, turn, session, finished };
}

async function finishRunning(running: RunningJob): Promise<void> {
  running.turn.resolve(turnOf());
  await running.finished;
}

it("cancels the running tool call and tells the live answer", async () => {
  const live = liveAnswerOf();
  const cancelTool = vi.fn(async () => true);
  const running = await startRunning({ liveAnswer: live }, { cancelTool });

  await expect(running.job.cancelTool()).resolves.toBe(true);

  expect(cancelTool).toHaveBeenCalledWith(expect.stringContaining("Werkzeug"));
  expect(live.cancelTools).toHaveBeenCalled();
  await finishRunning(running);
});

it("reports a tool call the agent did not cancel", async () => {
  const live = liveAnswerOf();
  const cancelTool = vi.fn(async () => false);
  const running = await startRunning({ liveAnswer: live }, { cancelTool });

  await expect(running.job.cancelTool()).resolves.toBe(false);

  expect(live.cancelTools).not.toHaveBeenCalled();
  await finishRunning(running);
});

it("cancels a tool call without a live answer", async () => {
  const running = await startRunning(
    {},
    { cancelTool: vi.fn(async () => true) },
  );

  await expect(running.job.cancelTool()).resolves.toBe(true);
  await finishRunning(running);
});

it("cannot cancel a tool call without cancel support or a session", async () => {
  const { job } = jobOf();
  await expect(job.cancelTool()).resolves.toBe(false);

  const running = await startRunning();
  await expect(running.job.cancelTool()).resolves.toBe(false);
  await finishRunning(running);
});

async function startResting(
  sessionFields: Partial<SessionDouble>,
): Promise<{ job: PicaAcpJob; finished: Promise<void>; end: () => void }> {
  const next = deferred<null>();
  h.steering.next.mockReturnValue(next.promise);
  m.openSession.mockResolvedValue(sessionOf(sessionFields));
  const { job } = jobOf();
  const finished = job.run(new AbortController().signal);
  await vi.waitFor(() => expect(h.steering.next).toHaveBeenCalled());
  return { job, finished, end: () => next.resolve(null) };
}

it("cannot cancel a tool call while no turn runs", async () => {
  const cancelTool = vi.fn(async () => true);
  const resting = await startResting({ cancelTool });

  await expect(resting.job.cancelTool()).resolves.toBe(false);

  expect(cancelTool).not.toHaveBeenCalled();
  resting.end();
  await resting.finished;
});

it("delivers nothing when the session cannot steer or no turn runs", async () => {
  const running = await startRunning();
  await expect(steeringHost().deliver(message)).resolves.toBe("inactive");
  await finishRunning(running);

  const resting = await startResting({ steer: vi.fn() });
  await expect(steeringHost().deliver(message)).resolves.toBe("inactive");
  resting.end();
  await resting.finished;
});

it("injects a steer into the running turn", async () => {
  const steer = vi.fn(async () => "injected");
  const running = await startRunning({}, { steer });

  await expect(steeringHost().deliver(message)).resolves.toBe("injected");

  expect(steer).toHaveBeenCalledWith([
    { type: "text", text: "steer:hi\n\ncredential" },
    { b: 1 },
  ]);
  expect(h.toolTurns.reserve).toHaveBeenCalled();
  expect(h.toolTurns.activate).toHaveBeenCalledWith(
    expect.anything(),
    h.lease,
    message,
    null,
  );
  expect(h.credential.bind).toHaveBeenLastCalledWith(1);
  expect(h.selections.select).toHaveBeenCalledWith("m0", ["item"]);
  await finishRunning(running);
});

it("follows a turn the adapter started for a steer", async () => {
  const live = liveAnswerOf();
  const steer = vi.fn(async () => "startedNewTurn");
  const running = await startRunning({ liveAnswer: live }, { steer });

  await expect(steeringHost().deliver(message)).resolves.toBe("startedNewTurn");
  expect(h.credential.bind).toHaveBeenLastCalledWith(2);
  expect(live.start).toHaveBeenCalledWith(2);
  expect(h.selections.select).toHaveBeenCalled();

  h.credential.revoke.mockClear();
  await finishRunning(running);
});

it("starts a steer of an adapter turn without a live answer", async () => {
  const steer = vi.fn(async () => "startedNewTurn");
  const running = await startRunning({}, { steer });

  await expect(steeringHost().deliver(message)).resolves.toBe("startedNewTurn");
  await finishRunning(running);
});

it("revokes the credential of a steer the adapter did not take", async () => {
  const steer = vi.fn(async () => "promptRequired");
  const running = await startRunning({}, { steer });
  h.credential.revoke.mockClear();

  await expect(steeringHost().deliver(message)).resolves.toBe("promptRequired");

  expect(h.credential.revoke).toHaveBeenCalledTimes(1);
  expect(h.selections.select).not.toHaveBeenCalled();
  await finishRunning(running);
});

it("fails a steer when the prompt ended while it was sent", async () => {
  const steer = vi.fn(async () => {
    updateTarget().onPromptEnded(0);
    updateTarget().onPromptEnded(1);
    return "injected";
  });
  const running = await startRunning({}, { steer });

  await expect(steeringHost().deliver(message)).resolves.toBe("failed");

  expect(h.selections.select).not.toHaveBeenCalled();
  await finishRunning(running);
});

it("ignores a prompt end outside of a steer", async () => {
  const running = await startRunning();
  updateTarget().onPromptEnded(1);
  await finishRunning(running);
  expect(h.answerStore.store).toHaveBeenCalled();
});

it("fails a steer whose credential cannot be activated", async () => {
  h.toolTurns.activate.mockReturnValue(false);
  const steer = vi.fn(async () => "injected");
  const running = await startRunning({}, { steer });
  h.credential.revoke.mockClear();

  await expect(steeringHost().deliver(message)).resolves.toBe("failed");

  expect(h.credential.revoke).toHaveBeenCalledTimes(1);
  await finishRunning(running);
});

it("sends nothing when the turn ended while the credential was reserved", async () => {
  const steer = vi.fn(async () => "injected");
  const running = await startRunning({}, { steer });
  h.lease.settle.mockImplementation(async () => {
    running.turn.resolve(turnOf());
    await flush();
  });
  h.credential.revoke.mockClear();

  await expect(steeringHost().deliver(message)).resolves.toBe("inactive");

  expect(steer).not.toHaveBeenCalled();
  expect(h.credential.revoke).toHaveBeenCalled();
  await running.finished;
});

it("delivers nothing when the turn ended while the message was read", async () => {
  const steer = vi.fn(async () => "injected");
  const running = await startRunning({}, { steer });
  h.prompt.read.mockImplementation(async () => {
    running.turn.resolve(turnOf());
    await flush();
    return { items: [], blocks: [] };
  });

  await expect(steeringHost().deliver(message)).resolves.toBe("inactive");

  expect(steer).not.toHaveBeenCalled();
  await running.finished;
});

it("revokes the credential when sending a steer fails", async () => {
  const steer = vi.fn(async () => {
    throw new Error("send failed");
  });
  const running = await startRunning({}, { steer });
  h.credential.revoke.mockClear();

  await expect(steeringHost().deliver(message)).rejects.toThrow("send failed");

  expect(h.credential.revoke).toHaveBeenCalledTimes(1);
  await finishRunning(running);
});

it("reports a steering state and a running turn to the steering host", async () => {
  expect(jobOf().job).toBeDefined();
  expect(steeringHost().isTurnRunning()).toBe(false);
  const running = await startRunning();

  expect(steeringHost().isTurnRunning()).toBe(false);
  updateTarget().onSteering(true);
  expect(steeringHost().isTurnRunning()).toBe(true);
  await steeringHost().status("m1", "queued");
  expect(h.answerStore.steer).toHaveBeenCalledWith("m1", "queued");
  await finishRunning(running);
});
