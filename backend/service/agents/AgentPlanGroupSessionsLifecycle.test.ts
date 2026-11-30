import { beforeEach, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";

import { AgentPlanGroupSessions } from "./AgentPlanGroupSessions";

import type {
  AgentPlanSessionInput,
  PlanExecution,
  PlanSession,
  PlanSessionClosed,
  PlanSessionObserver,
  PlanSessionTurn,
} from "@/backend/agents/AgentPlanExecution";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";

const logCaughtError = vi.hoisted(() => vi.fn());

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError }));

function isInput(value: unknown): value is AgentPlanSessionInput {
  return typeof value === "object" && value !== null;
}

function isTurn(value: unknown): value is PlanSessionTurn {
  return typeof value === "object" && value !== null;
}

function isClosed(value: unknown): value is PlanSessionClosed {
  return typeof value === "object" && value !== null;
}

function isRecord(value: unknown): value is AgentPlanSessionRecord {
  return typeof value === "object" && value !== null;
}

function inputOf(extra: object = {}): AgentPlanSessionInput {
  const value: unknown = {
    agent: {
      connection: { provider: "codex_cli", id: "connection" },
      model: "model",
      reasoningEffort: "high",
    },
    options: {
      access: "read_only",
      shell: false,
      web: true,
      timeoutMinutes: 5,
    },
    userId: "user",
    directory: "/work",
    instanceId: "instance",
    ...extra,
  };
  if (!isInput(value)) throw new Error("fixture");
  return value;
}

function turnOf(extra: object = {}): PlanSessionTurn {
  const value: unknown = {
    output: "done",
    sessionId: "native",
    failure: null,
    errorCode: null,
    effective: { model: "model" },
    events: [],
    ...extra,
  };
  if (!isTurn(value)) throw new Error("fixture");
  return value;
}

function closedOf(): PlanSessionClosed {
  const value: unknown = {
    exit: null,
    endedAt: "now",
    leftovers: 0,
    isConfirmed: true,
  };
  if (!isClosed(value)) throw new Error("fixture");
  return value;
}

function recordOf(extra: object = {}): AgentPlanSessionRecord {
  const value: unknown = {
    runner: "codex_cli",
    instanceId: "restored",
    sessionId: "native",
    turnEndedAt: null,
    effective: { model: "model" },
    requested: {
      connectionId: "connection",
      model: "model",
      reasoningEffort: "high",
      directory: "/work",
      options: {
        access: "read_only",
        shell: false,
        web: true,
        timeoutMinutes: 5,
      },
    },
    ...extra,
  };
  if (!isRecord(value)) throw new Error("fixture");
  return value;
}

const open = vi.fn<PlanExecution["open"]>();
const next = vi.fn<NonNullable<PlanSession["next"]>>();
const close = vi.fn<PlanSession["close"]>();

const execution: PlanExecution = { run: async () => "", open };

function observerOf(
  extra: Partial<PlanSessionObserver> = {},
): PlanSessionObserver {
  return { started: vi.fn(), identified: vi.fn(), ...extra };
}

function request(
  key: string,
  signal: AbortSignal = new AbortController().signal,
  observer: PlanSessionObserver = observerOf(),
): Parameters<AgentPlanGroupSessions["turn"]>[0] {
  return { key, input: inputOf(), signal, observer };
}

function session(turn: PlanSessionTurn = turnOf()): PlanSession {
  return { turn: Promise.resolve(turn), next, close };
}

beforeEach(() => {
  vi.resetAllMocks();
  open.mockImplementation(async () => session());
  next.mockImplementation(async () => turnOf());
  close.mockResolvedValue(closedOf());
});

it("opens a session without a step context for the creator", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  await sessions.turn(request("run/g"));
  expect(
    sessions.link("run/g", { groupId: "g", stepId: "x", adapter: "codex_cli" }),
  ).toMatchObject({ creatorStepId: "", role: "continued" });
});

