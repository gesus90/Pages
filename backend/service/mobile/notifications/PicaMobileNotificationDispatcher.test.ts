import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { PicaMobileNotificationDispatcher } from "./PicaMobileNotificationDispatcher";

import type { PicaMobileNotificationDispatcherOptions } from "./PicaMobileNotificationDispatcher";

vi.mock(import("@/backend/logging/Logger"), async (importOriginal) => ({
  ...(await importOriginal()),
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const START = Date.parse("2026-03-01T12:00:00.000Z");

type Fn = ReturnType<typeof vi.fn>;

interface Harness {
  readonly dispatcher: PicaMobileNotificationDispatcher;
  readonly deliveries: Record<string, Fn>;
  readonly events: Record<string, Fn>;
  readonly registrations: Record<string, Fn>;
  readonly runs: { read: Fn };
  readonly preferences: { find: Fn };
  readonly accounts: { isBindingValid: Fn };
  readonly vault: { decrypt: Fn };
  readonly sender: { ready: Fn; send: Fn };
  readonly clock: { time: number };
}

function delivery(overrides: Record<string, unknown> = {}): unknown {
  return {
    deliveryId: "dl",
    eventId: "ev",
    deviceId: "dev",
    accountId: "acc",
    runId: "run",
    eventType: "run_succeeded",
    seq: 2,
    attempts: 1,
    expiresAt: new Date(START + 600_000).toISOString(),
    ...overrides,
  };
}

function registration(overrides: Record<string, unknown> = {}): unknown {
  return {
    deviceId: "dev",
    accountId: "acc",
    sessionId: "sess",
    tokenEncrypted: "enc",
    locale: "en",
    preview: "hidden",
    registeredAt: "2026-01-01T00:00:00.000Z",
    activatedAt: "2026-01-01T00:00:01.000Z",
    ...overrides,
  };
}

function storedEvent(overrides: Record<string, unknown> = {}): unknown {
  return {
    eventId: "ev",
    accountId: "acc",
    planId: "plan",
    runId: "run",
    type: "run_succeeded",
    seq: 2,
    occurredAt: "2026-02-01T00:00:00.000Z",
    steps: null,
    stepCount: null,
    reason: null,
    ...overrides,
  };
}

const choices = {
  receiveNotifications: true,
  planAllStatuses: true,
  planInterruptions: true,
  planCompletions: true,
};

const granted = {
  status: "granted",
  relation: "starter",
  plan: { id: "plan", name: "Plan" },
  run: {
    steps: [{ id: "s1", name: "Build" }],
    loops: [],
  },
};

function build(
  overrides: Partial<PicaMobileNotificationDispatcherOptions> = {},
  claimed: readonly unknown[] = [delivery()],
): Harness {
  const clock = { time: START };
  const deliveries = {
    nextDueAt: vi.fn(async () => "2026-03-01T11:59:00.000Z"),
    releaseExpiredLocks: vi.fn(async () => undefined),
    expireDue: vi.fn(async () => undefined),
    claimDue: vi.fn(async () => claimed),
    hasNewerDelivery: vi.fn(async () => false),
    lastStepPushAt: vi.fn(async () => null),
    requeue: vi.fn(async () => undefined),
    finish: vi.fn(async () => undefined),
  };
  const events = {
    find: vi.fn(async () => storedEvent()),
    prune: vi.fn(async () => undefined),
  };
  const registrations = {
    find: vi.fn(async () => registration()),
    listAll: vi.fn(async () => []),
    removeBinding: vi.fn(async () => undefined),
  };
  const runs = { read: vi.fn(async () => granted) };
  const preferences = { find: vi.fn(async () => choices) };
  const accounts = { isBindingValid: vi.fn(async () => true) };
  const vault = { decrypt: vi.fn(() => "plain-token") };
  const sender = {
    ready: vi.fn(async () => true),
    send: vi.fn(async () => ({ kind: "sent" })),
  };
  const dispatcher = new PicaMobileNotificationDispatcher({
    deliveries: stub(deliveries),
    events: stub(events),
    registrations: stub(registrations),
    runs: stub(runs),
    preferences: stub(preferences),
    accounts: stub(accounts),
    vault: stub(vault),
    sender: stub(sender),
    instanceId: async () => "instance",
    now: () => new Date(clock.time),
    ...overrides,
  });

  return {
    dispatcher,
    deliveries,
    events,
    registrations,
    runs,
    preferences,
    accounts,
    vault,
    sender,
    clock,
  };
}

/** Runs exactly one pass and waits until it has finished. */
async function runPass(harness: Harness): Promise<void> {
  harness.dispatcher.start();
  await vi.advanceTimersByTimeAsync(0);
  await harness.dispatcher.stop();
}

function finished(harness: Harness): unknown[] {
  return harness.deliveries.finish.mock.calls.map((call) => [call[1], call[2]]);
}

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.mocked(logEvent).mockClear();
  vi.mocked(logCaughtError).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PicaMobileNotificationDispatcher", () => {
  it("sends a generic push and records it as sent", async () => {
    const harness = build();

    await runPass(harness);

    expect(harness.sender.send).toHaveBeenCalledTimes(1);
    expect(finished(harness)).toEqual([["sent", "accepted"]]);
    expect(harness.sender.send.mock.calls[0]?.[0]).toMatchObject({
      token: "plain-token",
      ttlSeconds: 600,
    });
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ level: "debug" }),
    );
  });

  it("sends the details of a step push for a device that asked for them", async () => {
    const steps = [
      {
        instanceId: "i1",
        stepId: "s1",
        loopId: null,
        number: 1,
        attempt: 1,
        iteration: null,
      },
    ];
    const harness = build();
    harness.events.find.mockResolvedValue(
      storedEvent({ type: "step_started", steps, stepCount: 3 }),
    );
    harness.registrations.find.mockResolvedValue(
      registration({ preview: "details" }),
    );

    await runPass(harness);

    expect(finished(harness)).toEqual([["sent", "accepted"]]);
  });

  it("sends the details of an event without steps or counts", async () => {
    const harness = build();
    harness.registrations.find.mockResolvedValue(
      registration({ preview: "details" }),
    );

    await runPass(harness);

    expect(finished(harness)).toEqual([["sent", "accepted"]]);
  });
});

