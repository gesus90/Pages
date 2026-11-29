import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";
import { SerialQueue } from "@/backend/concurrency/SerialQueue";

import { RunnerCancellation } from "./RunnerCancellation";
import { RUNNER_STOP_DEADLINE_MILLISECONDS } from "./RunnerStopState";

import type { Mock } from "vitest";
import type { RunnerRecord } from "@/backend/database/repositories/runner/RunnerRepository";
import type {
  RunnerJob,
  RunnerReply,
  RunnerState,
} from "@/definition/RunnerProtocol";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: (name: string, work: () => Promise<void>) =>
    work(),
}));

const CONNECTION = "conn";
const JOB_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const ATTEMPT_ID = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-01-01T00:00:00.000Z");

function job(overrides: Partial<RunnerJob> = {}): RunnerJob {
  return {
    jobId: JOB_ID,
    sessionId: SESSION_ID,
    status: "running",
    plan: {
      planId: SESSION_ID,
      runId: SESSION_ID,
      stepId: "start",
      attemptId: ATTEMPT_ID,
      planRevision: 1,
    },
    ...overrides,
  };
}

function record(...jobs: RunnerJob[]): RunnerRecord {
  const state: RunnerState = {
    version: 1,
    sessionId: SESSION_ID,
    sequence: 0,
    lastEventId: null,
    jobs,
  };
  return {
    connectionId: CONNECTION,
    runnerId: SESSION_ID,
    tokenHash: "h",
    connectionRevision: 1,
    state,
  };
}

interface Setup {
  readonly cancellation: RunnerCancellation;
  readonly repository: {
    readonly find: Mock<() => Promise<RunnerRecord | null>>;
    readonly checkpoint: Mock<() => Promise<void>>;
  };
  readonly expire: Mock<() => Promise<void>>;
  readonly deliver: Mock<(connectionId: string, reply: RunnerReply) => void>;
}

function setup(current: RunnerRecord | null): Setup {
  const repository = {
    find: vi.fn(() => Promise.resolve(current)),
    checkpoint: vi.fn(() => Promise.resolve()),
  };
  const expire = vi.fn(() => Promise.resolve());
  const deliver = vi.fn<(connectionId: string, reply: RunnerReply) => void>();
  const cancellation = new RunnerCancellation({
    repository,
    writes: new SerialQueue(),
    expire,
    deliver,
  });
  return { cancellation, repository, expire, deliver };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.mocked(logCaughtError).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("RunnerCancellation.request", () => {
  it.each([
    ["an unknown connection", null],
    ["an unknown job", record()],
    ["a job without a plan", record(job({ plan: undefined }))],
    [
      "a confirmed closeout",
      record(
        job({
          cancellation: {
            requestedAt: NOW.toISOString(),
            closeout: "confirmed",
          },
        }),
      ),
    ],
  ])("ignores %s", async (name, current) => {
    const { cancellation, repository, deliver } = setup(current);

    await cancellation.request(CONNECTION, JOB_ID);

    expect(repository.checkpoint).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it("checkpoints a new request, delivers it once per window and arms the deadline", async () => {
    const { cancellation, repository, deliver, expire } = setup(
      record(job(), job({ jobId: SESSION_ID })),
    );

    await cancellation.request(CONNECTION, JOB_ID);
    await cancellation.request(CONNECTION, JOB_ID);

    expect(repository.checkpoint).toHaveBeenCalledTimes(2);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledWith(CONNECTION, {
      version: 1,
      type: "cancel",
      jobId: JOB_ID,
      sessionId: SESSION_ID,
      attemptId: ATTEMPT_ID,
      requestedAt: NOW.toISOString(),
    });
    await vi.advanceTimersByTimeAsync(RUNNER_STOP_DEADLINE_MILLISECONDS);
    expect(expire).not.toHaveBeenCalled();
  });

  it("redelivers a persisted request without a new checkpoint", async () => {
    const stored = job({ cancellation: { requestedAt: NOW.toISOString() } });
    const { cancellation, repository, deliver } = setup(record(stored));

    await cancellation.request(CONNECTION, JOB_ID);
    vi.advanceTimersByTime(2000);
    await cancellation.request(CONNECTION, JOB_ID);

    expect(repository.checkpoint).not.toHaveBeenCalled();
    expect(deliver).toHaveBeenCalledTimes(2);
  });
});

describe("RunnerCancellation deadline", () => {
  const stored = job({ cancellation: { requestedAt: NOW.toISOString() } });

  it("expires a stop that is still unconfirmed and arms only once", async () => {
    const { cancellation, expire } = setup(record(stored));

    await cancellation.request(CONNECTION, JOB_ID);
    await cancellation.request(CONNECTION, JOB_ID);
    await vi.advanceTimersByTimeAsync(RUNNER_STOP_DEADLINE_MILLISECONDS);
    await cancellation.request(CONNECTION, JOB_ID);
    await vi.advanceTimersByTimeAsync(RUNNER_STOP_DEADLINE_MILLISECONDS);

    expect(expire).toHaveBeenCalledOnce();
  });

  it("does not expire a stop that was confirmed or removed meanwhile", async () => {
    const confirmed = job({
      cancellation: { requestedAt: NOW.toISOString(), closeout: "confirmed" },
    });
    for (const later of [null, record(), record(confirmed)]) {
      const { cancellation, repository, expire } = setup(record(stored));
      await cancellation.request(CONNECTION, JOB_ID);
      repository.find.mockResolvedValue(later);

      await vi.advanceTimersByTimeAsync(RUNNER_STOP_DEADLINE_MILLISECONDS);

      expect(expire).not.toHaveBeenCalled();
    }
  });

  it("logs a failing deadline check", async () => {
    const { cancellation, repository } = setup(record(stored));
    await cancellation.request(CONNECTION, JOB_ID);
    repository.find.mockRejectedValue(new Error("db"));

    await vi.advanceTimersByTimeAsync(RUNNER_STOP_DEADLINE_MILLISECONDS);

    expect(logCaughtError).toHaveBeenCalledOnce();
  });
});

describe("RunnerCancellation deadline without a request time", () => {
  it("fires at once for a job that carries no stop request", async () => {
    const { cancellation, expire } = setup(record(job()));

    cancellation["watch"](CONNECTION, job());
    await vi.advanceTimersByTimeAsync(1);

    expect(expire).not.toHaveBeenCalled();
  });
});

describe("RunnerCancellation.replay", () => {
  it("delivers only unconfirmed persisted requests", async () => {
    const pending = job({ cancellation: { requestedAt: NOW.toISOString() } });
    const confirmed = job({
      jobId: SESSION_ID,
      cancellation: { requestedAt: NOW.toISOString(), closeout: "confirmed" },
    });
    const plain = job({ jobId: ATTEMPT_ID });
    const { cancellation, deliver } = setup(record(pending, confirmed, plain));

    cancellation.replay(CONNECTION);
    await vi.advanceTimersByTimeAsync(0);

    expect(deliver).toHaveBeenCalledOnce();
  });

  it("tolerates an unknown connection and logs a failing read", async () => {
    const unknown = setup(null);
    unknown.cancellation.replay(CONNECTION);
    await vi.advanceTimersByTimeAsync(0);

    expect(unknown.deliver).not.toHaveBeenCalled();

    const failing = setup(null);
    failing.repository.find.mockRejectedValue(new Error("db"));
    failing.cancellation.replay(CONNECTION);
    await vi.advanceTimersByTimeAsync(0);

    expect(logCaughtError).toHaveBeenCalledOnce();
  });
});
