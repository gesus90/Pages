import { afterEach, describe, expect, it, vi } from "vitest";

import {
  withRemoteProgress,
  type AgentPlanRemoteProgressSource,
} from "./AgentPlanRemoteProgress";

import type { AgentPlanRun } from "@/definition/AgentPlan";

const NOW = Date.parse("2026-01-01T00:01:00.000Z");

function runnersOf(job: object | null): AgentPlanRemoteProgressSource {
  return {
    progress: vi.fn(() => Promise.resolve(job)),
    historyPending: vi.fn(() => Promise.resolve(true)),
    contact: vi.fn(() => "contact"),
  } as unknown as AgentPlanRemoteProgressSource;
}

function remoteRun(remote?: object): AgentPlanRun {
  return {
    id: "run",
    steps: [
      { id: "local", execution: { target: { kind: "local" } } },
      { id: "none" },
      {
        id: "remote",
        remote,
        execution: {
          attemptId: "attempt",
          target: { kind: "remote", connectionId: "conn" },
        },
      },
    ],
  } as unknown as AgentPlanRun;
}

describe("withRemoteProgress", () => {
  afterEach(() => vi.useRealTimers());

  it("leaves local steps and unknown jobs untouched", async () => {
    const run = remoteRun();
    const result = await withRemoteProgress(run, runnersOf(null));
    expect(result.steps).toEqual(run.steps);
  });

  it("adds fresh facts of a job with an isolation launch", async () => {
    vi.useFakeTimers({ now: NOW });
    const job = {
      jobId: "j",
      sessionId: "s",
      status: "running",
      observedAt: "2026-01-01T00:00:59.000Z",
      launch: { isolation: "cgroup_v2" },
    };
    const result = await withRemoteProgress(remoteRun(), runnersOf(job));
    expect(result.steps[2].remote).toMatchObject({
      jobId: "j",
      canFreezeExecution: true,
      historyPending: true,
      isObservationStale: false,
      startedAt: null,
      closeout: "pending",
      contact: "contact",
    });
  });

  it("marks a stale observation and keeps stored facts", async () => {
    vi.useFakeTimers({ now: NOW });
    const job = {
      jobId: "j",
      status: "accepted",
      observedAt: "2026-01-01T00:00:00.000Z",
      launch: { isolation: "none" },
    };
    const result = await withRemoteProgress(
      remoteRun({ startedAt: "a", endedAt: "b", closeout: "done" }),
      runnersOf(job),
    );
    expect(result.steps[2].remote).toMatchObject({
      canFreezeExecution: false,
      isObservationStale: true,
      startedAt: "a",
      endedAt: "b",
      closeout: "done",
    });
  });

  it("treats a missing observation time as stale and a missing flag as false", async () => {
    const stale = await withRemoteProgress(
      remoteRun(),
      runnersOf({ jobId: "j", status: "running" }),
    );
    expect(stale.steps[2].remote).toMatchObject({
      isObservationStale: true,
      canFreezeExecution: false,
    });
    const frozen = await withRemoteProgress(
      remoteRun(),
      runnersOf({ jobId: "j", status: "done", canFreezeExecution: true }),
    );
    expect(frozen.steps[2].remote).toMatchObject({
      isObservationStale: false,
      canFreezeExecution: true,
    });
  });
});
