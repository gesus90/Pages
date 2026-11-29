import { beforeEach, expect, it, vi } from "vitest";

import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { ChatError } from "@/backend/error/ChatErrors";

import { AgentEmployeeSessions } from "./AgentEmployeeSessions";

import type { Mock } from "vitest";
import type { AgentJobRequest } from "./AgentEmployeeSessionTypes";
import type { AnswerTap } from "./call/AgentCallAnswerTap";
import type { User } from "@/definition/User";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const mocks = vi.hoisted(() => ({
  logged: vi.fn(),
  assignmentOf: vi.fn(),
  buildEmployeeBrief: vi.fn(),
  buildEmployeeRun: vi.fn(),
  chatModelOf: vi.fn(),
  recordEmployeeAnswer: vi.fn(),
  chatScopeOf: vi.fn(),
  answerModelOf: vi.fn(),
  tapLiveAnswer: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: (name: string, work: () => Promise<unknown>) =>
    work(),
}));
vi.mock("./AgentChatContext", () => ({ AgentChatContext: class {} }));
vi.mock("./AgentToolCallView", () => ({ foldJobToolCalls: vi.fn() }));
vi.mock("./AgentEmployeeSessionLaunch", () => ({
  assignmentOf: mocks.assignmentOf,
  buildEmployeeBrief: mocks.buildEmployeeBrief,
  buildEmployeeRun: mocks.buildEmployeeRun,
  chatModelOf: mocks.chatModelOf,
  recordEmployeeAnswer: mocks.recordEmployeeAnswer,
}));
vi.mock("./AgentEmployeeJobRun", () => ({ chatScopeOf: mocks.chatScopeOf }));
vi.mock("./AgentEmployeeAssignments", () => ({
  answerModelOf: mocks.answerModelOf,
}));
vi.mock("./call/AgentCallAnswerTap", () => ({
  tapLiveAnswer: mocks.tapLiveAnswer,
}));

const person = stub<User>({ id: "p1", displayName: "Person", isAgent: false });
const agent = stub<User>({
  id: "a1",
  displayName: "Agent",
  isAgent: true,
  isActive: true,
});
const employee = { revision: 3 };

interface Options {
  agent?: User | null;
  employee?: object | null;
  slot?: { hasWaited: boolean; release: () => void };
  lifecycle?: object | null | "absent";
  logbook?: object | null | "absent";
  answers?: boolean;
}

interface Doubles {
  readonly sessions: AgentEmployeeSessions;
  readonly acp: Record<"start" | "steer" | "settled", Mock>;
  readonly ensure: Mock;
  readonly open: Mock;
  readonly acquire: Mock;
  readonly state: { agent: User | null; employee: object | null };
}

/** Matches an object that holds at least the given fields. */
function containing(fields: object): unknown {
  return expect.objectContaining(fields);
}

function setup(options: Options = {}): Doubles {
  const acp = {
    start: vi.fn(async () => ({ job: "started" })),
    steer: vi.fn(async () => null as object | null),
    settled: vi.fn(async () => undefined),
  };
  const ensure = vi.fn(async () => ({ sessionId: "s1" }));
  const open = vi.fn(() => ({ useModel: vi.fn() }));
  const acquire = vi.fn(
    async () => options.slot ?? { hasWaited: false, release: vi.fn() },
  );
  const state = {
    agent: options.agent === undefined ? agent : options.agent,
    employee: options.employee === undefined ? employee : options.employee,
  };
  const lifecycleOption =
    options.lifecycle === undefined ? "absent" : options.lifecycle;
  const logbookOption =
    options.logbook === undefined ? "absent" : options.logbook;
  const dependencies = {
    store: {
      conversations: () => ({ ensure }),
      employees: () => ({
        find: async () => state.employee,
      }),
    },
    users: {
      findById: async () => state.agent,
    },
    acp,
    createSessionId: () => "new",
    slots: { acquire },
    ...(options.answers === true ? { answers: { open } } : {}),
    ...(lifecycleOption === "absent"
      ? {}
      : { lifecycle: () => lifecycleOption }),
    ...(logbookOption === "absent" ? {} : { logbook: () => logbookOption }),
  };
  return {
    sessions: new AgentEmployeeSessions(dependencies as never),
    acp,
    ensure,
    open,
    acquire,
    state,
  };
}

