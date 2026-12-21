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
    updates: {
      ...fakeOf("answer", "endAdapterTurn"),
      heartbeat: {
        signal: new AbortController().signal,
        watch: vi.fn(),
        release: vi.fn(),
        waitForTurn: (turn: Promise<PlanSessionTurn>) => turn,
        waitForResponse: (pending: Promise<unknown>) => pending,
      },
    },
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
  PicaAcpToolTurns: h.holder("toolTurns", h.toolTurns),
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

it("exposes the identity and delegates intake to steering", async () => {
  const { job } = jobOf();

  expect(job.id).toBe("j1");
  expect(job.userId).toBe("u1");
  expect(job.isAccepting()).toBe(true);
  await expect(job.steer(message)).resolves.toBe("accepted");
  await job.steer(message, true);
  expect(h.steering.accept).toHaveBeenNthCalledWith(1, message, false);
  expect(h.steering.accept).toHaveBeenNthCalledWith(2, message, true);
});

it("wires the journal to the live answer only when there is one", () => {
  const live = liveAnswerOf();
  jobOf({ liveAnswer: live });
  const forward = callbackOf<(event: unknown) => void>("journal", 2);
  forward({ kind: "x" });
  expect(live.journaled).toHaveBeenCalledWith({ kind: "x" });

  jobOf();
  expect(h.args.get("journal")?.[2]).toBeUndefined();
});

it("tracks partial token usage of the runner", () => {
  jobOf({}, { run: { runner: { hasPartialTokenUsage: true }, options: {} } });
  expect(h.args.get("usage")?.[3]).toBe(true);
  jobOf();
  expect(h.args.get("usage")?.[3]).toBe(false);
});

it("wires the collaborators of the job to its dependencies", () => {
  const { dependencies } = jobOf();
  const select = callbackOf<(selection: unknown) => unknown>("selections", 1);
  const runId = callbackOf<(turn: number) => string>("toolTurns", 1);

  select("sel");
  expect(dependencies.steers.select).toHaveBeenCalledWith("s1", "sel");
  expect(runId(4)).toBe("run4");
  expect(h.args.get("prompt")?.[2]).toBe(true);
});

it("builds the usage hint with and without a browser", () => {
  const withoutBrowser = jobOf();
  expect(withoutBrowser.job).toBeDefined();
  expect(callbackOf<() => string>("prompt", 1)()).toBe("credential\n\n");

  const usage = vi.fn(() => "browser");
  jobOf({ agentBrowsers: { usage } });
  expect(() => callbackOf<() => string>("prompt", 1)()).toThrow(
    PicaAcpJobError,
  );
});

it("fails to read the context before the job prepared it", () => {
  jobOf();
  expect(() => updateTarget().context()).toThrow(PicaAcpJobError);
});

it("answers a delivery without a session as inactive", async () => {
  jobOf();
  await expect(steeringHost().deliver(message)).resolves.toBe("inactive");
});

it("completes a plain job and records its end", async () => {
  const { job, dependencies } = jobOf();

  await job.run(new AbortController().signal);

  expect(m.logStart).toHaveBeenCalled();
  expect(h.journal.record).toHaveBeenCalledWith({
    kind: "phase",
    phase: "starting",
  });
  expect(h.journal.record).toHaveBeenCalledWith({
    kind: "session",
    isResumed: false,
  });
  expect(h.journal.record).toHaveBeenCalledWith({
    kind: "end",
    state: "completed",
    errorCode: null,
  });
  expect(h.answerStore.store).toHaveBeenCalledWith(1, "out", {});
  expect(m.consumed).toHaveBeenCalledWith(dependencies, "s1", true);
  expect(dependencies.jobs.finish).toHaveBeenCalledWith(
    "j1",
    "completed",
    null,
    null,
  );
  expect(h.credential.close).toHaveBeenCalled();
  expect(m.logEnd).toHaveBeenCalledWith(
    { state: "completed", errorCode: null },
    "metrics",
  );
});

it("prepares the context with the live answer, tools and a browser", async () => {
  const live = liveAnswerOf();
  const adminContext = {
    signal: new AbortController().signal,
    authorize: vi.fn(),
  };
  const adminTools = {
    bind: vi.fn(() => adminContext),
    release: vi.fn(async () => undefined),
  };
  const agentBrowsers = {
    bind: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
    usage: vi.fn(() => "browser"),
  };
  const { job } = jobOf({ liveAnswer: live, adminTools, agentBrowsers }, {});

  await job.run(new AbortController().signal);

  expect(live.start).toHaveBeenCalledWith();
  expect(live.start).toHaveBeenCalledWith(1);
  expect(live.confirmModel).toHaveBeenCalledWith({ model: "m" });
  expect(agentBrowsers.bind).toHaveBeenCalledWith(adminContext);
  expect(adminTools.release).toHaveBeenCalledWith(adminContext);
  expect(agentBrowsers.release).toHaveBeenCalledWith(adminContext);
  expect(callbackOf<() => string>("prompt", 1)()).toBe("credential\n\nbrowser");
});

