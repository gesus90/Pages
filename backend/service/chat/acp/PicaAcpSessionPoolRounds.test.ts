import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

const mocks = vi.hoisted(() => ({
  logCaughtError: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logCaughtError,
}));

import { AGENT_CHAT_IDLE_DEFAULT_MINUTES } from "@/definition/AgentSessionLimits";
import { PicaAcpSessionPool } from "./PicaAcpSessionPool";

import type {
  ConversationRelease,
  ConversationReleaseReason,
  ConversationRunnerSession,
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

it("releases a session whose round failed or ended unhealthy", async () => {
  const cases: Array<[Native, boolean]> = [
    [nativeOf(), false],
    [nativeOf(), false],
    [nativeOf(), true],
  ];
  cases[0]?.[0].base.round.mockResolvedValue(turnOf());
  const failures = [
    turnOf({ failure: "failed" }),
    turnOf({ errorCode: "modelUnavailable" }),
  ];
  for (const [index, failed] of failures.entries()) {
    const native = nativeOf();
    const { pool, runner } = poolOf([native]);
    runner.open.mockResolvedValueOnce({
      session: native.session,
      firstRound: Promise.resolve(failed),
    });
    const session = await pool.open(openingOf().opening);
    await session.turn;

    const closed = await session.close();

    expect(closed.isConfirmed, String(index)).toBe(true);
    expect(native.base.release).toHaveBeenCalledWith("failure");
  }
});

it("releases a session whose round rejected", async () => {
  const native = nativeOf();
  const { pool, runner } = poolOf([native]);
  const failure = new Error("round");
  runner.open.mockResolvedValueOnce({
    session: native.session,
    firstRound: Promise.reject(failure),
  });
  const session = await pool.open(openingOf().opening);

  await expect(session.turn).rejects.toBe(failure);
  await session.close();

  expect(native.base.release).toHaveBeenCalledWith("failure");
});

it("runs further rounds, steering and interrupts through the native session", async () => {
  const native = nativeOf({ withExtras: true });
  const { pool } = poolOf([native]);
  const session = await pool.open(openingOf().opening);
  const signal = new AbortController().signal;
  const observer = doubleOf<Parameters<NonNullable<typeof session.next>>[2]>(
    {},
  );

  await expect(session.next?.(doubleOf({}), signal, observer)).resolves.toBe(
    (await native.base.round.mock.results[0]?.value) ?? undefined,
  );
  await expect(session.steer?.([])).resolves.toBe("injected");
  await expect(session.interrupt?.()).resolves.toBe(true);
  await expect(session.cancelTool?.("note")).resolves.toBe(true);

  expect(native.base.steer).toHaveBeenCalledWith([]);
  expect(native.base.cancelTool).toHaveBeenCalledWith("note");
});

it("omits steering, interrupt and tool cancellation the runner lacks", async () => {
  const { pool } = poolOf([nativeOf()]);

  const session = await pool.open(openingOf().opening);

  expect(session.steer).toBeUndefined();
  expect(session.interrupt).toBeUndefined();
  expect(session.cancelTool).toBeUndefined();
});

it("keeps the default idle time when the settings cannot be read", async () => {
  vi.useFakeTimers();
  const native = nativeOf();
  const { pool, idle } = poolOf([native]);
  const failure = new Error("settings");
  idle.mockRejectedValue(failure);
  const session = await pool.open(openingOf().opening);

  await session.close();

  expect(mocks.logCaughtError).toHaveBeenCalledWith(
    "PicaAcpSessionPool",
    failure,
  );
  await vi.advanceTimersByTimeAsync(
    AGENT_CHAT_IDLE_DEFAULT_MINUTES * MINUTE - 1,
  );
  expect(native.base.release).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(native.base.release).toHaveBeenCalledWith("idle");
});

it("releases a resting session after its idle time", async () => {
  vi.useFakeTimers();
  const native = nativeOf();
  const { pool } = poolOf([native], 2);
  await (await pool.open(openingOf().opening)).close();

  await vi.advanceTimersByTimeAsync(2 * MINUTE);

  expect(native.base.release).toHaveBeenCalledWith("idle");
  expect(pool.stateOf("c1")).toBeNull();
});

function pendingIdle(idle: Mock): { answer: (minutes: number) => void } {
  const control = { answer: (minutes: number): void => void minutes };
  idle.mockImplementation(
    () =>
      new Promise<number>((resolve) => {
        control.answer = resolve;
      }),
  );
  return control;
}

it("starts no idle time when the session ended meanwhile", async () => {
  vi.useFakeTimers();
  const native = nativeOf();
  const { pool, idle } = poolOf([native]);
  const control = pendingIdle(idle);
  const session = await pool.open(openingOf().opening);
  const closing = session.close();
  await vi.advanceTimersByTimeAsync(0);
  await pool.close("c1");
  control.answer(1);
  await closing;

  await vi.advanceTimersByTimeAsync(5 * MINUTE);

  expect(native.base.release).toHaveBeenCalledTimes(1);
});

it("starts no idle time when a job took the session meanwhile", async () => {
  vi.useFakeTimers();
  const native = nativeOf();
  const { pool, idle } = poolOf([native]);
  const control = pendingIdle(idle);
  const session = await pool.open(openingOf().opening);
  const closing = session.close();
  await vi.advanceTimersByTimeAsync(0);
  await pool.open(openingOf().opening);
  control.answer(1);
  await closing;

  await vi.advanceTimersByTimeAsync(5 * MINUTE);

  expect(native.base.release).not.toHaveBeenCalled();
});

it("does not release an expired timer while a job holds the session", async () => {
  vi.useFakeTimers();
  const callbacks: Array<() => void> = [];
  const original = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay) => {
    callbacks.push(() => void callback());
    return original(callback, delay);
  });
  const native = nativeOf();
  const { pool } = poolOf([native]);
  await (await pool.open(openingOf().opening)).close();
  await pool.open(openingOf().opening);

  callbacks[0]?.();

  expect(native.base.release).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

it("frees a session whose process ended on its own once confirmed", async () => {
  const native = nativeOf();
  const { pool } = poolOf([native]);
  const { channel, base: channelBase } = channelOf();
  await pool.open(
    openingOf({ bridge: { open: () => channel, attach: vi.fn() } }).opening,
  );

  native.exit(releaseOf("failure"));
  await flush();

  expect(channelBase.close).toHaveBeenCalled();
  expect(pool.describe()).toEqual([]);
  expect(pool.stateOf("c1")).toBeNull();
});

it("keeps a session whose process end was not confirmed", async () => {
  const native = nativeOf();
  const { pool } = poolOf([native]);
  await pool.open(openingOf().opening);

  native.exit(releaseOf("failure", false));
  await flush();

  expect(pool.stateOf("c1")).toBeNull();
  expect(pool.keepWorkspace("c1", vi.fn())).toBe(false);
});

it("does not drop a newer session when an older process reports its end", async () => {
  const first = nativeOf();
  const second = nativeOf({ instanceId: "second" });
  const { pool } = poolOf([first, second]);
  const session = await pool.open(openingOf().opening);
  await session.close();
  await pool.close("c1");
  await pool.open(openingOf().opening);

  first.exit(releaseOf("deletion"));
  await flush();

  expect(pool.describe()[0]?.instanceId).toBe("second");
});
