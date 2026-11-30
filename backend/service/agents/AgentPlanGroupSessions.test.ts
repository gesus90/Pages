import { beforeEach, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";

import { AgentPlanGroupSessions } from "./AgentPlanGroupSessions";

import type { GroupSessionResume } from "./AgentPlanGroupSessions";

import type {
  AgentPlanSessionInput,
  PlanExecution,
  PlanSession,
  PlanSessionClosed,
  PlanSessionObserver,
  PlanSessionTurn,
} from "@/backend/agents/AgentPlanExecution";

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

function inputOf(
  extra: object = {},
  provider = "codex_cli",
): AgentPlanSessionInput {
  const value: unknown = {
    agent: {
      connection: { provider, id: "connection" },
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
    resourceContext: { stepId: "step" },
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

const open = vi.fn<PlanExecution["open"]>();
const next = vi.fn<NonNullable<PlanSession["next"]>>();
const close = vi.fn<PlanSession["close"]>();

function execution(): PlanExecution {
  return { run: async () => "", open };
}

function observerOf(
  extra: Partial<PlanSessionObserver> = {},
): PlanSessionObserver {
  return { started: vi.fn(), identified: vi.fn(), ...extra };
}

function request(
  key: string,
  options: {
    readonly input?: AgentPlanSessionInput;
    readonly signal?: AbortSignal;
    readonly observer?: PlanSessionObserver;
  } = {},
): Parameters<AgentPlanGroupSessions["turn"]>[0] {
  return {
    key,
    input: options.input ?? inputOf(),
    signal: options.signal ?? new AbortController().signal,
    observer: options.observer ?? observerOf(),
  };
}

function openedSession(turn: PlanSessionTurn = turnOf()): PlanSession {
  return { turn: Promise.resolve(turn), next, close };
}

beforeEach(() => {
  vi.resetAllMocks();
  open.mockImplementation(async () => openedSession());
  next.mockImplementation(async () => turnOf());
  close.mockResolvedValue(closedOf());
});

it("rejects an adapter that cannot share sessions and a stopped start", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  await expect(
    sessions.turn(request("run/g", { input: inputOf({}, "openai") })),
  ).rejects.toMatchObject({ code: "plan_group_session_unsupported" });
  const controller = new AbortController();
  controller.abort();
  await expect(
    sessions.turn(request("run/g", { signal: controller.signal })),
  ).rejects.toBeInstanceOf(AgentPlanCancelledError);
  expect(open).not.toHaveBeenCalled();
});

it("stops a start whose signal aborts right before the process opens", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  const controller = new AbortController();
  let reads = 0;
  Object.defineProperty(controller.signal, "aborted", {
    get: () => {
      reads += 1;
      return reads > 1;
    },
  });
  await expect(
    sessions.turn(request("run/g", { signal: controller.signal })),
  ).rejects.toBeInstanceOf(AgentPlanCancelledError);
  expect(open).not.toHaveBeenCalled();
});

it("opens the group's session once and continues it for later members", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  const observer = observerOf({ capabilities: vi.fn() });
  const first = await sessions.turn(request("run/g", { observer }));
  expect((await first.turn).sessionId).toBe("native");
  expect(open.mock.calls[0]?.[0]).toMatchObject({
    resumeSessionId: undefined,
    options: { timeoutMinutes: 0 },
  });
  expect(sessions.instanceId("run/g")).toBe("instance");
  expect(sessions.isOpen("run/g")).toBe(true);
  const second = await sessions.turn(request("run/g"));
  await second.turn;
  expect(next).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledTimes(1);
});

it("forwards the milestones of the opening turn and keeps the start for later members", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  const details = {
    mode: "one_shot" as const,
    processId: 7,
    startedAt: "then",
    arguments: [],
    unattended: "",
  };
  open.mockImplementation(async (unusedInput, unusedSignal, watcher) => {
    watcher.identified("native");
    watcher.capabilities?.({
      canResume: true,
      canLoad: false,
      adapter: "codex",
    });
    watcher.started(details);
    return openedSession();
  });
  const observer = observerOf({ capabilities: vi.fn() });
  await sessions.turn(request("run/g", { observer }));
  expect(observer.identified).toHaveBeenCalledWith("native");
  expect(observer.started).toHaveBeenCalledWith(details);
  const later = observerOf({ capabilities: vi.fn() });
  await sessions.turn(request("run/g", { observer: later }));
  const [continued] = vi.mocked(later.started).mock.calls[0] ?? [];
  expect(continued?.processId).toBe(7);
  expect(continued?.startedAt).not.toBe("then");
  expect(later.capabilities).toHaveBeenCalledTimes(1);
});