it("passes the bridge callbacks to the credential lease", async () => {
  const { job, dependencies } = jobOf();
  await job.run(new AbortController().signal);
  const open = vi.mocked(dependencies.bridge.open);
  const options = doubleOf<{
    onImages: (turn: number, images: unknown, isCurrent: boolean) => unknown;
    onTool: (event: unknown) => void;
    catalog: unknown;
  }>(open.mock.calls[0]?.[0]);

  options.onImages(2, ["img"], true);
  options.onTool({ name: "t" });

  expect(options.catalog).toEqual(["tool"]);
  expect(h.answerOutput.stageImages).toHaveBeenCalledWith(2, ["img"], true);
  expect(h.journal.note).toHaveBeenCalledWith({ kind: "tool", name: "t" });
  expect(h.credential.open).toHaveBeenCalledWith(h.lease);
});

it("rechecks the connection before every tool call", async () => {
  const requireCurrent = vi.fn(async () => undefined);
  const { job, dependencies, specification } = jobOf({ requireCurrent });
  const controller = new AbortController();
  await job.run(controller.signal);
  const context = updateTarget().context();

  await context.authorize();

  expect(requireCurrent).toHaveBeenCalledWith("u1", specification.agent);
  expect(dependencies.access.requireUser).toHaveBeenCalledWith("u1", "c1");
  controller.abort();
  await expect(context.authorize()).rejects.toThrow();
});

it("rechecks a connection without the current assignment check", async () => {
  const { job } = jobOf();
  await job.run(new AbortController().signal);
  await expect(updateTarget().context().authorize()).resolves.toBeUndefined();
});

it("fails the job when the context cannot be created", async () => {
  m.createContext.mockRejectedValue(new Error("no context"));
  m.outcomeOf.mockReturnValue({
    state: "failed",
    errorCode: "boom",
    detail: { stage: "prepare" },
  });
  const adminTools = { release: vi.fn() };
  const agentBrowsers = { release: vi.fn() };
  const workspaceClosed = vi.fn(async () => undefined);
  const { job, dependencies } = jobOf({
    adminTools,
    agentBrowsers,
    workspaceClosed,
  });
  job.stop();

  await job.run(new AbortController().signal);

  expect(m.logCaught).toHaveBeenCalledWith("PicaAcpJob", expect.any(Error));
  expect(m.outcomeOf.mock.calls[0]?.[0]).toBeInstanceOf(Error);
  expect(m.outcomeOf.mock.calls[0]?.[1]).toMatchObject({
    isStopRequested: true,
    stage: "prepare",
  });
  expect(m.outcomeOf.mock.calls[0]?.[1].signal).toBeInstanceOf(AbortSignal);
  expect(adminTools.release).not.toHaveBeenCalled();
  expect(agentBrowsers.release).not.toHaveBeenCalled();
  expect(workspaceClosed).toHaveBeenCalledTimes(1);
  expect(h.journal.record).toHaveBeenCalledWith({
    kind: "end",
    state: "failed",
    errorCode: "boom",
    errorDetail: { stage: "prepare" },
  });
  expect(dependencies.jobs.finish).toHaveBeenCalledWith(
    "j1",
    "failed",
    "boom",
    { stage: "prepare" },
  );
  expect(m.consumed).toHaveBeenCalledWith(dependencies, "s1", false);
});

it("uses the signal of the context when a later step fails", async () => {
  m.openSession.mockRejectedValue(new Error("no session"));
  const { job } = jobOf();

  await job.run(new AbortController().signal);

  expect(m.outcomeOf.mock.calls[0]?.[1]).toMatchObject({
    isStopRequested: false,
    stage: "start",
  });
});

it("stops the job on the stop request of the person", async () => {
  m.outcomeOf.mockReturnValue({ state: "stopped", errorCode: null });
  m.openSession.mockRejectedValue(new Error("aborted"));
  const { job } = jobOf();

  job.stop();
  await job.run(new AbortController().signal);

  expect(m.outcomeOf).toHaveBeenCalledWith(
    expect.any(Error),
    expect.objectContaining({ isStopRequested: true }),
  );
});