describe("PicaMobileNotificationDispatcher (2)", () => {
  it("drops what no longer applies", async () => {
    const cases: [string, (harness: Harness) => void][] = [
      [
        "registration_missing",
        (h) => h.registrations.find.mockResolvedValue(null),
      ],
      [
        "registration_missing",
        (h) =>
          h.registrations.find.mockResolvedValue(
            registration({ accountId: "other" }),
          ),
      ],
      [
        "registration_missing",
        (h) =>
          h.registrations.find.mockResolvedValue(
            registration({ activatedAt: null }),
          ),
      ],
      ["event_missing", (h) => h.events.find.mockResolvedValue(null)],
      [
        "choice_disabled",
        (h) =>
          h.preferences.find.mockResolvedValue({
            ...choices,
            receiveNotifications: false,
          }),
      ],
      [
        "before_registration",
        (h) =>
          h.registrations.find.mockResolvedValue(
            registration({ registeredAt: "2026-02-02T00:00:00.000Z" }),
          ),
      ],
      [
        "rights_revoked",
        (h) => h.runs.read.mockResolvedValue({ status: "denied" }),
      ],
    ];

    for (const [outcome, arrange] of cases) {
      const harness = build();
      arrange(harness);

      await runPass(harness);

      expect(finished(harness)).toEqual([["dropped", outcome]]);
      expect(harness.sender.send).not.toHaveBeenCalled();
    }
  });

  it("drops a step push replaced by a newer one", async () => {
    const harness = build({}, [delivery({ eventType: "step_started" })]);
    harness.deliveries.hasNewerDelivery.mockResolvedValue(true);

    await runPass(harness);

    expect(finished(harness)).toEqual([["dropped", "replaced_by_newer_event"]]);
  });

  it("removes the registration when its session ended or its token is unreadable", async () => {
    const ended = build();
    ended.accounts.isBindingValid.mockResolvedValue(false);
    await runPass(ended);
    expect(finished(ended)).toEqual([["dropped", "session_ended"]]);
    expect(ended.registrations.removeBinding).toHaveBeenCalledTimes(1);

    const unreadable = build();
    unreadable.vault.decrypt.mockReturnValue(null);
    await runPass(unreadable);
    expect(finished(unreadable)).toEqual([["dropped", "token_unreadable"]]);
    expect(unreadable.registrations.removeBinding).toHaveBeenCalledTimes(1);
  });
});