it("tells whether a session can take another turn", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  expect(sessions.isOpen("run/g")).toBe(false);
  const closing: PlanSession = {
    turn: Promise.resolve(turnOf()),
    next,
    close,
    isClosing: true,
  };
  open.mockResolvedValueOnce(closing);
  await sessions.turn(request("run/g"));
  expect(sessions.isOpen("run/g")).toBe(false);
  expect(sessions.mcp("run/g")).toBeNull();
  next.mockResolvedValueOnce(turnOf());
  await sessions.discard("run/g");
  open.mockResolvedValueOnce(session(turnOf({ failure: "failed" })));
  await sessions.turn(request("run/g"));
  await Promise.resolve();
  await Promise.resolve();
  expect(sessions.isOpen("run/g")).toBe(false);
});

it("links the next turn to the group's session or to a verified resume", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  const step = { groupId: "g", stepId: "s", adapter: "claude_code" as const };
  expect(sessions.link("run/g", step)).toEqual({
    groupId: "g",
    adapter: "claude_code",
    role: "created",
    creatorStepId: "s",
    turn: 1,
    acpSessionId: null,
    nativeSessionId: null,
  });
  expect(
    sessions.link("run/g", step, {
      sessionId: "n",
      creatorStepId: "c",
      turns: 4,
    }),
  ).toMatchObject({
    role: "continued",
    creatorStepId: "c",
    turn: 5,
    acpSessionId: "n",
  });
  const view = await sessions.turn(request("run/g"));
  await view.turn;
  expect(sessions.link("run/g", step)).toMatchObject({
    role: "continued",
    adapter: "codex_cli",
    acpSessionId: "native",
    turn: 2,
  });
});

it("marks the session lost when a turn fails or ends with a configuration error", async () => {
  for (const extra of [{ failure: "timeout" }, { errorCode: "plan_invalid" }]) {
    const sessions = new AgentPlanGroupSessions(execution);
    open.mockResolvedValueOnce(session(turnOf(extra)));
    const view = await sessions.turn(request("run/g"));
    expect((await view.turn).failure).toBe(extra.failure ?? null);
    expect(sessions.isOpen("run/g")).toBe(false);
  }
});

it("reports a changed runtime, a missing session or a switched session as a failed turn", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  const view = await sessions.turn(request("run/g"));
  await view.turn;
  next.mockResolvedValueOnce(turnOf({ effective: { model: "other" } }));
  const changed = await (await sessions.turn(request("run/g"))).turn;
  expect(changed).toMatchObject({
    failure: "failed",
    errorCode: "plan_context_changed",
    events: ["group runtime changed: model"],
  });
  for (const extra of [{ sessionId: null }, { sessionId: "another" }]) {
    const other = new AgentPlanGroupSessions(execution);
    await (
      await other.turn(request("run/g"))
    ).turn;
    next.mockResolvedValueOnce(turnOf(extra));
    const result = await (await other.turn(request("run/g"))).turn;
    expect(result.events).toEqual(["group runtime changed: acpSessionId"]);
  }
  const added = new AgentPlanGroupSessions(execution);
  await (
    await added.turn(request("run/g"))
  ).turn;
  next.mockResolvedValueOnce(
    turnOf({ effective: { model: "model", extra: "x" } }),
  );
  expect((await (await added.turn(request("run/g"))).turn).events).toEqual([
    "group runtime changed: extra",
  ]);
});

