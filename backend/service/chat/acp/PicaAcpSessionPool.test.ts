import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

const mocks = vi.hoisted(() => ({
  logCaughtError: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logCaughtError,
}));

import { AcpCleanupUnconfirmedError } from "@/backend/error/AcpCleanupUnconfirmedError";
import { PicaAcpJobError } from "@/backend/error/PicaAcpJobError";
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

const MINUTE = 60_000;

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
  base: {
    signal: AbortSignal;
    observer: { identified: Mock };
    input: Mock;
  };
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
    listener: { update: vi.fn(), closed: vi.fn() },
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

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

it("starts a new session with the bridge credential and the prepared sequence", async () => {
  const native = nativeOf();
  const { pool, runner } = poolOf([native]);
  const { channel } = channelOf();
  const prepare = vi.fn(async () => 7);
  const { base, opening } = openingOf({
    prepare,
    bridge: { open: vi.fn(() => channel), attach: vi.fn() },
  });

  const session = await pool.open(opening);

  expect(prepare).toHaveBeenCalledWith(null);
  expect(base.input).toHaveBeenCalledWith(expect.objectContaining({ channel }));
  expect(runner.open).toHaveBeenCalledWith(
    expect.objectContaining({ bridge: channel, observer: base.observer }),
  );
  await expect(session.turn).resolves.toMatchObject({ output: "answer" });
  expect(pool.stateOf("c1")).toBe("busy");
  expect(pool.describe()).toEqual([
    expect.objectContaining({
      instanceId: "instance",
      agentId: "a1",
      state: "busy",
    }),
  ]);
});

it("starts without a bridge and without a prepare step", async () => {
  const { pool } = poolOf([nativeOf()]);
  const { opening } = openingOf();

  const session = await pool.open(opening);

  await expect(session.turn).resolves.toBeDefined();
  expect(pool.stateOf("c1")).toBe("busy");
});

it("refuses a bridge credential of another agent or conversation", async () => {
  for (const { channel } of [channelOf("other"), channelOf("a1", "other")]) {
    const { pool, runner } = poolOf([nativeOf()]);
    const { opening } = openingOf({
      bridge: { open: () => channel, attach: vi.fn() },
    });

    await expect(pool.open(opening)).rejects.toBeInstanceOf(PicaAcpJobError);

    expect(runner.open).not.toHaveBeenCalled();
    expect(pool.stateOf("c1")).toBeNull();
  }
});

it("forgets a session whose start failed", async () => {
  const { pool, runner } = poolOf([]);
  const { channel, base } = channelOf();
  const { opening } = openingOf({
    bridge: { open: () => channel, attach: vi.fn() },
  });

  await expect(pool.open(opening)).rejects.toThrow("no native session");

  expect(runner.open).toHaveBeenCalledTimes(1);
  expect(base.close).toHaveBeenCalled();
  expect(pool.describe()).toEqual([]);
});

it("refuses a second job while the session is lent", async () => {
  const { pool } = poolOf([nativeOf()]);
  await pool.open(openingOf().opening);

  await expect(pool.open(openingOf().opening)).rejects.toBeInstanceOf(
    PicaAcpJobError,
  );
});

it("links the stop of the job to the session while the job holds it", async () => {
  const native = nativeOf();
  const { pool, runner } = poolOf([native]);
  const job = new AbortController();
  const { opening } = openingOf({ signal: job.signal });

  const session = await pool.open(opening);
  const sessionSignal = (
    runner.open.mock.calls[0] as unknown as [{ signal: AbortSignal }]
  )[0].signal;
  expect(sessionSignal.aborted).toBe(false);
  job.abort("stop");

  expect(sessionSignal.aborted).toBe(true);
  expect(sessionSignal.reason).toBe("stop");
  await expect(session.close()).resolves.toMatchObject({ isConfirmed: true });
  expect(native.base.release).toHaveBeenCalledWith("stop");
});

it("aborts at once when the job was stopped before the start", async () => {
  const native = nativeOf();
  const { pool, runner } = poolOf([native]);
  const job = new AbortController();
  job.abort("early");
  const { opening } = openingOf({ signal: job.signal });

  await pool.open(opening);

  const sessionSignal = (
    runner.open.mock.calls[0] as unknown as [{ signal: AbortSignal }]
  )[0].signal;
  expect(sessionSignal.aborted).toBe(true);
});

it("detaches the stop of a finished job from the resting session", async () => {
  const native = nativeOf();
  const { pool, runner } = poolOf([native]);
  const job = new AbortController();
  const session = await pool.open(openingOf({ signal: job.signal }).opening);
  const sessionSignal = (
    runner.open.mock.calls[0] as unknown as [{ signal: AbortSignal }]
  )[0].signal;

  await session.close();
  job.abort("late");

  expect(sessionSignal.aborted).toBe(false);
});