describe("PicaMobileNotificationDispatcher (3)", () => {
  it("holds a step push back, expires it when the wait outlasts it, and sends it later", async () => {
    const step = delivery({ eventType: "step_started" });
    const recent = new Date(START - 2_000).toISOString();

    const held = build({}, [step]);
    held.deliveries.lastStepPushAt.mockResolvedValue(recent);
    await runPass(held);
    expect(held.deliveries.requeue).toHaveBeenCalledWith(
      "dl",
      new Date(START + 8_000).toISOString(),
      "held_back",
      false,
    );

    const expiring = build({}, [
      delivery({
        eventType: "step_started",
        expiresAt: new Date(START + 5_000).toISOString(),
      }),
    ]);
    expiring.deliveries.lastStepPushAt.mockResolvedValue(recent);
    await runPass(expiring);
    expect(finished(expiring)).toEqual([["expired", "validity_elapsed"]]);

    const old = build({}, [step]);
    old.deliveries.lastStepPushAt.mockResolvedValue(
      new Date(START - 60_000).toISOString(),
    );
    await runPass(old);
    expect(finished(old)).toEqual([["sent", "accepted"]]);
  });

  it("expires a push whose validity is nearly over", async () => {
    const harness = build({}, [
      delivery({ expiresAt: new Date(START + 500).toISOString() }),
    ]);

    await runPass(harness);

    expect(finished(harness)).toEqual([["expired", "validity_elapsed"]]);
    expect(harness.sender.send).not.toHaveBeenCalled();
  });

  it("ends registration and delivery for a refused token", async () => {
    const harness = build();
    harness.sender.send.mockResolvedValue({ kind: "invalidToken" });

    await runPass(harness);

    expect(harness.registrations.removeBinding).toHaveBeenCalledTimes(1);
    expect(finished(harness)).toEqual([["dropped", "token_invalid"]]);
  });

  it("fails a rejected push and logs it as a warning", async () => {
    const harness = build();
    harness.sender.send.mockResolvedValue({ kind: "rejected" });

    await runPass(harness);

    expect(finished(harness)).toEqual([["failed", "rejected"]]);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ level: "warn" }),
    );
  });

  it("retries transient failures with the wait the service asked for", async () => {
    const harness = build();
    harness.sender.send.mockResolvedValue({
      kind: "retry",
      retryAfterSeconds: 100,
    });

    await runPass(harness);

    expect(harness.deliveries.requeue).toHaveBeenCalledWith(
      "dl",
      new Date(START + 100_000).toISOString(),
      "transient",
      true,
    );
  });

  it("retries an unavailable sender after at least a minute", async () => {
    const harness = build({}, [delivery({ attempts: 0 })]);
    harness.sender.send.mockResolvedValue({ kind: "unavailable" });

    await runPass(harness);

    expect(harness.deliveries.requeue).toHaveBeenCalledWith(
      "dl",
      new Date(START + 60_000).toISOString(),
      "sender_unavailable",
      true,
    );
  });

  it("caps the backoff of many attempts", async () => {
    const harness = build({}, [delivery({ attempts: 5 })]);
    harness.sender.send.mockResolvedValue({ kind: "retry" });

    await runPass(harness);

    expect(harness.deliveries.requeue).toHaveBeenCalledWith(
      "dl",
      new Date(START + 300_000).toISOString(),
      "transient",
      true,
    );
  });
});