it("updates the capabilities that an adapter announces after the session opened", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  let announce: PlanSessionObserver["capabilities"];
  open.mockImplementation(async (unusedInput, unusedSignal, watcher) => {
    announce = watcher.capabilities;
    return openedSession();
  });
  await sessions.turn(request("run/g"));
  announce?.({ canResume: true, canLoad: false, adapter: "codex" });
  const later = observerOf({ capabilities: vi.fn() });
  await sessions.turn(request("run/g", { observer: later }));
  expect(later.capabilities).toHaveBeenCalledTimes(1);
});

it("forwards an abort of the caller to the process while the start is pending", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  const controller = new AbortController();
  let processSignal: AbortSignal | undefined;
  open.mockImplementation(async (unusedInput, signal) => {
    processSignal = signal;
    controller.abort("stop");
    return openedSession();
  });
  const view = await sessions.turn(
    request("run/g", { signal: controller.signal }),
  );
  await view.turn;
  expect(processSignal?.aborted).toBe(true);
  expect(processSignal?.reason).toBe("stop");
});

it("detaches from the caller's signal once the opening turn ended", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  const controller = new AbortController();
  let processSignal: AbortSignal | undefined;
  open.mockImplementation(async (unusedInput, signal) => {
    processSignal = signal;
    return openedSession();
  });
  const view = await sessions.turn(
    request("run/g", { signal: controller.signal }),
  );
  await view.turn;
  controller.abort("late");
  expect(processSignal?.aborted).toBe(false);
});

it("closes a session that cannot take another turn and reports it as retired", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  open.mockImplementation(async () => ({
    turn: Promise.resolve(turnOf()),
    close,
  }));
  const retired = vi.fn();
  await expect(
    sessions.turn(request("run/g", { observer: observerOf({ retired }) })),
  ).rejects.toMatchObject({ code: "plan_group_session_unsupported" });
  expect(retired).toHaveBeenCalledWith(closedOf(), "process_exit");
  await expect(sessions.turn(request("run/g"))).rejects.toMatchObject({
    code: "plan_group_session_unsupported",
  });
});

it("lets a start that failed before its process began be repeated", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  open.mockRejectedValueOnce(new Error("spawn"));
  await expect(sessions.turn(request("run/g"))).rejects.toThrow("spawn");
  await expect(sessions.turn(request("run/g"))).resolves.toBeDefined();
  expect(logCaughtError).toHaveBeenCalledTimes(1);
});

it("never opens a second session after a process had started", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  open.mockImplementationOnce(async (unusedInput, unusedSignal, watcher) => {
    watcher.started({
      mode: "one_shot",
      processId: 1,
      startedAt: "then",
      arguments: [],
      unattended: "",
    });
    throw new Error("died");
  });
  await expect(sessions.turn(request("run/g"))).rejects.toThrow("died");
  await expect(sessions.turn(request("run/g"))).rejects.toMatchObject({
    code: "plan_group_session_lost",
  });
});

it("reopens a lost group only through a verified native resume", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  sessions.markLost("run/g");
  await expect(sessions.turn(request("run/g"))).rejects.toMatchObject({
    code: "plan_group_session_lost",
  });
  const resume = { sessionId: "old", creatorStepId: "creator", turns: 2 };
  await sessions.turn(request("run/g"), resume);
  expect(open.mock.calls[0]?.[0]).toMatchObject({ resumeSessionId: "old" });
  expect(
    sessions.link("run/g", { groupId: "g", stepId: "s", adapter: "codex_cli" }),
  ).toMatchObject({
    role: "continued",
    creatorStepId: "creator",
    turn: 4,
  });
});