function request(overrides: Partial<AgentJobRequest> = {}): AgentJobRequest {
  return {
    agent,
    employee: employee as never,
    person,
    purpose: "chat",
    text: "hello",
    clientMessageId: "m1",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assignmentOf.mockResolvedValue({ connection: { id: "c1" } });
  mocks.chatModelOf.mockResolvedValue("chat-model");
  mocks.buildEmployeeBrief.mockResolvedValue({
    brief: "brief",
    audience: "audience",
    logbookNewest: 0,
  });
  mocks.buildEmployeeRun.mockResolvedValue({ run: true });
  mocks.chatScopeOf.mockReturnValue("scope");
  mocks.answerModelOf.mockReturnValue("answer-model");
});

it("starts a job in the direct chat of a person", async () => {
  const { sessions, acp, ensure } = setup();

  const result = await sessions.run(request({ attachmentIds: ["f1"] }));

  expect(result).toEqual({ start: { job: "started" }, sessionId: "s1" });
  expect(ensure).toHaveBeenCalledWith(
    { agentId: "a1", personId: "p1", purpose: "chat" },
    "new",
  );
  expect(acp.start).toHaveBeenCalledWith(
    containing({
      actor: agent,
      brief: "brief",
      request: containing({
        confirmationText: "hello",
        attachmentIds: ["f1"],
      }),
    }),
  );
  expect(mocks.assignmentOf).toHaveBeenCalledWith(
    expect.anything(),
    employee,
    "chat-model",
    false,
  );
});

it("joins the running job of the chat", async () => {
  const { sessions, acp } = setup();
  acp.steer.mockResolvedValue({ id: "steer" });
  const onAdmitted = vi.fn();

  expect(await sessions.run(request({ onAdmitted }))).toBeNull();
  expect(onAdmitted).toHaveBeenCalledOnce();
  expect(acp.start).not.toHaveBeenCalled();
});

it("steers after a wait when an earlier message started a job", async () => {
  const release = vi.fn();
  const { sessions, acp } = setup({ slot: { hasWaited: true, release } });
  acp.steer.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "s" });

  expect(await sessions.run(request())).toBeNull();
  expect(release).toHaveBeenCalledOnce();
  expect(acp.start).not.toHaveBeenCalled();
});

it("starts a waited message when no job runs", async () => {
  const { sessions, acp } = setup({
    slot: { hasWaited: true, release: vi.fn() },
  });

  expect(await sessions.run(request())).not.toBeNull();
  expect(acp.steer).toHaveBeenCalledTimes(2);
});

it("does not steer a scheduled message and keeps the given confirmation", async () => {
  const { sessions, acp, ensure } = setup();

  await sessions.run(
    request({
      isScheduled: true,
      isDeferred: true,
      confirmationText: "given",
      conversationId: "c1",
    }),
  );
  await sessions.run(request({ person: agent, confirmationText: "other" }));
  await sessions.run(request({ person: null, purpose: "learning" as never }));

  expect(acp.steer).not.toHaveBeenCalledWith(
    agent,
    containing({ confirmationText: "given" }),
  );
  expect(ensure).toHaveBeenNthCalledWith(
    1,
    { agentId: "a1", personId: "c1", purpose: "chat" },
    "new",
  );
  expect(ensure).toHaveBeenNthCalledWith(
    3,
    { agentId: "a1", personId: "a1", purpose: "learning" },
    "new",
  );
  expect(acp.start).toHaveBeenNthCalledWith(
    1,
    containing({
      request: containing({
        confirmationText: "given",
        isDeferred: true,
      }),
    }),
  );
  expect(acp.start).toHaveBeenNthCalledWith(
    2,
    containing({
      request: containing({ confirmationText: "other" }),
    }),
  );
});

it("uses the model override and the voice call flag", async () => {
  const { sessions } = setup();

  await sessions.run(
    request({
      modelOverride: { connectionId: "c9", model: "cheap" },
      isVoiceCall: true,
    }),
  );

  expect(mocks.chatModelOf).not.toHaveBeenCalled();
  expect(mocks.assignmentOf).toHaveBeenCalledWith(
    expect.anything(),
    employee,
    { connectionId: "c9", model: "cheap" },
    true,
  );
});

it("refuses a job without a chat path", async () => {
  const sessions = new AgentEmployeeSessions(
    stub({
      store: { conversations: () => ({}) },
      acp: null,
    }),
  );

  await expect(sessions.run(request())).rejects.toMatchObject({
    code: "unavailable",
  });
});

it("builds the run with a check of the current state of the agent", async () => {
  const { sessions, state } = setup();
  await sessions.run(request());
  const requireCurrent = mocks.buildEmployeeRun.mock
    .calls[0]?.[1] as () => Promise<void>;

  await expect(requireCurrent()).resolves.toBeUndefined();
  for (const broken of [
    { agent: null, employee },
    { agent: stub<User>({ ...agent, isActive: false }), employee },
    { agent: stub<User>({ ...agent, isAgent: false }), employee },
    { agent, employee: null },
  ]) {
    Object.assign(state, broken);
    await expect(requireCurrent()).rejects.toMatchObject({
      code: "accessDenied",
    });
  }
});