describe("PicaMobileNotificationDispatcher (4)", () => {
  it("falls back to the longest backoff for an unreadable attempt count", async () => {
    const harness = build({}, [delivery({ attempts: Number.NaN })]);
    harness.sender.send.mockResolvedValue({ kind: "retry" });

    await runPass(harness);

    expect(harness.deliveries.requeue).toHaveBeenCalledWith(
      "dl",
      new Date(START + 300_000).toISOString(),
      "transient",
      true,
    );
  });

  it("skips an empty slot of the claimed batch and uses the system clock by default", async () => {
    const claimed = new Array<unknown>(3);
    claimed[0] = delivery();
    claimed[2] = delivery();
    const harness = build({ now: undefined }, claimed);

    await runPass(harness);

    expect(harness.deliveries.finish).toHaveBeenCalledTimes(2);
  });

  it("ends a delivery after the maximum attempts or when the retry outlasts it", async () => {
    const exhausted = build({}, [delivery({ attempts: 6 })]);
    exhausted.sender.send.mockResolvedValue({ kind: "retry" });
    await runPass(exhausted);
    expect(finished(exhausted)).toEqual([["failed", "retries_exhausted"]]);

    const late = build({}, [
      delivery({ expiresAt: new Date(START + 1_500).toISOString() }),
    ]);
    late.sender.send.mockResolvedValue({ kind: "retry", retryAfterSeconds: 5 });
    await runPass(late);
    expect(finished(late)).toEqual([["expired", "validity_elapsed"]]);
  });

  it("requeues an undecidable delivery and survives a failing requeue", async () => {
    const harness = build();
    harness.runs.read.mockRejectedValue(new Error("db"));

    await runPass(harness);

    expect(harness.deliveries.requeue).toHaveBeenCalledWith(
      "dl",
      expect.any(String),
      "undecided",
      true,
    );

    const broken = build();
    broken.runs.read.mockRejectedValue(new Error("db"));
    vi.mocked(logCaughtError).mockClear();
    broken.deliveries.requeue.mockRejectedValue(new Error("db again"));
    await runPass(broken);
    expect(logCaughtError).toHaveBeenCalledTimes(2);
  });

  it("does nothing when the process may not dispatch", async () => {
    const harness = build({ canDispatch: () => false });

    harness.dispatcher.start();
    harness.dispatcher.kick();

    expect(vi.getTimerCount()).toBe(0);
    await harness.dispatcher.stop();
    expect(harness.deliveries.nextDueAt).not.toHaveBeenCalled();
  });

  it("stops working when dispatch ownership is lost before a pass", async () => {
    let allowed = true;
    const harness = build({ canDispatch: () => allowed });

    harness.dispatcher.start();
    allowed = false;
    await vi.advanceTimersByTimeAsync(0);
    await harness.dispatcher.stop();

    expect(harness.deliveries.claimDue).not.toHaveBeenCalled();
    expect(harness.deliveries.releaseExpiredLocks).not.toHaveBeenCalled();
  });

  it("claims nothing when no delivery is due or the sender is not ready", async () => {
    const idle = build();
    idle.deliveries.nextDueAt.mockResolvedValue(null);
    await runPass(idle);
    expect(idle.deliveries.claimDue).not.toHaveBeenCalled();

    const blocked = build();
    blocked.sender.ready.mockResolvedValue(false);
    await runPass(blocked);
    expect(blocked.deliveries.claimDue).not.toHaveBeenCalled();

    const unconfigured = build({ sender: null });
    await runPass(unconfigured);
    expect(unconfigured.deliveries.claimDue).not.toHaveBeenCalled();
  });

  it("works through many deliveries with limited concurrency", async () => {
    const many = Array.from({ length: 6 }, (_, index) =>
      delivery({ deliveryId: `d${index}` }),
    );
    const harness = build({}, many);

    await runPass(harness);

    expect(harness.deliveries.finish).toHaveBeenCalledTimes(6);
  });
});