it("lets a healthy session rest and reuses it for the next round", async () => {
  vi.useFakeTimers();
  const native = nativeOf();
  const { pool, runner, idle } = poolOf([native]);
  const { channel, base: channelBase } = channelOf();
  const attach = vi.fn();
  const bridge = { open: () => channel, attach };
  const first = openingOf({ bridge });
  const session = await pool.open(first.opening);
  await session.turn;

  const closed = await session.close();
  await session.close();

  expect(closed).toMatchObject({ exit: null, leftovers: 0, isConfirmed: true });
  expect(idle).toHaveBeenCalledTimes(1);
  expect(idle).toHaveBeenCalledWith("a1");
  expect(pool.stateOf("c1")).toBe("idle");

  const prepare = vi.fn(async (after: number | null) => (after ?? 0) + 1);
  const second = openingOf({ bridge, prepare, turn: vi.fn(() => ({ n: 2 })) });
  const reused = await pool.open(second.opening);

  expect(runner.open).toHaveBeenCalledTimes(1);
  expect(second.base.observer.identified).toHaveBeenCalledWith("native-1");
  expect(attach).toHaveBeenCalledWith(channel);
  expect(prepare).toHaveBeenCalledWith(null);
  expect(native.base.round).toHaveBeenCalledWith(
    { n: 2 },
    second.base.signal,
    second.base.observer,
  );
  await expect(reused.turn).resolves.toBeDefined();
  expect(channelBase.close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(native.base.release).not.toHaveBeenCalled();
});

it("reuses a resting session without credential, identifier or prepare step", async () => {
  const native = nativeOf({ nativeSessionId: null });
  const { pool } = poolOf([native]);
  const prepare = vi.fn(async () => 3);
  const session = await pool.open(openingOf({ prepare }).opening);
  await session.close();

  const second = openingOf({ prepare });
  await pool.open(second.opening);
  await session.close();
  const third = openingOf();
  await expect(pool.open(third.opening)).rejects.toBeInstanceOf(
    PicaAcpJobError,
  );

  expect(second.base.observer.identified).not.toHaveBeenCalled();
  expect(prepare).toHaveBeenLastCalledWith(3);
});

it("keeps the sequence when a reused session has nothing to prepare", async () => {
  const native = nativeOf();
  const { pool } = poolOf([native]);
  const session = await pool.open(
    openingOf({ prepare: vi.fn(async () => 4) }).opening,
  );
  await session.close();
  const prepare = vi.fn(async () => undefined);

  await pool.open(openingOf({ prepare }).opening);

  expect(prepare).toHaveBeenCalledWith(4);
});

it("releases a resting session whose reuse failed", async () => {
  const native = nativeOf();
  const { pool } = poolOf([native]);
  const session = await pool.open(openingOf().opening);
  await session.close();
  const failure = new Error("attach");
  const { channel } = channelOf();
  const withChannel = poolOf([nativeOf()]);
  await (async () => {
    const first = await withChannel.pool.open(
      openingOf({ bridge: { open: () => channel, attach: vi.fn() } }).opening,
    );
    await first.close();
    await expect(
      withChannel.pool.open(
        openingOf({
          bridge: {
            open: () => channel,
            attach: () => {
              throw failure;
            },
          },
        }).opening,
      ),
    ).rejects.toBe(failure);
    expect(withChannel.pool.stateOf("c1")).toBeNull();
  })();

  const retry = openingOf({
    observer: {
      identified: () => {
        throw failure;
      },
    },
  });
  await expect(pool.open(retry.opening)).rejects.toBe(failure);

  expect(native.base.release).toHaveBeenCalledWith("failure");
  expect(pool.describe()).toEqual([]);
});

it("replaces a session of another configuration after a confirmed release", async () => {
  const first = nativeOf();
  const second = nativeOf({ instanceId: "second" });
  const { pool, runner } = poolOf([first, second]);
  const session = await pool.open(openingOf().opening);
  await session.close();
  const changed = openingOf({ session: conversationOf("c1", "a1", "f2") });

  await pool.open(changed.opening);

  expect(first.base.release).toHaveBeenCalledWith("configuration");
  expect(runner.open).toHaveBeenCalledTimes(2);
  expect(pool.describe()[0]?.instanceId).toBe("second");
});

it("replaces a session of another agent", async () => {
  const first = nativeOf();
  const { pool } = poolOf([first, nativeOf()]);
  const session = await pool.open(openingOf().opening);
  await session.close();

  await pool.open(openingOf({ session: conversationOf("c1", "a2") }).opening);

  expect(first.base.release).toHaveBeenCalledWith("configuration");
});

it("refuses a new session while the earlier process is not confirmed gone", async () => {
  const first = nativeOf({ isConfirmed: false });
  const { pool } = poolOf([first, nativeOf()]);
  const session = await pool.open(openingOf().opening);
  await session.close();

  await expect(
    pool.open(openingOf({ session: conversationOf("c1", "a1", "f2") }).opening),
  ).rejects.toBeInstanceOf(AcpCleanupUnconfirmedError);
});

it("reconnects a session that was marked ending", async () => {
  const first = nativeOf({ isConfirmed: false });
  const { pool } = poolOf([first, nativeOf()]);
  const session = await pool.open(openingOf().opening);
  await session.close();
  await expect(pool.close("c1")).rejects.toBeInstanceOf(
    AcpCleanupUnconfirmedError,
  );
  first.base.release.mockResolvedValue(releaseOf("reconnect"));

  await pool.open(openingOf().opening);

  expect(first.base.release).toHaveBeenLastCalledWith("reconnect");
});
