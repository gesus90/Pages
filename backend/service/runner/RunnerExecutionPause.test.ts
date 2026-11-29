import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SerialQueue } from "@/backend/concurrency/SerialQueue";

import { RunnerExecutionPause } from "./RunnerExecutionPause";

import type { Mock } from "vitest";
import type { RunnerRecord } from "@/backend/database/repositories/runner/RunnerRepository";
import type { RunnerJob, RunnerReply } from "@/definition/RunnerProtocol";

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

function record(jobs: RunnerJob[], hasControl = true): RunnerRecord {
  return {
    connectionId: CONNECTION,
    runnerId: SESSION_ID,
    tokenHash: "h",
    connectionRevision: 1,
    state: {
      version: 1,
      sessionId: SESSION_ID,
      sequence: 0,
      lastEventId: null,
      ...(hasControl ? { executionControlVersion: 1 as const } : {}),
      jobs,
    },
  };
}

interface Setup {
  readonly pause: RunnerExecutionPause;
  readonly repository: { readonly checkpoint: Mock<() => Promise<void>> };
  readonly deliver: Mock<(connectionId: string, reply: RunnerReply) => void>;
}

function setup(...records: (RunnerRecord | null)[]): Setup {
  const find = vi.fn(() => Promise.resolve<RunnerRecord | null>(null));
  for (const entry of records) find.mockResolvedValueOnce(entry);
  const repository = { find, checkpoint: vi.fn(() => Promise.resolve()) };
  const deliver = vi.fn<(connectionId: string, reply: RunnerReply) => void>();
  return {
    pause: new RunnerExecutionPause(repository, new SerialQueue(), deliver),
    repository,
    deliver,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("RunnerExecutionPause.request", () => {
  it("persists and delivers a pause request", async () => {
    const stored = record([job(), job({ jobId: ATTEMPT_ID })]);
    const { pause, repository, deliver } = setup(stored, stored);

    await pause.request(CONNECTION, JOB_ID, true);

    const requested = {
      ...job(),
      isPaused: true,
      executionPauseRequestedAt: NOW.toISOString(),
    };
    expect(repository.checkpoint).toHaveBeenCalledWith(
      CONNECTION,
      expect.objectContaining({
        jobs: [requested, job({ jobId: ATTEMPT_ID })],
      }),
    );
    expect(deliver).toHaveBeenCalledWith(CONNECTION, {
      version: 1,
      type: "execution-pause",
      job: requested,
    });
  });

  it("keeps request timestamps strictly increasing", async () => {
    const stored = record([
      job({ executionPauseRequestedAt: "2026-01-01T00:00:05.000Z" }),
    ]);
    const { pause, deliver } = setup(stored, stored);

    await pause.request(CONNECTION, JOB_ID, false);

    expect(deliver.mock.calls[0]?.[1]).toMatchObject({
      job: {
        isPaused: false,
        executionPauseRequestedAt: "2026-01-01T00:00:05.001Z",
      },
    });
  });

  it.each([
    ["an unknown connection", null],
    ["an unknown job", record([])],
    ["a job without plan", record([job({ plan: undefined })])],
    [
      "a stopped job",
      record([job({ cancellation: { requestedAt: NOW.toISOString() } })]),
    ],
    ["a finished job", record([job({ status: "completed" })])],
  ])("ignores %s", async (label, stored) => {
    const first = record([]);
    const { pause, repository, deliver } = setup(first, stored);

    await pause.request(CONNECTION, JOB_ID, true);

    expect(repository.checkpoint).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it("ignores a runner that lost the capability meanwhile", async () => {
    const { pause, repository } = setup(
      record([job()]),
      record([job()], false),
    );

    await pause.request(CONNECTION, JOB_ID, true);

    expect(repository.checkpoint).not.toHaveBeenCalled();
  });

  it("falls back to a queue-only pause without the capability", async () => {
    const queued = job({ status: "queued" });
    const old = record([queued], false);
    const { pause, deliver } = setup(old, old);

    await pause.request(CONNECTION, JOB_ID, true);

    expect(deliver).toHaveBeenCalledWith(
      CONNECTION,
      expect.objectContaining({ type: "pause-queued" }),
    );
  });

  it("does nothing for a resume without the capability", async () => {
    const old = record([job()], false);
    const { pause, repository, deliver } = setup(old);

    await pause.request(CONNECTION, JOB_ID, false);

    expect(repository.checkpoint).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });
});
