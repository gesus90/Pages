import { expect, it, vi } from "vitest";

const logs = vi.hoisted(() => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => logs);

import { PlanConversationRunner } from "./PlanConversationRunner";

import type { Mock } from "vitest";
import type { PlanSession } from "@/backend/agents/AgentPlanExecution";
import type {
  ConversationBridgeChannel,
  ConversationSessionOpened,
  ConversationSessionStart,
} from "@/backend/agents/ConversationSessionRunner";

const CLOSED = {
  exit: { code: 0, signal: null },
  endedAt: "2026-01-01T00:00:00.000Z",
  leftovers: 2,
  isConfirmed: true,
};

function asType<T>(value: unknown): T {
  return value as T;
}

function bridgeOf(): ConversationBridgeChannel {
  return asType<ConversationBridgeChannel>({ close: vi.fn() });
}

function startOf(
  bridge: ConversationBridgeChannel | null,
): ConversationSessionStart {
  return asType<ConversationSessionStart>({
    input: { instanceId: "instance-1" },
    signal: new AbortController().signal,
    observer: { identified: vi.fn() },
    bridge,
  });
}

interface Opened {
  readonly opened: ConversationSessionOpened;
  readonly open: Mock<
    (input: unknown, signal: unknown, observer: unknown) => Promise<PlanSession>
  >;
  readonly start: ConversationSessionStart;
}

async function openWith(
  native: object,
  start: ConversationSessionStart = startOf(null),
): Promise<Opened> {
  const open: Opened["open"] = vi.fn(() =>
    Promise.resolve(
      asType<PlanSession>({
        turn: Promise.resolve("turn"),
        close: vi.fn(() => Promise.resolve(CLOSED)),
        ...native,
      }),
    ),
  );
  const opened = await new PlanConversationRunner({ open }).open(start);
  return { opened, open, start };
}

it("opens a session, forwards the identifier and exposes the first round", async () => {
  const { opened, open, start } = await openWith({});
  const observer = asType<{ identified: (id: string) => void }>(
    open.mock.calls[0]?.[2],
  );
  expect(opened.session.instanceId).toBe("instance-1");
  await expect(opened.firstRound).resolves.toBe("turn");
  expect(opened.session).toMatchObject({ steer: undefined });
  expect(
    (opened.session as { nativeSessionId: () => unknown }).nativeSessionId(),
  ).toBeNull();
  observer.identified("native-1");
  expect(start.observer.identified).toHaveBeenCalledWith("native-1");
  expect(
    (opened.session as { nativeSessionId: () => unknown }).nativeSessionId(),
  ).toBe("native-1");
});

it("delegates steering, interrupting and tool cancelling to the native session", async () => {
  const native = {
    steer: vi.fn(() => Promise.resolve("steered")),
    interrupt: vi.fn(() => Promise.resolve(true)),
    cancelTool: vi.fn(() => Promise.resolve(true)),
  };
  const { opened } = await openWith(native);
  const { session } = opened;
  await expect(session.steer?.([])).resolves.toBe("steered");
  await expect(session.interrupt?.()).resolves.toBe(true);
  await expect(session.cancelTool?.("note")).resolves.toBe(true);
  expect(native.cancelTool).toHaveBeenCalledWith("note");
});

it("runs further rounds through the native session and traces the identifier", async () => {
  const next = vi.fn(
    (
      input: unknown,
      signal: unknown,
      observer: { identified: (id: string) => void },
    ) => {
      observer.identified("native-2");
      return Promise.resolve("round");
    },
  );
  const { opened } = await openWith({ next });
  const session = opened.session as unknown as {
    round: (i: unknown, s: AbortSignal, o: unknown) => Promise<unknown>;
    nativeSessionId: () => string | null;
  };
  const observer = { identified: vi.fn() };
  await expect(
    session.round({}, new AbortController().signal, observer),
  ).resolves.toBe("round");
  expect(observer.identified).toHaveBeenCalledWith("native-2");
  expect(session.nativeSessionId()).toBe("native-2");
});

it("refuses a further round when the native session has none", async () => {
  const { opened } = await openWith({});
  const session = opened.session as unknown as {
    round: (i: unknown, s: AbortSignal, o: unknown) => Promise<unknown>;
  };
  await expect(
    session.round({}, new AbortController().signal, {}),
  ).rejects.toMatchObject({ code: "general" });
});

it("closes the bridge first and keeps the first release record", async () => {
  const bridge = bridgeOf();
  const close = vi.fn(() => Promise.resolve(CLOSED));
  const { opened } = await openWith({ close }, startOf(bridge));
  const first = await opened.session.release("idle");
  const second = await opened.session.release("shutdown");
  expect(first).toEqual({ reason: "idle", ...CLOSED });
  expect(second).toBe(first);
  expect(bridge.close).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});

it("reports an unconfirmed release for a close that threw and allows a retry", async () => {
  const close = vi
    .fn()
    .mockRejectedValueOnce(new Error("boom"))
    .mockResolvedValueOnce(CLOSED);
  const { opened } = await openWith({ close });
  const failed = await opened.session.release("idle");
  expect(failed).toMatchObject({
    reason: "idle",
    exit: null,
    leftovers: 0,
    isConfirmed: false,
  });
  expect(logs.logCaughtError).toHaveBeenCalled();
  await expect(opened.session.release("idle")).resolves.toMatchObject({
    isConfirmed: true,
  });
});

it("never ends a session without a termination promise by itself", async () => {
  const { opened } = await openWith({});
  const outcome = await Promise.race([
    opened.session.exited,
    Promise.resolve("pending"),
  ]);
  expect(outcome).toBe("pending");
});

it("closes out a session whose process ends on its own", async () => {
  const { opened } = await openWith({ terminated: Promise.resolve() });
  await expect(opened.session.exited).resolves.toMatchObject({
    reason: "failure",
    isConfirmed: true,
  });
});

it("closes out a session whose termination promise rejects", async () => {
  logs.logCaughtError.mockClear();
  const { opened } = await openWith({
    terminated: Promise.reject(new Error("crash")),
  });
  await expect(opened.session.exited).resolves.toMatchObject({
    reason: "failure",
  });
  expect(logs.logCaughtError).toHaveBeenCalled();
});
