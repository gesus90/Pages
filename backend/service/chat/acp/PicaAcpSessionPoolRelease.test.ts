import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

const mocks = vi.hoisted(() => ({
  logCaughtError: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logCaughtError,
}));

import { AcpCleanupUnconfirmedError } from "@/backend/error/AcpCleanupUnconfirmedError";
import { PicaAcpSessionPool } from "./PicaAcpSessionPool";

import type {
  ConversationRelease,
  ConversationReleaseReason,
  ConversationRunnerSession,
  ConversationSessionOwner,
} from "@/backend/agents/ConversationSessionRunner";
import type { PlanSessionTurn } from "@/backend/agents/AgentPlanExecution";
import type { PicaAcpPoolOpening } from "./PicaAcpSessionPool";
import type { PicaBridgeMcpChannel } from "./PicaBridge";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function releaseOf(
  reason: ConversationReleaseReason,
  isConfirmed = true,
): ConversationRelease {
  return { reason, exit: null, endedAt: "end", leftovers: 0, isConfirmed };
}

function turnOf(overrides: Record<string, unknown> = {}): PlanSessionTurn {
  return doubleOf<PlanSessionTurn>({
    output: "answer",
    sessionId: null,
    failure: null,
    errorCode: null,
    endedAt: "end",
    permissionDenials: 0,
    ...overrides,
  });
}

interface NativeOptions {
  readonly nativeSessionId?: string | null;
  readonly isConfirmed?: boolean;
  readonly withExtras?: boolean;
  readonly instanceId?: string;
}

interface Native {
  base: {
    nativeSessionId: Mock;
    round: Mock;
    release: Mock;
    steer?: Mock;
    interrupt?: Mock;
    cancelTool?: Mock;
  };
  exit: (release: ConversationRelease) => void;
  session: ConversationRunnerSession;
}

function nativeOf(options: NativeOptions = {}): Native {
  let exit: (release: ConversationRelease) => void = () => undefined;
  const exited = new Promise<ConversationRelease>((resolve) => {
    exit = resolve;
  });
  const base = {
    instanceId: options.instanceId ?? "instance",
    nativeSessionId: vi.fn(() =>
      options.nativeSessionId === undefined
        ? "native-1"
        : options.nativeSessionId,
    ),
    exited,
    round: vi.fn(async () => turnOf()),
    release: vi.fn(async (reason: ConversationReleaseReason) =>
      releaseOf(reason, options.isConfirmed ?? true),
    ),
    ...(options.withExtras
      ? {
          steer: vi.fn(async () => "injected"),
          interrupt: vi.fn(async () => true),
          cancelTool: vi.fn(async () => true),
        }
      : {}),
  };
  return { base, exit, session: doubleOf<ConversationRunnerSession>(base) };
}

function channelOf(
  agentId = "a1",
  conversationId = "c1",
): { base: { close: Mock }; channel: PicaBridgeMcpChannel } {
  const base = {
    owner: { agentId, conversationId },
    descriptor: {},
    close: vi.fn(),
  };
  return { base, channel: doubleOf<PicaBridgeMcpChannel>(base) };
}

function openingOf(overrides: Record<string, unknown> = {}): {
  base: { signal: AbortSignal; observer: { identified: Mock } };
  opening: PicaAcpPoolOpening;
} {
  const base = {
    session: {
      conversationId: "c1",
      agentId: "a1",
      agentName: "Agent",
      conversation: "Chat",
      fingerprint: "f1",
    },
    signal: new AbortController().signal,
    observer: { identified: vi.fn() },
    listener: { update: vi.fn() },
    input: vi.fn(() => ({})),
    turn: vi.fn(() => ({})),
    ...overrides,
  };
  return { base, opening: doubleOf<PicaAcpPoolOpening>(base) };
}

function conversationOf(
  conversationId: string,
  agentId = "a1",
  fingerprint = "f1",
): ConversationSessionOwner {
  return {
    conversationId,
    agentId,
    agentName: `Agent ${agentId}`,
    conversation: `Chat ${conversationId}`,
    fingerprint,
  };
}