describe("PicaMobileNotificationDispatcher (5)", () => {
  it("sweeps registrations and prunes events once per maintenance interval", async () => {
    const harness = build();
    harness.deliveries.nextDueAt.mockResolvedValue(null);
    harness.registrations.listAll.mockResolvedValue([
      { accountId: "a", sessionId: "good" },
      { accountId: "b", sessionId: "bad" },
    ]);
    harness.accounts.isBindingValid
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    await runPass(harness);

    expect(harness.registrations.removeBinding).toHaveBeenCalledTimes(1);
    expect(harness.events.prune).toHaveBeenCalledTimes(1);
  });

  it("does not repeat maintenance within five minutes", async () => {
    const harness = build();
    harness.deliveries.nextDueAt.mockResolvedValue(null);

    harness.dispatcher.start();
    await vi.advanceTimersByTimeAsync(0);
    harness.clock.time += 60_000;
    await vi.advanceTimersByTimeAsync(30_000);
    await harness.dispatcher.stop();

    expect(harness.events.prune).toHaveBeenCalledTimes(1);
  });

  it("keeps maintenance going when one step fails", async () => {
    const harness = build();
    harness.deliveries.nextDueAt.mockResolvedValue(null);
    harness.registrations.listAll.mockRejectedValue(new Error("db"));
    harness.events.prune.mockRejectedValue(new Error("db"));

    await runPass(harness);

    expect(harness.events.prune).toHaveBeenCalledTimes(1);
    expect(logCaughtError).toHaveBeenCalledTimes(2);
  });

  it("logs a failing pass and falls back to the idle wait", async () => {
    const harness = build();
    harness.deliveries.nextDueAt.mockRejectedValue(new Error("db"));

    harness.dispatcher.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(logCaughtError).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
    await harness.dispatcher.stop();
  });

  it("runs again soon after it handled something", async () => {
    const harness = build();

    harness.dispatcher.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(250);
    await harness.dispatcher.stop();

    expect(harness.deliveries.claimDue).toHaveBeenCalledTimes(2);
  });

  it("waits until the next delivery is due, within the idle limits", async () => {
    const soon = build({}, []);
    soon.deliveries.nextDueAt
      .mockResolvedValueOnce(null)
      .mockResolvedValue(new Date(START + 5_000).toISOString());
    soon.dispatcher.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(4_900);
    expect(soon.deliveries.nextDueAt).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(soon.deliveries.nextDueAt.mock.calls.length).toBeGreaterThan(2);
    await soon.dispatcher.stop();
  });

  it("does not schedule while the sender is blocked or missing", async () => {
    const harness = build({}, []);
    harness.sender.ready.mockResolvedValue(false);

    await vi.advanceTimersByTimeAsync(0);
    harness.dispatcher.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(vi.getTimerCount()).toBe(1);
    await harness.dispatcher.stop();
  });

  it("keeps the earlier timer and replaces a later one", async () => {
    const harness = build({}, []);
    harness.deliveries.nextDueAt.mockResolvedValue(null);

    harness.dispatcher.start();
    harness.dispatcher.kick();
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(0);
    const calls = harness.deliveries.nextDueAt.mock.calls.length;
    expect(vi.getTimerCount()).toBe(1);

    harness.dispatcher.kick();
    await vi.advanceTimersByTimeAsync(0);

    expect(harness.deliveries.nextDueAt.mock.calls.length).toBeGreaterThan(
      calls,
    );
    await harness.dispatcher.stop();
  });
});

describe("PicaMobileNotificationDispatcher (6)", () => {
  it("postpones a wake-up while a pass is still running", async () => {
    let release: (value: boolean) => void = () => undefined;
    const harness = build();
    harness.sender.ready.mockReturnValue(
      new Promise<boolean>((resolve) => {
        release = resolve;
      }),
    );

    harness.dispatcher.start();
    await vi.advanceTimersByTimeAsync(0);
    harness.dispatcher.kick();
    await vi.advanceTimersByTimeAsync(0);

    expect(vi.getTimerCount()).toBe(1);
    expect(harness.sender.ready).toHaveBeenCalledTimes(1);

    release(true);
    await harness.dispatcher.stop();
  });

  it("stops waiting for a hanging pass after a few seconds", async () => {
    const harness = build();
    harness.sender.ready.mockReturnValue(new Promise<boolean>(() => undefined));

    harness.dispatcher.start();
    await vi.advanceTimersByTimeAsync(0);
    const stopped = harness.dispatcher.stop();
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(stopped).resolves.toBeUndefined();
  });

  it("cancels the pending timer when stopped", async () => {
    const harness = build();

    harness.dispatcher.start();
    await harness.dispatcher.stop();

    expect(vi.getTimerCount()).toBe(0);
  });
});
