import { expect, it, vi } from "vitest";

import { AGENT_CHAT_SESSION_RESTART_DEFAULT_PERCENT } from "@/definition/AgentChatSession";

import {
  AgentChatSessionLifecycle,
  contextPercentOf,
  type AgentChatSessionLifecycleDependencies,
} from "./AgentChatSessionLifecycle";

import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => ({ caught: vi.fn(), event: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.caught,
  logEvent: mocks.event,
}));

const agent = { id: "ag", displayName: "Agent" } as unknown as User;
const at = new Date("2026-02-03T04:05:06.000Z");

interface Overrides {
  acp?: null;
  pool?: null;
  hasLogbook?: boolean;
  hasClock?: boolean;
}

interface State {
  update: { job: Record<string, unknown> } | undefined;
  session: Record<string, unknown> | undefined;
  settings: { restartPercent: number } | null;
  employee: object | undefined;
  transcript: { id: string; role: string; content: string }[];
  stored: { throughId: string; summary: string } | undefined;
  summarize: ReturnType<typeof vi.fn<() => Promise<string | null>>>;
  logbook: ReturnType<typeof vi.fn>;
}

function freshState(): State {
  return {
    update: {
      job: {
        state: "completed",
        usage: { context: { used: 90, size: 100 }, tokens: { total: 7 } },
      },
    },
    session: { needsRestart: false, contextUsed: 90, contextSize: 100 },
    settings: null,
    employee: {},
    transcript: [],
    stored: undefined,
    summarize: vi.fn(async (): Promise<string | null> => "summary"),
    logbook: vi.fn(async () => undefined),
  };
}

function setup(overrides: Overrides = {}): {
  lifecycle: AgentChatSessionLifecycle;
  state: State;
  calls: Record<string, ReturnType<typeof vi.fn>>;
} {
  const state = freshState();
  const calls = {
    update: vi.fn(async () => state.update),
    stop: vi.fn(async () => undefined),
    settled: vi.fn(async () => undefined),
    poolClose: vi.fn(async () => undefined),
    acpRemove: vi.fn(async () => undefined),
    messagesRemove: vi.fn(async () => undefined),
    recordUsage: vi.fn(async () => undefined),
    setNeedsRestart: vi.fn(async () => undefined),
    markRestarted: vi.fn(async () => undefined),
    sessionRemove: vi.fn(async () => undefined),
    saveSummary: vi.fn(async () => undefined),
  };
  const dependencies = {
    store: {
      chatSessions: () => ({
        recordUsage: calls.recordUsage,
        find: async () => state.session,
        setNeedsRestart: calls.setNeedsRestart,
        settings: async () => state.settings,
        markRestarted: calls.markRestarted,
        remove: calls.sessionRemove,
      }),
      employees: () => ({ find: async () => state.employee }),
      chats: () => ({
        summary: async () => state.stored,
        saveSummary: calls.saveSummary,
      }),
    },
    messages: {
      messages: async () => state.transcript,
      remove: calls.messagesRemove,
    },
    acp:
      overrides.acp === null
        ? null
        : { update: calls.update, stop: calls.stop, settled: calls.settled },
    pool: overrides.pool === null ? null : { close: calls.poolClose },
    acpSessions: { remove: calls.acpRemove },
    summaries: () => ({ summarize: state.summarize }),
    ...(overrides.hasLogbook === false ? {} : { logbook: state.logbook }),
    ...(overrides.hasClock === false ? {} : { now: () => at }),
  } as unknown as AgentChatSessionLifecycleDependencies;
  return {
    lifecycle: new AgentChatSessionLifecycle(dependencies),
    state,
    calls,
  };
}

it("computes the context percent", () => {
  expect(contextPercentOf({ contextUsed: null, contextSize: 10 })).toBeNull();
  expect(contextPercentOf({ contextUsed: 1, contextSize: null })).toBeNull();
  expect(contextPercentOf({ contextUsed: 1, contextSize: 0 })).toBeNull();
  expect(contextPercentOf({ contextUsed: 1, contextSize: 3 })).toBe(33);
  expect(contextPercentOf({ contextUsed: 300, contextSize: 3 })).toBe(100);
});

it("records a round and restarts a session over the threshold", async () => {
  const { lifecycle, state, calls } = setup();
  state.settings = { restartPercent: 80 };

  await lifecycle.afterRound(agent, "s1");

  expect(calls.recordUsage).toHaveBeenCalledWith("s1", {
    contextUsed: 90,
    contextSize: 100,
    tokens: 7,
    day: "2026-02-03",
    at: at.toISOString(),
  });
  expect(calls.setNeedsRestart).toHaveBeenCalledWith("s1", true);
  expect(calls.markRestarted).toHaveBeenCalledWith("s1", at.toISOString());
});