function poolOf(
  natives: Native[],
  idleMinutes = 5,
  now?: () => Date,
): { pool: PicaAcpSessionPool; runner: { open: Mock }; idle: Mock } {
  const runner = {
    open: vi.fn(async () => {
      const next = natives.shift();
      if (!next) throw new Error("no native session");
      return { session: next.session, firstRound: Promise.resolve(turnOf()) };
    }),
  };
  const idle = vi.fn(async () => idleMinutes);
  const pool = new PicaAcpSessionPool({
    runner,
    idleMinutes: idle,
    ...(now ? { now } : {}),
  });
  return { pool, runner, idle };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

it("ends a session for a workspace and reports an unconfirmed end", async () => {
  const confirmed = nativeOf();
  const { pool } = poolOf([confirmed]);
  await expect(pool.closeForWorkspace("c1")).resolves.toBeUndefined();
  await (await pool.open(openingOf().opening)).close();

  await pool.closeForWorkspace("c1");

  expect(confirmed.base.release).toHaveBeenCalledWith("workspace");
  const stuck = nativeOf({ isConfirmed: false });
  const other = poolOf([stuck]);
  await (await other.pool.open(openingOf().opening)).close();
  await expect(other.pool.closeForWorkspace("c1")).rejects.toBeInstanceOf(
    AcpCleanupUnconfirmedError,
  );
});

it("hands a workspace release to a resting process and runs it after the end", async () => {
  const native = nativeOf();
  const { pool } = poolOf([native]);
  const release = vi.fn(async () => undefined);
  const failing = vi.fn(async () => {
    throw new Error("folder");
  });
  expect(pool.keepWorkspace("c1", release)).toBe(false);
  const session = await pool.open(openingOf().opening);
  expect(pool.keepWorkspace("c1", release)).toBe(false);
  await session.close();

  expect(pool.keepWorkspace("c1", release)).toBe(true);
  expect(pool.keepWorkspace("c1", failing)).toBe(true);
  await pool.close("c1");
  await flush();

  expect(release).toHaveBeenCalledTimes(1);
  expect(failing).toHaveBeenCalledTimes(1);
  expect(mocks.logCaughtError).toHaveBeenCalledWith(
    "PicaAcpSessionPool",
    expect.any(Error),
  );
});

it("refuses to keep a workspace for an ending session", async () => {
  const native = nativeOf({ isConfirmed: false });
  const { pool } = poolOf([native]);
  await (await pool.open(openingOf().opening)).close();
  await expect(pool.close("c1")).rejects.toBeInstanceOf(
    AcpCleanupUnconfirmedError,
  );

  expect(pool.keepWorkspace("c1", vi.fn())).toBe(false);
});

it("ends the resting sessions of an agent and lets a running round finish first", async () => {
  const resting = nativeOf();
  const running = nativeOf();
  const starting = nativeOf();
  const foreign = nativeOf();
  const { pool, runner } = poolOf([resting, running, foreign]);
  await (
    await pool.open(openingOf({ session: conversationOf("c1") }).opening)
  ).close();
  const busy = await pool.open(
    openingOf({ session: conversationOf("c2") }).opening,
  );
  await (
    await pool.open(openingOf({ session: conversationOf("c3", "a2") }).opening)
  ).close();
  let finishStart: () => void = () => undefined;
  runner.open.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishStart = () =>
          resolve({
            session: starting.session,
            firstRound: Promise.resolve(turnOf()),
          });
      }),
  );
  const pending = pool.open(
    openingOf({ session: conversationOf("c4") }).opening,
  );
  pending.catch(() => undefined);
  await flush();
  vi.mocked(runner.open).mockClear();

  await pool.closeForAgent("a1");

  expect(resting.base.release).toHaveBeenCalledWith("configuration");
  expect(foreign.base.release).not.toHaveBeenCalled();
  expect(running.base.release).not.toHaveBeenCalled();
  expect(pool.stateOf("c2")).toBeNull();
  await busy.close();
  expect(running.base.release).toHaveBeenCalledWith("failure");
  finishStart();
  await pending;
});

it("reports an unconfirmed end of an agent session", async () => {
  const { pool } = poolOf([nativeOf({ isConfirmed: false })]);
  await (await pool.open(openingOf().opening)).close();

  await expect(pool.closeForAgent("a1")).rejects.toBeInstanceOf(
    AcpCleanupUnconfirmedError,
  );
});

it("ends the session of a chat and reports an unconfirmed end", async () => {
  const native = nativeOf();
  const { pool } = poolOf([native]);
  await expect(pool.close("c1")).resolves.toBeUndefined();
  await (await pool.open(openingOf().opening)).close();

  await pool.close("c1");

  expect(native.base.release).toHaveBeenCalledWith("deletion");
  const stuck = nativeOf({ isConfirmed: false });
  const other = poolOf([stuck]);
  await (await other.pool.open(openingOf().opening)).close();
  await expect(other.pool.close("c1")).rejects.toBeInstanceOf(
    AcpCleanupUnconfirmedError,
  );
});

it("retries an unconfirmed release on the next call", async () => {
  const native = nativeOf({ isConfirmed: false });
  const { pool } = poolOf([native]);
  await (await pool.open(openingOf().opening)).close();
  await expect(pool.close("c1")).rejects.toBeInstanceOf(
    AcpCleanupUnconfirmedError,
  );
  native.base.release.mockResolvedValue(releaseOf("deletion"));

  await pool.close("c1");

  expect(native.base.release).toHaveBeenCalledTimes(2);
  expect(pool.describe()).toEqual([]);
});