it("translates the failures of a start", async () => {
  const cases: [Error, string | null][] = [
    [new AgentExecutionError("requestBusy"), "busy"],
    [new ChatError("acpPermissionModeUnsupported"), "accessUnsupported"],
    [new ChatError("accessModeRequired"), "accessModeRequired"],
    [new ChatError("attachmentMissing"), "invalidInput"],
    [new ChatError("tooManyAttachments"), "invalidInput"],
    [new ChatError("invalidInput"), "invalidInput"],
    [new ChatError("disabled"), "unavailable"],
    [new AgentExecutionError("connectionUnavailable"), null],
  ];
  for (const [error, code] of cases) {
    const { sessions, acp } = setup();
    acp.steer.mockRejectedValue(error);
    const result = sessions.run(request());
    if (code === null) await expect(result).rejects.toBe(error);
    else await expect(result).rejects.toMatchObject({ code });
  }
  const { sessions, acp } = setup();
  const own = Object.assign(new Error("x"), { code: "notFound" });
  acp.steer.mockRejectedValue(own);
  await expect(sessions.run(request())).rejects.toBe(own);
});

it("keeps an error of the agent unchanged", async () => {
  const { sessions } = setup();
  const failure = new (
    await import("@/backend/error/AgentEmployeeError")
  ).AgentEmployeeError("inactive");
  mocks.assignmentOf.mockRejectedValue(failure);

  await expect(sessions.run(request())).rejects.toBe(failure);
});

it("retries a start while the chat closes its previous job", async () => {
  const { sessions, acp } = setup();
  acp.start
    .mockRejectedValueOnce(new AgentExecutionError("requestBusy"))
    .mockRejectedValueOnce(new AgentExecutionError("requestBusy"));

  const result = await sessions.run(request());

  expect(result?.sessionId).toBe("s1");
  expect(acp.settled).toHaveBeenCalledTimes(2);
  expect(acp.start).toHaveBeenCalledTimes(3);
});

it("gives up after the attempts and releases the place", async () => {
  const release = vi.fn();
  const { sessions, acp } = setup({ slot: { hasWaited: false, release } });
  acp.start.mockRejectedValue(new AgentExecutionError("requestBusy"));

  await expect(sessions.run(request())).rejects.toMatchObject({ code: "busy" });
  expect(acp.start).toHaveBeenCalledTimes(3);
  expect(release).toHaveBeenCalledTimes(3);
});

it("opens the live answer of a direct chat and taps it", async () => {
  const { sessions, open } = setup({ answers: true });
  const tapped = { useModel: vi.fn() };
  mocks.tapLiveAnswer.mockReturnValue(tapped);
  const answerTap = { onText: vi.fn() };

  await sessions.run(request({ answerTap: answerTap as never }));

  expect(open).toHaveBeenCalledWith({
    agentId: "a1",
    chatKind: "agent",
    chatId: "a1",
    recipientIds: ["p1"],
    thoughtRecipientIds: ["p1"],
    isTurnStored: true,
  });
  expect(mocks.tapLiveAnswer).toHaveBeenCalledWith(
    expect.anything(),
    answerTap,
  );
  expect(tapped.useModel).toHaveBeenCalledWith("answer-model");
});

it("uses the live answer of the caller and none for other runs", async () => {
  const { sessions, acp, open } = setup({ answers: true });
  const live = { useModel: vi.fn() };

  await sessions.run(request({ liveAnswer: live as never }));
  expect(live.useModel).toHaveBeenCalledWith("answer-model");
  expect(open).not.toHaveBeenCalled();

  await sessions.run(request({ purpose: "learning" as never }));
  await sessions.run(request({ person: null }));
  const last = acp.start.mock.calls.at(-1) as unknown as [{ employee: object }];
  expect(last[0].employee).not.toHaveProperty("liveAnswer");
  expect(open).not.toHaveBeenCalled();
});

it("shows no live answer without a stream", async () => {
  const { sessions, acp } = setup();

  await sessions.run(request());

  const call = acp.start.mock.calls[0] as unknown as [{ employee: object }];
  expect(call[0].employee).not.toHaveProperty("liveAnswer");
});

async function settle(
  sessions: AgentEmployeeSessions,
  acp: Doubles["acp"],
  overrides: Partial<AgentJobRequest> = {},
): Promise<void> {
  await sessions.run(request(overrides));
  const call = acp.start.mock.calls.at(-1) as unknown as [
    { employee: { onSettled: () => void } },
  ];
  call[0].employee.onSettled();
}