it("records a round without context data and below the threshold", async () => {
  const { lifecycle, state, calls } = setup();
  state.update = {
    job: {
      state: "completed",
      usage: { context: undefined, tokens: undefined },
    },
  };
  state.session = { contextUsed: null, contextSize: null };

  await lifecycle.afterRound(agent, "s1");

  expect(calls.recordUsage).toHaveBeenCalledWith(
    "s1",
    expect.objectContaining({
      contextUsed: null,
      contextSize: null,
      tokens: 0,
    }),
  );
  state.session = { contextUsed: 1, contextSize: 0 };
  await lifecycle.afterRound(agent, "s1");
  state.session = { contextUsed: 10, contextSize: 100 };
  state.settings = { restartPercent: 50 };
  await lifecycle.afterRound(agent, "s1");
  expect(calls.setNeedsRestart).not.toHaveBeenCalled();
});

it("leaves a session alone without ACP, update, running job or row", async () => {
  const { lifecycle, state, calls } = setup();

  state.update = undefined;
  await lifecycle.afterRound(agent, "s1");
  state.update = { job: { state: "running" } };
  await lifecycle.afterRound(agent, "s1");
  expect(calls.recordUsage).not.toHaveBeenCalled();

  state.update = {
    job: { state: "completed", usage: {} },
  };
  state.session = undefined;
  await lifecycle.afterRound(agent, "s1");
  expect(calls.setNeedsRestart).not.toHaveBeenCalled();

  const bare = setup({ acp: null });
  await bare.lifecycle.afterRound(agent, "s1");
  expect(bare.calls.recordUsage).not.toHaveBeenCalled();
});

it("logs a failure of a round without throwing", async () => {
  const { lifecycle, calls } = setup();
  calls.update.mockRejectedValueOnce(new Error("boom"));

  await lifecycle.afterRound(agent, "s1");

  expect(mocks.caught).toHaveBeenCalled();
});

it("reads the restart threshold of an agent", async () => {
  const { lifecycle, state } = setup();

  expect(await lifecycle.restartPercent("ag")).toBe(
    AGENT_CHAT_SESSION_RESTART_DEFAULT_PERCENT,
  );
  state.settings = { restartPercent: 42 };
  expect(await lifecycle.restartPercent("ag")).toBe(42);
});

it("restarts before a round only when needed", async () => {
  const { lifecycle, state, calls } = setup();

  state.session = undefined;
  await lifecycle.restartIfNeeded(agent, "s1");
  state.session = { needsRestart: false };
  await lifecycle.restartIfNeeded(agent, "s1");
  expect(calls.markRestarted).not.toHaveBeenCalled();

  state.session = { needsRestart: true };
  await lifecycle.restartIfNeeded(agent, "s1");
  expect(calls.markRestarted).toHaveBeenCalledTimes(1);
});

it("forgets the session when a restart before a round fails", async () => {
  const { lifecycle, state, calls } = setup();
  state.session = { needsRestart: true };
  calls.settled.mockRejectedValueOnce(new Error("settle"));

  await lifecycle.restartIfNeeded(agent, "s1");

  expect(mocks.caught).toHaveBeenCalled();
  expect(calls.markRestarted).toHaveBeenCalledTimes(1);
});

it("shares one restart between concurrent callers", async () => {
  const { lifecycle, calls } = setup();

  await Promise.all([
    lifecycle.restart(agent, "s1"),
    lifecycle.renew(agent, "s1"),
    lifecycle.close(agent, "s1", { isAborted: false }),
  ]);

  expect(calls.markRestarted).toHaveBeenCalledTimes(1);
  expect(calls.sessionRemove).not.toHaveBeenCalled();
});

it("restarts with a failed summary logged", async () => {
  const { lifecycle, state, calls } = setup({ acp: null, pool: null });
  state.employee = undefined;
  state.summarize.mockRejectedValueOnce(new Error("x"));

  await lifecycle.restart(agent, "s1");
  state.employee = {};
  state.transcript = [{ id: "1", role: "user", content: "hi" }];
  state.summarize.mockRejectedValueOnce(new Error("summary"));
  await lifecycle.restart(agent, "s1");

  expect(mocks.caught).toHaveBeenCalled();
  expect(calls.markRestarted).toHaveBeenCalledTimes(2);
  expect(calls.poolClose).not.toHaveBeenCalled();
});