it("treats a rejecting release as unconfirmed", async () => {
  const native = nativeOf();
  const failure = new Error("kill");
  native.base.release.mockRejectedValueOnce(failure);
  const { pool } = poolOf([native]);
  await (await pool.open(openingOf().opening)).close();

  await expect(pool.close("c1")).rejects.toBeInstanceOf(
    AcpCleanupUnconfirmedError,
  );

  expect(mocks.logCaughtError).toHaveBeenCalledWith(
    "PicaAcpSessionPool",
    failure,
  );
});

it("releases every session on shutdown, including one that is still starting", async () => {
  const resting = nativeOf();
  const starting = nativeOf();
  const { pool, runner } = poolOf([resting]);
  const { channel, base: channelBase } = channelOf("a1", "c2");
  await (await pool.open(openingOf().opening)).close();
  let finishStart: () => void = () => undefined;
  runner.open.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishStart = () =>
          resolve({
            session: starting.session,
            firstRound: Promise.resolve(turnOf()),
          });
      }),
  );
  const pending = pool.open(
    openingOf({
      session: conversationOf("c2"),
      bridge: { open: () => channel, attach: vi.fn() },
    }).opening,
  );
  await flush();

  await pool.closeAll();

  expect(resting.base.release).toHaveBeenCalledWith("shutdown");
  expect(channelBase.close).toHaveBeenCalled();
  finishStart();
  const session = await pending;
  await session.close();
  expect(starting.base.release).toHaveBeenCalledWith("failure");
});

it("reclaims the longest resting session first and one at a time", async () => {
  let clock = 0;
  const now = (): Date => new Date(++clock * 1000);
  const older = nativeOf();
  const newer = nativeOf();
  const stuck = nativeOf({ isConfirmed: false });
  const { pool } = poolOf([older, newer, stuck], 5, now);
  expect(pool.reclaimIdle()).toBe(false);
  await (
    await pool.open(openingOf({ session: conversationOf("c1") }).opening)
  ).close();
  await (
    await pool.open(openingOf({ session: conversationOf("c2") }).opening)
  ).close();
  await (
    await pool.open(openingOf({ session: conversationOf("c3") }).opening)
  ).close();
  await expect(pool.close("c3")).rejects.toBeInstanceOf(
    AcpCleanupUnconfirmedError,
  );
  const busy = await pool.open(
    openingOf({ session: conversationOf("c1") }).opening,
  );
  await busy.close();

  expect(pool.reclaimIdle()).toBe(true);
  expect(pool.reclaimIdle()).toBe(false);
  await flush();

  expect(newer.base.release).toHaveBeenCalledWith("capacity");
  expect(older.base.release).not.toHaveBeenCalledWith("capacity");
  expect(pool.reclaimIdle()).toBe(true);
  await flush();
  expect(older.base.release).toHaveBeenCalledWith("capacity");
  expect(pool.reclaimIdle()).toBe(true);
  await flush();
  expect(stuck.base.release).toHaveBeenLastCalledWith("capacity");
});

it("does not reclaim a session that a job holds", async () => {
  const { pool } = poolOf([nativeOf()]);
  await pool.open(openingOf().opening);

  expect(pool.reclaimIdle()).toBe(false);
});

it("reports the state of a chat", async () => {
  const native = nativeOf({ isConfirmed: false });
  const { pool } = poolOf([native], 5, () => new Date(0));
  expect(pool.stateOf("c1")).toBeNull();
  const session = await pool.open(openingOf().opening);
  expect(pool.stateOf("c1")).toBe("busy");
  await session.close();
  expect(pool.stateOf("c1")).toBe("idle");
  expect(pool.describe()).toEqual([
    {
      instanceId: "instance",
      agentId: "a1",
      agentName: "Agent",
      conversation: "Chat",
      state: "idle",
      lastActivityAt: "1970-01-01T00:00:00.000Z",
    },
  ]);

  await expect(pool.close("c1")).rejects.toBeInstanceOf(
    AcpCleanupUnconfirmedError,
  );

  expect(pool.stateOf("c1")).toBeNull();
  expect(pool.describe()).toEqual([]);
});

it("skips an agent session that has no native session yet", async () => {
  const { pool } = poolOf([nativeOf()]);
  await (await pool.open(openingOf().opening)).close();
  const { entries } = pool as unknown as {
    entries: Map<string, { native: unknown }>;
  };
  const entry = entries.get("c1");
  if (entry) entry.native = null;

  await expect(pool.closeForAgent("a1")).resolves.toBeUndefined();
});