it("records the answer and closes the round when a job settles", async () => {
  const release = vi.fn();
  const afterRound = vi.fn(async () => undefined);
  const restartIfNeeded = vi.fn(async () => undefined);
  const { sessions, acp } = setup({
    slot: { hasWaited: false, release },
    lifecycle: { afterRound, restartIfNeeded },
  });

  await settle(sessions, acp);

  expect(restartIfNeeded).toHaveBeenCalledWith(agent, "s1");
  expect(mocks.recordEmployeeAnswer).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  await vi.waitFor(() => {
    expect(afterRound).toHaveBeenCalledWith(agent, "s1");
  });
  expect(sessions.isWorkingInChat("a1")).toBe(false);
});

it("logs a failed upkeep after a round", async () => {
  const failure = new Error("boom");
  const afterRound = vi.fn(async () => {
    throw failure;
  });
  const { sessions, acp } = setup({
    lifecycle: { afterRound, restartIfNeeded: vi.fn() },
  });

  await settle(sessions, acp);

  await vi.waitFor(() => {
    expect(mocks.logged).toHaveBeenCalledWith("AgentEmployeeSessions", failure);
  });
});

it("skips the upkeep without lifecycle or for a run of its own", async () => {
  const afterRound = vi.fn();
  const restartIfNeeded = vi.fn();
  const own = setup({ lifecycle: { afterRound, restartIfNeeded } });
  await settle(own.sessions, own.acp, { purpose: "learning" as never });
  const none = setup({ lifecycle: null });
  await settle(none.sessions, none.acp);
  const absent = setup();
  await settle(absent.sessions, absent.acp);

  expect(afterRound).not.toHaveBeenCalled();
  expect(restartIfNeeded).not.toHaveBeenCalled();
});

it("tells the session the entries of the logbook it saw", async () => {
  const markSeen = vi.fn(async () => undefined);
  const { sessions } = setup({ logbook: { markSeen } });
  mocks.buildEmployeeBrief.mockResolvedValue({
    brief: "b",
    audience: "a",
    logbookNewest: 7,
  });

  await sessions.run(request());

  expect(markSeen).toHaveBeenCalledWith("s1", 7);
});

it("does not mark an empty or unavailable logbook", async () => {
  const markSeen = vi.fn();
  mocks.buildEmployeeBrief.mockResolvedValue({
    brief: "b",
    audience: "a",
    logbookNewest: 0,
  });
  await setup({ logbook: { markSeen } }).sessions.run(request());
  mocks.buildEmployeeBrief.mockResolvedValue({
    brief: "b",
    audience: "a",
    logbookNewest: 4,
  });
  await setup({ logbook: null }).sessions.run(request());
  await setup().sessions.run(request());

  expect(markSeen).not.toHaveBeenCalled();
});

it("does not fail the round when the logbook note fails", async () => {
  const failure = new Error("boom");
  const { sessions } = setup({
    logbook: { markSeen: vi.fn().mockRejectedValue(failure) },
  });
  mocks.buildEmployeeBrief.mockResolvedValue({
    brief: "b",
    audience: "a",
    logbookNewest: 2,
  });

  expect(await sessions.run(request())).not.toBeNull();
  expect(mocks.logged).toHaveBeenCalledWith("AgentEmployeeSessions", failure);
});

it("answers a voice turn and tells whether it started a job", async () => {
  const { sessions, acp } = setup();
  const input = {
    agentId: "a1",
    text: "hi",
    clientMessageId: "m1",
    answerTap: stub<AnswerTap>({}),
    signal: new AbortController().signal,
  };

  expect(await sessions.startVoiceTurn(person, input)).toBe(true);
  acp.steer.mockResolvedValue({ id: "s" });
  expect(await sessions.startVoiceTurn(person, input)).toBe(false);
  await expect(
    sessions.startVoiceTurn(person, { ...input, text: "" }),
  ).rejects.toMatchObject({ code: "invalidInput" });
});

it("counts the agent as working while a round runs", async () => {
  const { sessions, acp } = setup();
  let finish: (value: object) => void = () => undefined;
  acp.start.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );

  const running = sessions.run(request());
  await vi.waitFor(() => {
    expect(sessions.isWorkingInChat("a1")).toBe(true);
  });
  finish({ job: "started" });
  await running;
  const call = acp.start.mock.calls[0] as unknown as [
    { employee: { onSettled: () => void } },
  ];
  call[0].employee.onSettled();

  expect(sessions.isWorkingInChat("a1")).toBe(false);
  expect(await sessions.whenOutOfChats("a1")).toBe(true);
});