it("keeps a reopened group marked after its resume failed", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  sessions.markLost("run/g");
  open.mockRejectedValueOnce(new Error("resume"));
  await expect(
    sessions.turn(request("run/g"), {
      sessionId: "old",
      creatorStepId: "c",
      turns: 1,
    }),
  ).rejects.toThrow("resume");
  await expect(sessions.turn(request("run/g"))).rejects.toMatchObject({
    code: "plan_group_session_lost",
  });
});

function isResume(value: unknown): value is GroupSessionResume {
  return typeof value === "object" && value !== null;
}

it("falls back to the request when a resume names no session, creator or turns", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  sessions.markLost("run/g");
  const resume: unknown = {};
  if (!isResume(resume)) throw new Error("fixture");
  await sessions.turn(
    request("run/g", { input: inputOf({ resumeSessionId: "given" }) }),
    resume,
  );
  expect(open.mock.calls[0]?.[0]).toMatchObject({ resumeSessionId: "given" });
  expect(
    sessions.link("run/g", { groupId: "g", stepId: "s", adapter: "codex_cli" }),
  ).toMatchObject({ creatorStepId: "step", turn: 2 });
  sessions.markLost("run/h");
  await sessions.turn(
    request("run/h", { input: inputOf({ resourceContext: undefined }) }),
    resume,
  );
  expect(
    sessions.link("run/h", { groupId: "g", stepId: "s", adapter: "codex_cli" }),
  ).toMatchObject({ creatorStepId: "" });
});

it("rejects a continued turn after the session was lost or reconfigured", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  await sessions.turn(request("run/g"));
  await expect(
    sessions.turn(
      request("run/g", { input: inputOf({ directory: "/other" }) }),
    ),
  ).rejects.toMatchObject({ code: "plan_context_changed" });
  next.mockResolvedValueOnce(turnOf({ failure: "failed" }));
  const failed = await sessions.turn(request("run/g"));
  expect((await failed.turn).failure).toBe("failed");
  await expect(sessions.turn(request("run/g"))).rejects.toMatchObject({
    code: "plan_group_session_lost",
  });
});

it("honors beforeStart and a stop that arrives while waiting for it", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  await sessions.turn(request("run/g"));
  const controller = new AbortController();
  const beforeStart = vi.fn(async () => {
    controller.abort();
  });
  await expect(
    sessions.turn(
      request("run/g", {
        input: inputOf({ beforeStart }),
        signal: controller.signal,
      }),
    ),
  ).rejects.toBeInstanceOf(AgentPlanCancelledError);
  expect(next).not.toHaveBeenCalled();
});

it("rejects a continued turn when the adapter withdrew its next turn", async () => {
  const session = openedSession();
  open.mockResolvedValue(session);
  const sessions = new AgentPlanGroupSessions(execution());
  await sessions.turn(request("run/g"));
  delete session.next;
  expect(sessions.isOpen("run/g")).toBe(false);
  await expect(sessions.turn(request("run/g"))).rejects.toMatchObject({
    code: "plan_context_changed",
  });
});

it("rejects a turn when the adapter withdraws its next turn while the start is awaited", async () => {
  const session = openedSession();
  open.mockResolvedValue(session);
  const sessions = new AgentPlanGroupSessions(execution());
  await sessions.turn(request("run/g"));
  const beforeStart = vi.fn(async () => {
    delete session.next;
  });
  await expect(
    sessions.turn(request("run/g", { input: inputOf({ beforeStart }) })),
  ).rejects.toMatchObject({ code: "plan_group_session_unsupported" });
});

it("continues through the view of a turn with the member's own input", async () => {
  const sessions = new AgentPlanGroupSessions(execution());
  const view = await sessions.turn(request("run/g"));
  const continued = await view.next?.(
    inputOf({ prompt: "more" }),
    new AbortController().signal,
    observerOf(),
  );
  expect(continued?.sessionId).toBe("native");
  expect(next.mock.calls[0]?.[0]).toMatchObject({
    prompt: "more",
    directory: "/work",
  });
  expect(await view.close()).toEqual(closedOf());
});
