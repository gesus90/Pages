import { beforeEach, expect, it, vi } from "vitest";

import { AgentEmployeeSessions } from "./AgentEmployeeSessions";

import type { Mock } from "vitest";
import type { User } from "@/definition/User";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const mocks = vi.hoisted(() => ({
  logged: vi.fn(),
  foldJobToolCalls: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: (name: string, work: () => Promise<unknown>) =>
    work(),
}));
vi.mock("./AgentChatContext", () => ({ AgentChatContext: class {} }));
vi.mock("./AgentToolCallView", () => ({
  foldJobToolCalls: mocks.foldJobToolCalls,
}));
vi.mock("./AgentEmployeeSessionLaunch", () => ({}));
vi.mock("./AgentEmployeeJobRun", () => ({}));
vi.mock("./AgentEmployeeAssignments", () => ({}));
vi.mock("./call/AgentCallAnswerTap", () => ({}));

const person = stub<User>({ id: "p1", displayName: "Person", isAgent: false });
const agent = stub<User>({ id: "a1", isAgent: true, isActive: true });
const employee = { voiceId: "v", voiceSpeedTenths: 12 };

interface Options {
  agent?: User | null;
  employee?: object | null;
  acp?: boolean;
  conversation?: { sessionId: string } | null;
  slots?: boolean;
}

interface Doubles {
  readonly sessions: AgentEmployeeSessions;
  readonly acp: Record<
    | "start"
    | "steer"
    | "update"
    | "stop"
    | "cancelTool"
    | "journals"
    | "settled"
    | "activity",
    Mock
  >;
  readonly find: Mock;
  readonly acquire: Mock;
  readonly wait: Mock;
}