it("summarizes the new messages of a chat", async () => {
  const { lifecycle, state, calls } = setup();
  state.transcript = [
    { id: "1", role: "user", content: "old" },
    { id: "2", role: "user", content: "question" },
    { id: "3", role: "assistant", content: "answer" },
  ];
  state.stored = { throughId: "1", summary: "before" };

  expect(await lifecycle.summarize(agent, "s1")).toBe(true);

  expect(state.summarize).toHaveBeenCalledWith(
    { agent, employee: {}, runsNow: true },
    {
      previous: "before",
      messages: [
        { from: "chat", text: "question" },
        { from: "Agent", text: "answer" },
      ],
    },
  );
  expect(calls.saveSummary).toHaveBeenCalledWith("s1", {
    summary: "summary",
    throughId: "3",
  });
});

it("summarizes without or after an empty previous summary", async () => {
  const { lifecycle, state } = setup();
  state.transcript = [{ id: "1", role: "user", content: "a" }];

  await lifecycle.summarize(agent, "s1");
  state.stored = { throughId: "gone", summary: "" };
  await lifecycle.summarize(agent, "s1");

  const previous = state.summarize.mock.calls.map(
    (call) => (call as unknown as [unknown, { previous: unknown }])[1].previous,
  );
  expect(previous).toEqual([null, null]);
});

it("stores no summary without an agent, messages or an answer", async () => {
  const { lifecycle, state, calls } = setup();

  state.employee = undefined;
  expect(await lifecycle.summarize(agent, "s1")).toBe(false);
  state.employee = {};
  expect(await lifecycle.summarize(agent, "s1")).toBe(false);
  state.transcript = [{ id: "1", role: "user", content: "a" }];
  state.summarize.mockResolvedValueOnce(null);
  expect(await lifecycle.summarize(agent, "s1")).toBe(false);
  expect(calls.saveSummary).not.toHaveBeenCalled();
});

it("renews a session with an empty summary", async () => {
  const { lifecycle, state, calls } = setup();
  state.transcript = [{ id: "9", role: "user", content: "a" }];

  await lifecycle.renew(agent, "s1");

  expect(state.logbook).toHaveBeenCalledWith("s1");
  expect(calls.saveSummary).toHaveBeenCalledWith("s1", {
    summary: "",
    throughId: "9",
  });
  expect(calls.markRestarted).toHaveBeenCalled();
});

it("renews an empty session without logbook and logs a logbook failure", async () => {
  const bare = setup({ hasLogbook: false, acp: null });
  await bare.lifecycle.renew(agent, "s1");
  expect(bare.calls.saveSummary).not.toHaveBeenCalled();

  const failing = setup();
  failing.state.logbook.mockRejectedValueOnce(new Error("logbook"));
  await failing.lifecycle.renew(agent, "s1");
  expect(mocks.caught).toHaveBeenCalled();
});

it("closes a session for good", async () => {
  const { lifecycle, calls } = setup();

  await lifecycle.close(agent, "s1", { isAborted: true });

  expect(calls.stop).toHaveBeenCalledWith(agent, "s1");
  expect(calls.poolClose).toHaveBeenCalledWith("s1");
  expect(calls.acpRemove).toHaveBeenCalledWith("ag", "s1");
  expect(calls.messagesRemove).toHaveBeenCalledWith("ag", "s1");
  expect(calls.sessionRemove).toHaveBeenCalledWith("s1");
});

it("closes a session without abort, ACP or pool", async () => {
  const { lifecycle, calls } = setup({ acp: null, pool: null });

  await lifecycle.close(agent, "s1", { isAborted: false });

  expect(calls.sessionRemove).toHaveBeenCalledWith("s1");
});

it("stops the running answer", async () => {
  const { lifecycle, calls } = setup();
  await lifecycle.stop(agent, "s1");
  expect(calls.stop).toHaveBeenCalledWith(agent, "s1");

  await setup({ acp: null }).lifecycle.stop(agent, "s1");
});

it("uses the system clock without an injected one", async () => {
  const { lifecycle, calls } = setup({ hasClock: false });

  await lifecycle.restart(agent, "s1");

  const stamp = calls.markRestarted.mock.calls[0] as unknown as [
    string,
    string,
  ];
  expect(Date.parse(stamp[1])).toBeGreaterThan(at.getTime());
});