it("notes the identity of the session and retires it when the process ends", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  let watcher: PlanSessionObserver | undefined;
  let continued: PlanSessionObserver | undefined;
  open.mockImplementation(async (unusedInput, unusedSignal, observer) => {
    watcher = observer;
    observer.identified("before");
    observer.retired?.(closedOf(), "process_exit");
    return session(turnOf({ sessionId: null }));
  });
  next.mockImplementation(async (unusedInput, unusedSignal, observer) => {
    continued = observer;
    return turnOf();
  });
  const observer = observerOf({ retired: vi.fn() });
  const view = await sessions.turn(
    request("run/g", new AbortController().signal, observer),
  );
  await view.turn;
  expect(observer.identified).toHaveBeenCalledWith("before");
  expect(observer.retired).toHaveBeenCalledTimes(1);
  expect(sessions.isOpen("run/g")).toBe(false);
  const fresh = new AgentPlanGroupSessions(execution);
  open.mockImplementation(async (unusedInput, unusedSignal, observerArg) => {
    watcher = observerArg;
    return session();
  });
  await (
    await fresh.turn(request("run/g"))
  ).turn;
  watcher?.identified("native");
  expect(fresh.isOpen("run/g")).toBe(true);
  watcher?.identified("changed");
  expect(fresh.isOpen("run/g")).toBe(false);
  const retiring = new AgentPlanGroupSessions(execution);
  await (
    await retiring.turn(request("run/g"))
  ).turn;
  watcher?.retired?.(closedOf(), "process_exit");
  expect(retiring.isOpen("run/g")).toBe(false);
  const later = new AgentPlanGroupSessions(execution);
  await (
    await later.turn(request("run/g"))
  ).turn;
  await later.turn(request("run/g"));
  continued?.identified("native");
  expect(later.isOpen("run/g")).toBe(true);
  continued?.retired?.(closedOf(), "process_exit");
  expect(later.isOpen("run/g")).toBe(false);
});

it("turns an instruction into a turn of the open session", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  await expect(sessions.instruct(request("run/g"))).rejects.toMatchObject({
    code: "plan_session_unavailable",
  });
  await (
    await sessions.turn(request("run/g"))
  ).turn;
  const instructed = await sessions.instruct(request("run/g"));
  expect(instructed.output).toBe("done");
  const controller = new AbortController();
  controller.abort();
  await expect(
    sessions.instruct(request("run/g", controller.signal)),
  ).rejects.toBeInstanceOf(AgentPlanCancelledError);
  next.mockResolvedValueOnce(turnOf({ failure: "failed" }));
  await sessions.instruct(request("run/g"));
  await expect(sessions.instruct(request("run/g"))).rejects.toMatchObject({
    code: "plan_session_unavailable",
  });
});

it("queues turns in the order they were reserved", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  const first = sessions.reserve("run/g");
  const second = sessions.reserve("run/g");
  const order: string[] = [];
  const waiting = second.ready.then(() => order.push("second"));
  await first.ready;
  order.push("first");
  first.release();
  await waiting;
  second.release();
  expect(order).toEqual(["first", "second"]);
});

it("closes and forgets the sessions of a run, a group or only its idle ones", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  const controllers: AbortSignal[] = [];
  open.mockImplementation(async (unusedInput, signal) => {
    controllers.push(signal);
    return session();
  });
  await sessions.turn(request("run/a"));
  await sessions.turn(request("run/b"));
  await sessions.turn(request("other/a"));
  const one = await sessions.stop("run", "a", { abort: true });
  expect(one.map((entry) => entry.key)).toEqual(["run/a"]);
  expect(controllers[0]?.aborted).toBe(true);
  const rest = await sessions.stop("run");
  expect(rest.map((entry) => entry.key)).toEqual(["run/b"]);
  expect(controllers[1]?.aborted).toBe(false);
  expect(sessions.isOpen("other/a")).toBe(true);
  sessions.reserve("run/q");
  sessions.markLost("run/m");
  sessions.markLost("other/m");
  sessions.forget("run");
  await expect(sessions.turn(request("run/m"))).resolves.toBeDefined();
  await expect(sessions.turn(request("other/m"))).rejects.toMatchObject({
    code: "plan_group_session_lost",
  });
});

it("discards a session that can no longer take a turn", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  expect(await sessions.discard("run/g")).toBeNull();
  await sessions.turn(request("run/g"));
  expect(await sessions.discard("run/g")).toEqual(closedOf());
  expect(sessions.instanceId("run/g")).toBeUndefined();
});

it("closes a session only once and reports an unconfirmed close when it fails", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  const view = await sessions.turn(request("run/g"));
  const [first, second] = await Promise.all([view.close(), view.close()]);
  expect(first).toBe(second);
  expect(close).toHaveBeenCalledTimes(1);
  const failing = new AgentPlanGroupSessions(execution);
  const broken = await failing.turn(request("run/g"));
  close.mockRejectedValueOnce(new Error("close"));
  expect(await broken.close()).toMatchObject({
    isConfirmed: false,
    leftovers: 0,
  });
  expect(logCaughtError).toHaveBeenCalledTimes(1);
});