function setup(options: Options = {}): Doubles {
  const acp = {
    start: vi.fn(),
    steer: vi.fn(async (): Promise<object | null> => ({ id: "steer" })),
    update: vi.fn(),
    stop: vi.fn(async () => undefined),
    cancelTool: vi.fn(async () => true),
    journals: vi.fn(async () => ["journal"]),
    settled: vi.fn(),
    activity: vi.fn(),
  };
  const find = vi.fn(async () =>
    options.conversation === undefined
      ? { sessionId: "s1" }
      : options.conversation,
  );
  const ensure = vi.fn(async () => ({ sessionId: "s1" }));
  const acquire = vi.fn();
  const wait = vi.fn(async () => undefined);
  const dependencies = {
    store: {
      conversations: () => ({ find, ensure }),
      employees: () => ({
        find: async () =>
          options.employee === undefined ? employee : options.employee,
      }),
    },
    users: {
      findById: async () =>
        options.agent === undefined ? agent : options.agent,
    },
    acp: options.acp === false ? null : acp,
    createSessionId: () => "new",
    wait,
    ...(options.slots === true ? { slots: { acquire } } : {}),
  };
  return {
    sessions: new AgentEmployeeSessions(dependencies as never),
    acp,
    find,
    acquire,
    wait,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

it("hands a message to the running job", async () => {
  const { sessions, acp } = setup();

  await sessions.send(person, {
    agentId: "a1",
    text: " hello ",
    clientMessageId: "m1",
    delivery: "after",
  });

  expect(acp.steer).toHaveBeenCalledWith(agent, {
    clientMessageId: "m1",
    sessionId: "s1",
    text: "hello",
    confirmationText: "hello",
    attachmentIds: [],
    isDeferred: true,
  });
});

it("refuses a message to a missing, inactive or unconfigured agent", async () => {
  const message = { agentId: "a1", text: "x" };

  await expect(setup().sessions.send(person, 5)).rejects.toMatchObject({
    code: "invalidInput",
  });
  await expect(
    setup({ agent: null }).sessions.send(person, message),
  ).rejects.toMatchObject({ code: "notFound" });
  await expect(
    setup({ agent: { ...agent, isAgent: false } }).sessions.send(
      person,
      message,
    ),
  ).rejects.toMatchObject({ code: "notFound" });
  await expect(
    setup({ agent: { ...agent, isActive: false } }).sessions.send(
      person,
      message,
    ),
  ).rejects.toMatchObject({ code: "inactive" });
  await expect(
    setup({ employee: null }).sessions.send(person, message),
  ).rejects.toMatchObject({ code: "notFound" });
});

it("refuses a message without a chat path", async () => {
  await expect(
    setup({ acp: false }).sessions.send(person, { agentId: "a1", text: "x" }),
  ).rejects.toMatchObject({ code: "unavailable" });
});

/** A place that frees only once the test says so, after the message queued. */
function queuedPlace(setupResult: Doubles): {
  readonly free: () => void;
  readonly fail: (error: Error) => void;
} {
  const released = vi.fn();
  let free: () => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  setupResult.acquire.mockImplementation(
    (
      id: string,
      request: { onQueued?: () => void },
    ): Promise<{ hasWaited: boolean; release: () => void }> => {
      request.onQueued?.();
      return new Promise((resolve, reject) => {
        free = () => resolve({ hasWaited: false, release: released });
        fail = reject;
      });
    },
  );
  return { free: () => free(), fail: (error: Error) => fail(error) };
}

it("queues a message above the limits and answers when a place frees", async () => {
  const result = setup({ slots: true });
  const place = queuedPlace(result);
  result.acp.steer.mockResolvedValueOnce(null);
  const { sessions, acp } = result;
  acp.steer.mockResolvedValueOnce(null);

  await sessions.send(person, { agentId: "a1", text: "first" });
  await sessions.send(person, { agentId: "a1", text: "second" });

  expect(sessions.queuedMessages("a1", "p1").map((m) => m.text)).toEqual([
    "first",
    "second",
  ]);
  expect(sessions.isWorkingInChat("a1")).toBe(true);
  expect(sessions.isWorkingInChat("other")).toBe(false);
  expect(sessions.queuedMessages("a1", "none")).toEqual([]);

  place.free();
  await vi.waitFor(() => {
    expect(sessions.queuedMessages("a1", "p1").length).toBeLessThan(2);
  });
});

it("logs a queued message whose answer fails and forgets it", async () => {
  const result = setup({ slots: true });
  const place = queuedPlace(result);
  result.acp.steer.mockResolvedValueOnce(null);
  const failure = new Error("boom");

  await result.sessions.send(person, { agentId: "a1", text: "first" });
  place.fail(failure);

  await vi.waitFor(() => {
    expect(mocks.logged).toHaveBeenCalledWith("AgentEmployeeSessions", failure);
  });
  expect(result.sessions.queuedMessages("a1", "p1")).toEqual([]);
  expect(result.sessions.isWorkingInChat("a1")).toBe(false);
});

it("stops the queued messages and the job of a chat", async () => {
  const result = setup({ slots: true });
  queuedPlace(result);
  result.acp.steer.mockResolvedValueOnce(null);
  await result.sessions.send(person, { agentId: "a1", text: "first" });

  await result.sessions.stop(person, "a1");

  expect(result.acp.stop).toHaveBeenCalledWith(agent, "s1");
});

it("stops nothing for a chat without job or agent", async () => {
  await expect(setup().sessions.stop(person, 5)).rejects.toMatchObject({
    code: "invalidInput",
  });
  await expect(setup().sessions.stop(person, "bad id")).rejects.toMatchObject({
    code: "invalidInput",
  });
  const noChat = setup({ conversation: null });
  await noChat.sessions.stop(person, "a1");
  expect(noChat.acp.stop).not.toHaveBeenCalled();
  const human = setup({ agent: { ...agent, isAgent: false } });
  await human.sessions.stop(person, "a1");
  expect(human.find).not.toHaveBeenCalled();
  await setup({ acp: false }).sessions.stop(person, "a1");
});

it("cancels the running tool call of a direct chat", async () => {
  const result = setup();

  expect(await result.sessions.cancelTool(person, "a1")).toBe(true);
  expect(result.acp.cancelTool).toHaveBeenCalledWith(agent, "s1");
  expect(
    await setup({ conversation: null }).sessions.cancelTool(person, "a1"),
  ).toBe(false);
  expect(await setup({ agent: null }).sessions.cancelTool(person, "a1")).toBe(
    false,
  );
  expect(await setup({ acp: false }).sessions.cancelTool(person, "a1")).toBe(
    false,
  );
  await expect(setup().sessions.cancelTool(person, 5)).rejects.toMatchObject({
    code: "invalidInput",
  });
  await expect(
    setup().sessions.cancelTool(person, "bad id"),
  ).rejects.toMatchObject({ code: "invalidInput" });
});

it("cancels the tool call of a chat of the agent", async () => {
  const result = setup();

  expect(
    await result.sessions.cancelChatTool(agent, {
      purpose: "conversation",
      conversationId: "c1",
    }),
  ).toBe(true);
  expect(result.find).toHaveBeenLastCalledWith("a1", "c1", "conversation");
  await result.sessions.cancelChatTool(agent, {
    purpose: "chat",
    personId: "p1",
  });
  expect(result.find).toHaveBeenLastCalledWith("a1", "p1", "chat");
  await result.sessions.cancelChatTool(agent, { purpose: "chat" });
  expect(result.find).toHaveBeenLastCalledWith("a1", "a1", "chat");
  expect(
    await setup({ conversation: null }).sessions.cancelChatTool(agent, {
      purpose: "chat",
    }),
  ).toBe(false);
  expect(
    await setup({ acp: false }).sessions.cancelChatTool(agent, {
      purpose: "chat",
    }),
  ).toBe(false);
});

it("steers a message into the job of a chat", async () => {
  const result = setup();

  expect(
    await result.sessions.steerChat(
      agent,
      { purpose: "conversation", conversationId: "c1" },
      "text",
      "original",
    ),
  ).toBe(true);
  expect(result.acp.steer).toHaveBeenCalledWith(agent, {
    clientMessageId: null,
    sessionId: "s1",
    text: "text",
    confirmationText: "original",
    attachmentIds: [],
  });
  result.acp.steer.mockResolvedValueOnce(null);
  expect(
    await result.sessions.steerChat(
      agent,
      { purpose: "chat", personId: "p1" },
      "t",
    ),
  ).toBe(false);
  expect(
    await setup({ conversation: null }).sessions.steerChat(
      agent,
      { purpose: "chat" },
      "t",
    ),
  ).toBe(false);
  expect(
    await setup({ acp: false }).sessions.steerChat(
      agent,
      { purpose: "chat" },
      "t",
    ),
  ).toBe(false);
});

it("finds the direct session and the voice of an agent", async () => {
  expect(await setup().sessions.directSessionId("a1", "p1")).toBe("s1");
  expect(
    await setup({ conversation: null }).sessions.directSessionId("a1", "p1"),
  ).toBeNull();
  expect(await setup().sessions.voiceOf("a1")).toEqual({
    voiceId: "v",
    speedTenths: 12,
  });
  expect(await setup({ employee: null }).sessions.voiceOf("a1")).toBeNull();
});

it("takes a place among the limits or none", async () => {
  const unlimited = await setup().sessions.admit("a1", stub({}));
  const limited = setup({ slots: true });
  limited.acquire.mockResolvedValue("slot");

  expect(unlimited.hasWaited).toBe(false);
  expect(unlimited.release()).toBeUndefined();
  expect(await limited.sessions.admit("a1", stub({}))).toBe("slot");
});

it("stops one session of an agent", async () => {
  const result = setup();

  await result.sessions.stopSession(agent, "s1");
  await setup({ acp: false }).sessions.stopSession(agent, "s1");

  expect(result.acp.stop).toHaveBeenCalledWith(agent, "s1");
});

it("folds the tool calls of the newest jobs", async () => {
  mocks.foldJobToolCalls.mockReturnValue("folded");
  const result = setup();

  expect(await result.sessions.toolCalls(agent, "s1")).toBe("folded");
  expect(result.acp.journals).toHaveBeenCalledWith(agent, "s1", {
    jobs: 20,
    entries: 2000,
  });
  await setup({ acp: false }).sessions.toolCalls(agent, "s1");
  expect(mocks.foldJobToolCalls).toHaveBeenLastCalledWith([]);
});

it("names the messages that wait or joined the running job", async () => {
  const result = setup();
  result.acp.activity.mockResolvedValue({
    job: { state: "running" },
    steers: [
      { messageId: "m1", status: "pending" },
      { messageId: "m2", status: "delivered" },
      { messageId: "m3", status: "followUp" },
      { messageId: "m4", status: "accepted" },
      { messageId: "m5", status: "other" },
    ],
  });

  expect(await result.sessions.waitingInJob(agent, "s1")).toEqual(
    new Set(["m1", "m2", "m3"]),
  );
  expect(await result.sessions.injectedInJob(agent, "s1")).toEqual(
    new Set(["m2", "m4"]),
  );
  result.acp.activity.mockResolvedValue({ job: null, steers: [] });
  expect((await result.sessions.waitingInJob(agent, "s1")).size).toBe(0);
  expect((await result.sessions.injectedInJob(agent, "s1")).size).toBe(0);
  const without = setup({ acp: false });
  expect((await without.sessions.waitingInJob(agent, "s1")).size).toBe(0);
  expect((await without.sessions.injectedInJob(agent, "s1")).size).toBe(0);
});

it("tells whether a job runs and reads a job", async () => {
  const result = setup();
  result.acp.update.mockResolvedValue({ job: { state: "running", id: "j" } });

  expect(await result.sessions.isWorking(agent, "s1")).toBe(true);
  expect(await result.sessions.job(agent, "s1", "j")).toEqual({
    state: "running",
    id: "j",
  });
  expect(result.acp.update).toHaveBeenLastCalledWith(agent, {
    sessionId: "s1",
    jobId: "j",
  });
  result.acp.update.mockResolvedValue(null);
  expect(await result.sessions.isWorking(agent, "s1")).toBe(false);
  expect(await result.sessions.job(agent, "s1", "j")).toBeNull();
  expect(
    await result.sessions.isWorking(
      stub<User>({ ...agent, isActive: false }),
      "s1",
    ),
  ).toBe(false);
  const without = setup({ acp: false });
  expect(await without.sessions.isWorking(agent, "s1")).toBe(false);
  expect(await without.sessions.job(agent, "s1", "j")).toBeNull();
});

it("waits until the agent works in no chat", async () => {
  const result = setup({ slots: true });
  const place = queuedPlace(result);
  result.wait.mockImplementation(
    () => new Promise((resolve) => setTimeout(resolve, 1)),
  );
  result.acp.steer.mockResolvedValueOnce(null);
  await result.sessions.send(person, { agentId: "a1", text: "first" });

  const isFree = result.sessions.whenOutOfChats("a1");
  place.free();

  expect(await isFree).toBe(true);
  expect(result.wait).toHaveBeenCalled();
  expect(await setup().sessions.whenOutOfChats("a1")).toBe(true);
});
