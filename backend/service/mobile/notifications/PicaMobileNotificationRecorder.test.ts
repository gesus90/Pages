import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError, logEvent } from "@/backend/logging/Logger";
import { detectPlanRunTransitions } from "@/backend/service/agents/AgentPlanRunTransitions";

import { PicaMobileNotificationRecorder } from "./PicaMobileNotificationRecorder";

import type { PicaMobileNotificationRecorderOptions } from "./PicaMobileNotificationRecorder";
import type { AgentPlanStartedStep } from "@/backend/service/agents/AgentPlanRunTransitions";
import type { AgentPlanRun } from "@/definition/AgentPlan";

vi.mock(import("@/backend/logging/Logger"), async (importOriginal) => ({
  ...(await importOriginal()),
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("@/backend/service/agents/AgentPlanRunTransitions", () => ({
  detectPlanRunTransitions: vi.fn(),
}));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

type Fn = ReturnType<typeof vi.fn>;

const START = Date.parse("2026-06-01T12:00:00.000Z");

const flow = {
  numberOf: (stepId: string) => (stepId === "a" ? 1 : null),
  isStep: (stepId: string) => stepId !== "hidden",
  isEntry: (stepId: string) => stepId === "entry",
};

function view(overrides: Record<string, unknown> = {}): AgentPlanRun {
  return stub({ id: "run", userId: "starter", planId: "plan", ...overrides });
}

function started(
  stepId: string,
  loopId: string | null = null,
  iteration: number | null = null,
): AgentPlanStartedStep {
  return { stepId, loopId, iteration, attempt: 1 };
}

interface Setup {
  readonly recorder: PicaMobileNotificationRecorder;
  readonly record: Fn;
  readonly onRecorded: Fn;
  readonly listActivated: Fn;
  readonly read: Fn;
  readonly listTeamRecipients: Fn;
}

function setup(
  overrides: Partial<PicaMobileNotificationRecorderOptions> = {},
): Setup {
  const record = vi.fn(async () => ({ eventId: "ev" }));
  const onRecorded = vi.fn();
  const listActivated = vi.fn(async () => [
    { deviceId: "dev", registeredAt: "2026-01-01T00:00:00.000Z" },
  ]);
  const read = vi.fn(async () => ({ status: "granted", flow }));
  const listTeamRecipients = vi.fn(async () => []);
  const recorder = new PicaMobileNotificationRecorder({
    registrations: stub({ listActivated }),
    events: stub({ record }),
    preferences: stub({ listTeamRecipients }),
    runs: stub({ read }),
    replayTtlSeconds: 900,
    onRecorded,
    now: () => new Date(Date.now()),
    bundlingMilliseconds: 10,
    retryDelayMilliseconds: 1,
    ...overrides,
  });

  return {
    recorder,
    record,
    onRecorded,
    listActivated,
    read,
    listTeamRecipients,
  };
}

function transitions(...values: unknown[]): void {
  vi.mocked(detectPlanRunTransitions).mockReturnValue(stub(values));
}

function change(recorder: PicaMobileNotificationRecorder): void {
  recorder.runChanged(view(), view());
}

async function drain(recorder: PicaMobileNotificationRecorder): Promise<void> {
  const stopped = recorder.stop();

  await vi.advanceTimersByTimeAsync(6_000);
  await stopped;
}

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  vi.mocked(logCaughtError).mockClear();
  vi.mocked(logEvent).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PicaMobileNotificationRecorder", () => {
  it("records a bundled step start for the starter", async () => {
    const { recorder, record, onRecorded } = setup();

    transitions({ kind: "steps_started", steps: [started("a")] });
    change(recorder);
    transitions({ kind: "steps_started", steps: [started("b")] });
    change(recorder);
    await vi.advanceTimersByTimeAsync(10);
    await drain(recorder);

    expect(record).toHaveBeenCalledTimes(1);
    const [write] = record.mock.calls[0] as [Record<string, unknown>];
    expect(write).toMatchObject({
      accountId: "starter",
      type: "step_started",
      deviceIds: ["dev"],
      reason: null,
      expiresAt: new Date(START + 900_000).toISOString(),
    });
    expect((write.candidates as { key: string }[]).map((c) => c.key)).toEqual([
      "step:a",
      "step:b",
    ]);
    expect(onRecorded).toHaveBeenCalledTimes(1);
  });

  it("announces loop iterations once per iteration and ignores the first", async () => {
    const { recorder, record } = setup();

    transitions({
      kind: "steps_started",
      steps: [
        started("m1", "loop", 2),
        started("m2", "loop", 2),
        started("m1", "loop", 3),
        started("m1", "loop", 1),
        started("m1", "loop", null),
        started("hidden"),
        started("entry"),
      ],
    });
    change(recorder);
    await drain(recorder);

    const keys = record.mock.calls.map(
      (call) =>
        (call[0] as { candidates: { key: string }[] }).candidates[0]?.key,
    );
    expect(keys).toEqual(["loop:loop:2", "loop:loop:3"]);
    const steps = (
      record.mock.calls[0]?.[0] as { candidates: { steps: unknown[] }[] }
    ).candidates[0]?.steps;
    expect(steps).toHaveLength(2);
  });

  it("stores nothing when no step is announceable", async () => {
    const { recorder, record } = setup();

    transitions({ kind: "steps_started", steps: [started("hidden")] });
    change(recorder);
    await drain(recorder);

    expect(record).not.toHaveBeenCalled();
  });

  it("stores nothing for starts when nobody may be told", async () => {
    const { recorder, record, read } = setup();
    read.mockResolvedValue({ status: "denied" });

    transitions({ kind: "steps_started", steps: [started("a")] });
    change(recorder);
    await drain(recorder);

    expect(record).not.toHaveBeenCalled();
  });

  it("records the ending of a run and flushes pending starts first", async () => {
    const { recorder, record } = setup();

    transitions({ kind: "steps_started", steps: [started("a")] });
    change(recorder);
    transitions({
      kind: "run_ended",
      ending: "work_done_closeout_open",
      reason: "closeout_open",
    });
    change(recorder);
    await drain(recorder);

    expect(
      record.mock.calls.map((call) => (call[0] as { type: string }).type),
    ).toEqual(["step_started", "run_failed"]);
    expect(record.mock.calls[1]?.[0]).toMatchObject({
      reason: "closeout_open",
      candidates: [{ key: "ended", steps: [] }],
    });
  });
});

describe("PicaMobileNotificationRecorder (2)", () => {
  it("records every ending type and ignores an interrupted run and other transitions", async () => {
    const { recorder, record } = setup();

    transitions(
      { kind: "run_ended", ending: "succeeded", reason: null },
      { kind: "run_ended", ending: "cancelled", reason: null },
      { kind: "run_ended", ending: "failed", reason: "plan_interrupted" },
      { kind: "run_paused" },
    );
    change(recorder);
    await drain(recorder);

    expect(
      record.mock.calls.map((call) => (call[0] as { type: string }).type),
    ).toEqual(["run_succeeded", "run_cancelled"]);
  });

  it("tells team members with devices and the right to read the run", async () => {
    const harness = setup();
    harness.listTeamRecipients.mockResolvedValue([
      { accountId: "member" },
      { accountId: "starter" },
      { accountId: "bad id" },
      { accountId: "nodevice" },
      { accountId: "denied" },
    ]);
    const device = [
      { deviceId: "d", registeredAt: "2026-01-01T00:00:00.000Z" },
    ];
    harness.listActivated
      .mockResolvedValueOnce(device)
      .mockResolvedValueOnce(device)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(device);
    harness.read
      .mockResolvedValueOnce({ status: "granted", flow })
      .mockResolvedValueOnce({ status: "granted", flow })
      .mockResolvedValueOnce({ status: "denied" });

    transitions({ kind: "run_ended", ending: "succeeded", reason: null });
    change(harness.recorder);
    await drain(harness.recorder);

    expect(
      harness.record.mock.calls.map(
        (call) => (call[0] as { accountId: string }).accountId,
      ),
    ).toEqual(["starter", "member"]);
  });

  it("stores nothing for unsafe identifiers or when nobody may be told", async () => {
    const harness = setup();
    transitions({ kind: "run_ended", ending: "succeeded", reason: null });

    for (const next of [
      view({ id: "" }),
      view({ userId: "a b" }),
      view({ planId: "p".repeat(201) }),
    ]) {
      harness.recorder.runChanged(view(), next);
    }
    harness.read.mockResolvedValue({ status: "gone" });
    change(harness.recorder);
    await drain(harness.recorder);

    expect(harness.record).not.toHaveBeenCalled();
    expect(harness.read).toHaveBeenCalledTimes(1);
  });

  it("skips devices registered after the event and tolerates an existing event", async () => {
    const late = setup();
    late.listActivated.mockResolvedValue([
      { deviceId: "dev", registeredAt: "2099-01-01T00:00:00.000Z" },
    ]);
    transitions({ kind: "run_ended", ending: "succeeded", reason: null });
    change(late.recorder);
    await drain(late.recorder);
    expect(late.record).not.toHaveBeenCalled();

    const known = setup();
    known.record.mockResolvedValue(null);
    change(known.recorder);
    await drain(known.recorder);
    expect(known.onRecorded).not.toHaveBeenCalled();
  });

  it("retries a failing decision and then succeeds", async () => {
    const harness = setup();
    harness.record
      .mockRejectedValueOnce(new Error("db"))
      .mockRejectedValueOnce(new Error("db"));
    transitions({ kind: "run_ended", ending: "succeeded", reason: null });

    change(harness.recorder);
    await drain(harness.recorder);

    expect(harness.record).toHaveBeenCalledTimes(3);
    expect(logCaughtError).not.toHaveBeenCalled();
  });
});

describe("PicaMobileNotificationRecorder (3)", () => {
  it("logs a lost event after the last attempt", async () => {
    const harness = setup();
    harness.record.mockRejectedValue(new Error("db"));
    transitions({ kind: "run_ended", ending: "succeeded", reason: null });

    change(harness.recorder);
    await drain(harness.recorder);

    expect(harness.record).toHaveBeenCalledTimes(3);
    expect(logCaughtError).toHaveBeenCalledTimes(1);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "pica_mobile.notifications.event_lost",
      }),
    );
  });

  it("works with the default timings and clock", async () => {
    const { recorder, record } = setup({
      bundlingMilliseconds: undefined,
      retryDelayMilliseconds: undefined,
      now: undefined,
    });
    record.mockRejectedValueOnce(new Error("db"));

    transitions({ kind: "steps_started", steps: [started("a")] });
    change(recorder);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(3_000);
    await recorder.stop();

    expect(record).toHaveBeenCalledTimes(2);
  });

  it("flushes pending starts on stop and ignores later changes", async () => {
    const { recorder, record } = setup();

    transitions({ kind: "steps_started", steps: [started("a")] });
    change(recorder);
    await drain(recorder);
    change(recorder);
    await vi.advanceTimersByTimeAsync(100);

    expect(record).toHaveBeenCalledTimes(1);
  });

  it("stops waiting for a hanging database after a few seconds", async () => {
    const { recorder, record } = setup();
    record.mockReturnValue(new Promise(() => undefined));
    transitions({ kind: "run_ended", ending: "succeeded", reason: null });

    change(recorder);
    await vi.advanceTimersByTimeAsync(0);
    const stopped = recorder.stop();
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(stopped).resolves.toBeUndefined();
  });
});
