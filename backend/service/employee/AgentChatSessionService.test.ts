import { beforeEach, expect, it, vi } from "vitest";

import {
  AgentChatSessionService,
  agentChatSessionState,
} from "./AgentChatSessionService";

import type { AgentChatSessionViewer } from "./AgentChatSessionService";
import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => ({ logged: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: (...[, work]: [string, () => Promise<void>]) =>
    work(),
}));

const agent = {
  id: "agent",
  displayName: "Pica",
  isAgent: true,
} as unknown as User;
const person = { id: "person" } as unknown as User;
const asAdministrator: AgentChatSessionViewer = {
  user: person,
  isAdministrator: true,
};
const asPerson: AgentChatSessionViewer = {
  user: person,
  isAdministrator: false,
};

function session(change: Record<string, unknown> = {}): unknown {
  return {
    sessionId: "s1",
    agentId: "agent",
    kind: "direct",
    chatId: "person",
    chatName: "Chat",
    isConfidential: false,
    needsRestart: false,
    contextUsed: 50,
    contextSize: 100,
    tokensTotal: 10,
    lastActivityAt: "2026-01-01",
    ...change,
  };
}

function setup(
  options: {
    readonly sessions?: readonly unknown[];
    readonly settings?: unknown;
    readonly found?: unknown;
    readonly user?: unknown;
    readonly state?: string | null;
    readonly isSaved?: boolean;
    readonly conversation?: unknown;
    readonly hasPool?: boolean;
    readonly hasClock?: boolean;
  } = {},
): {
  readonly service: AgentChatSessionService;
  readonly lifecycle: Record<
    "stop" | "summarize" | "restart",
    ReturnType<typeof vi.fn>
  >;
  readonly setNeedsRestart: ReturnType<typeof vi.fn>;
  readonly saveSettings: ReturnType<typeof vi.fn>;
  readonly tokensOn: ReturnType<typeof vi.fn>;
} {
  const lifecycle = {
    stop: vi.fn(() => Promise.resolve()),
    summarize: vi.fn(() => Promise.resolve()),
    restart: vi.fn(() => Promise.resolve()),
  };
  const setNeedsRestart = vi.fn(() => Promise.resolve());
  const saveSettings = vi.fn(() => Promise.resolve(options.isSaved ?? true));
  const tokensOn = vi.fn(() => Promise.resolve(99));
  const sessions = options.sessions ?? [session()];
  const store = {
    chatSessions: () => ({
      list: () => Promise.resolve(sessions),
      tokensOn,
      find: () =>
        Promise.resolve("found" in options ? options.found : sessions[0]),
      setNeedsRestart,
      saveSettings,
      settings: () => Promise.resolve(options.settings),
      forChat: () => Promise.resolve(sessions),
    }),
    conversations: () => ({
      find: () => Promise.resolve(options.conversation),
    }),
  };
  const service = new AgentChatSessionService({
    store,
    users: {
      findById: () => Promise.resolve("user" in options ? options.user : agent),
    },
    lifecycle,
    pool:
      options.hasPool === false
        ? null
        : { stateOf: () => ("state" in options ? options.state : "idle") },
    isWorking: () => Promise.resolve(false),
    waitingMessages: () => Promise.resolve(2),
    isMember: (conversationId: string) =>
      Promise.resolve(conversationId === "group-1"),
    defaultIdleMinutes: () => Promise.resolve(15),
    ...(options.hasClock === false
      ? {}
      : { now: () => new Date("2026-03-04T10:00:00Z") }),
  } as unknown as ConstructorParameters<typeof AgentChatSessionService>[0]);
  return { service, lifecycle, setNeedsRestart, saveSettings, tokensOn };
}

beforeEach(() => {
  mocks.logged.mockReset();
});

it("tells where a session stands", () => {
  const base = { isWorking: false, hasProcess: false, needsRestart: false };

  expect(agentChatSessionState({ ...base, isWorking: true })).toBe("working");
  expect(agentChatSessionState({ ...base, needsRestart: true })).toBe(
    "restart_needed",
  );
  expect(agentChatSessionState({ ...base, hasProcess: true })).toBe("ready");
  expect(agentChatSessionState(base)).toBe("resting");
});

it("gives an administrator every session of the agent", async () => {
  const { service, tokensOn } = setup({
    sessions: [
      session(),
      session({ sessionId: "s2", kind: "group", chatId: "other" }),
    ],
  });

  const overview = await service.overview(asAdministrator, "agent");

  expect(overview).toMatchObject({
    agentId: "agent",
    agentName: "Pica",
    openSessions: 2,
    restingSessions: 0,
    tokensToday: 99,
    canChangeSettings: true,
    settings: { idleMinutes: 15, restartPercent: 80 },
  });
  expect(overview.sessions[0]).toMatchObject({
    state: "ready",
    contextPercent: 50,
    waitingMessages: 2,
    tokens: 10,
    chat: { kind: "direct", id: "person", name: "Chat" },
  });
  expect(tokensOn).toHaveBeenCalledWith("agent", "2026-03-04");
});