it("keeps a newer session of the same key when an older one closes", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  const older = await sessions.turn(request("run/g"));
  await sessions.discard("run/g");
  await sessions.turn(request("run/g"));
  await older.close();
  expect(sessions.isOpen("run/g")).toBe(true);
});

it("restores a retained session of a group without prompting the adapter", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  const restoredSession = session();
  sessions.restore("run/g", {
    record: recordOf({
      group: { creatorStepId: "creator", turn: 4 },
      continuationCapabilities: {
        canResume: true,
        canLoad: false,
        adapter: "codex",
      },
      turnEndedAt: "then",
    }),
    userId: "user",
    mcp: null,
    session: restoredSession,
    started: null,
    stepId: "step",
    runnerIdentity: { connectionId: "runner", accountId: "account" },
  });
  expect(sessions.instanceId("run/g")).toBe("restored");
  expect(
    sessions.link("run/g", {
      groupId: "g",
      stepId: "s",
      adapter: "claude_code",
    }),
  ).toMatchObject({ creatorStepId: "creator", turn: 5, adapter: "codex_cli" });
  await restoredSession.turn;
  expect(open).not.toHaveBeenCalled();
});

it("restores loop and event sessions and the explicit number of turns", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  const base = {
    userId: "user",
    mcp: null,
    session: session(),
    started: null,
    stepId: "step",
  };
  sessions.restore("run/loop", {
    ...base,
    record: recordOf({ loop: { turn: 6 } }),
  });
  sessions.restore("run/event", {
    ...base,
    record: recordOf({ event: { turn: 8 } }),
  });
  sessions.restore("run/plain", { ...base, record: recordOf() });
  sessions.restore("run/given", { ...base, record: recordOf(), turns: 9 });
  const step = { groupId: "g", stepId: "s", adapter: "codex_cli" as const };
  expect(sessions.link("run/loop", step).turn).toBe(7);
  expect(sessions.link("run/event", step).turn).toBe(9);
  expect(sessions.link("run/plain", step)).toMatchObject({
    turn: 2,
    creatorStepId: "step",
  });
  expect(sessions.link("run/given", step).turn).toBe(10);
});

it("continues a restored session only with its own runtime", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  const restored = session();
  sessions.restore("run/g", {
    record: recordOf({ turnEndedAt: "then" }),
    userId: "user",
    mcp: null,
    session: restored,
    started: null,
    stepId: "step",
  });
  await restored.turn;
  await (
    await sessions.turn(request("run/g"))
  ).turn;
  expect(next).toHaveBeenCalledTimes(1);
  next.mockResolvedValueOnce(turnOf({ effective: { model: "other" } }));
  const changed = await (await sessions.turn(request("run/g"))).turn;
  expect(changed.errorCode).toBe("plan_context_changed");
});

it("refuses to restore a session that no ACP adapter can have owned", () => {
  const sessions = new AgentPlanGroupSessions(execution);
  const base = {
    userId: "user",
    mcp: null,
    session: session(),
    started: null,
    stepId: "step",
  };
  for (const extra of [
    { runner: "api" },
    { runner: "unknown" },
    { requested: { ...recordOf().requested, options: undefined } },
  ])
    expect(() =>
      sessions.restore("run/g", { ...base, record: recordOf(extra) }),
    ).toThrow(expect.objectContaining({ code: "plan_context_changed" }));
});

it("logs a restored turn that fails and keeps the queue alive", async () => {
  const sessions = new AgentPlanGroupSessions(execution);
  const failing: PlanSession = {
    turn: Promise.reject(new Error("turn")),
    next,
    close,
  };
  sessions.restore("run/g", {
    record: recordOf(),
    userId: "user",
    mcp: null,
    session: failing,
    started: null,
    stepId: "step",
  });
  await sessions.reserve("run/g").ready;
  expect(logCaughtError).toHaveBeenCalledTimes(1);
});