it("gives a person only the sessions of their chats", async () => {
  const { service } = setup({
    sessions: [
      session(),
      session({ sessionId: "s2", chatId: "someone" }),
      session({ sessionId: "s3", kind: "group", chatId: "group-1" }),
      session({ sessionId: "s4", kind: "group", chatId: "group-2" }),
    ],
    settings: { idleMinutes: 5, restartPercent: 70 },
    hasPool: false,
    hasClock: false,
  });

  const overview = await service.overview(asPerson, "agent");

  expect(overview.sessions.map((entry) => entry.sessionId)).toEqual([
    "s1",
    "s3",
  ]);
  expect(overview.sessions[0]?.state).toBe("resting");
  expect(overview.restingSessions).toBe(2);
  expect(overview.settings).toEqual({ idleMinutes: 5, restartPercent: 70 });
  expect(overview.canChangeSettings).toBe(false);
});

it("counts a session without a process as resting", async () => {
  const { service } = setup({ state: null });

  const overview = await service.overview(asAdministrator, "agent");

  expect(overview.openSessions).toBe(0);
});

it("refuses the sessions of an account that is no agent", async () => {
  const { service } = setup({ user: { id: "agent", isAgent: false } });
  const { service: missing } = setup({ user: undefined });

  await expect(service.overview(asPerson, "agent")).rejects.toMatchObject({
    code: "notFound",
  });
  await expect(missing.overview(asPerson, "agent")).rejects.toMatchObject({
    code: "notFound",
  });
});

it("stops a session at once", async () => {
  const { service, lifecycle } = setup();

  await service.act(asPerson, "stop", "s1");

  expect(lifecycle.stop).toHaveBeenCalledWith(agent, "s1");
  expect(lifecycle.summarize).not.toHaveBeenCalled();
});

it("summarizes a session in the background", async () => {
  const { service, lifecycle, setNeedsRestart } = setup();

  await service.act(asPerson, "summarize", "s1");

  expect(lifecycle.summarize).toHaveBeenCalledWith(agent, "s1");
  expect(setNeedsRestart).not.toHaveBeenCalled();
});

it("marks a session and restarts it in the background", async () => {
  const { service, lifecycle, setNeedsRestart } = setup();

  await service.act(asPerson, "restart", "s1");

  expect(setNeedsRestart).toHaveBeenCalledWith("s1", true);
  expect(lifecycle.restart).toHaveBeenCalledWith(agent, "s1");
});

it("logs a background action that fails", async () => {
  const { service, lifecycle } = setup();
  lifecycle.restart.mockRejectedValueOnce(new Error("down"));

  await service.act(asPerson, "restart", "s1");
  await Promise.resolve();

  expect(mocks.logged).toHaveBeenCalledTimes(1);
});

it("refuses an action on a session that is missing or not visible", async () => {
  const { service } = setup({ found: undefined });
  const { service: hidden } = setup({
    found: session({ chatId: "someone" }),
  });

  await expect(service.act(asPerson, "stop", "s1")).rejects.toMatchObject({
    code: "notFound",
  });
  await expect(hidden.act(asPerson, "stop", "s1")).rejects.toMatchObject({
    code: "notFound",
  });
});

it("saves the settings for an administrator", async () => {
  const { service, saveSettings } = setup();

  await service.saveSettings(asAdministrator, "agent", {
    idleMinutes: "20",
    restartPercent: 60,
  });

  expect(saveSettings).toHaveBeenCalledWith("agent", {
    idleMinutes: 20,
    restartPercent: 60,
  });
});

it("refuses settings from others, invalid ones and for unknown agents", async () => {
  const { service } = setup();
  const { service: unsaved } = setup({ isSaved: false });
  const valid = { idleMinutes: 20, restartPercent: 60 };

  await expect(
    service.saveSettings(asPerson, "agent", valid),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    service.saveSettings(asAdministrator, "agent", { idleMinutes: 0 }),
  ).rejects.toMatchObject({ code: "invalidInput" });
  await expect(
    unsaved.saveSettings(asAdministrator, "agent", valid),
  ).rejects.toMatchObject({ code: "notFound" });
});

it("reads the brief of a direct chat", async () => {
  const { service } = setup({
    conversation: { sessionId: "s1" },
    settings: { idleMinutes: 5, restartPercent: 70 },
  });

  const brief = await service.directBrief("agent", "person", {
    isWorking: true,
    waitingMessages: 1,
  });

  expect(brief).toMatchObject({
    sessionId: "s1",
    state: "working",
    restartPercent: 70,
    waitingMessages: 1,
    contextUsed: 50,
    contextSize: 100,
  });
});

it("has no brief before the first message", async () => {
  const signals = { isWorking: false, waitingMessages: 0 };
  const { service } = setup();
  const { service: withoutSession } = setup({
    conversation: { sessionId: "s1" },
    found: undefined,
  });

  expect(await service.directBrief("agent", "person", signals)).toBeUndefined();
  expect(
    await withoutSession.directBrief("agent", "person", signals),
  ).toBeUndefined();
});

it("reads the briefs of a group", async () => {
  const { service } = setup({ sessions: [session({ kind: "group" })] });

  const briefs = await service.groupBriefs("group-1", () => ({
    isWorking: false,
    waitingMessages: 3,
  }));

  expect(briefs).toHaveLength(1);
  expect(briefs[0]).toMatchObject({
    waitingMessages: 3,
    restartPercent: 80,
    state: "ready",
  });
});

it("lets an administrator act on any session", async () => {
  const { service, lifecycle } = setup({
    found: session({ chatId: "someone" }),
  });

  await service.act(asAdministrator, "stop", "s1");

  expect(lifecycle.stop).toHaveBeenCalledTimes(1);
});
