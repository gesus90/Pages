import { describe, expect, it, vi } from "vitest";

import { RUNNER_RELEASE } from "@/definition/RunnerMaintenance";

import {
  digest,
  markRunnerSupport,
  matches,
  queuedRunnerJob,
  readRunnerAvailability,
  readRunnerPlanProgress,
  readRunnerProgress,
  repeatedRunnerJob,
} from "./RunnerServiceSupport";

import type { RunnerExecution } from "@/definition/RunnerExecution";
import type { RunnerCatalog } from "@/definition/RunnerProtocol";
import type { RunnerJob, RunnerPlanBinding } from "@/definition/RunnerProtocol";
import type { RunnerRecord } from "@/backend/database/repositories/runner/RunnerRepository";
import type { RunnerStore } from "./RunnerServiceSupport";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

function binding(
  overrides: Partial<RunnerPlanBinding> = {},
): RunnerPlanBinding {
  return {
    planId: "22222222-2222-4222-8222-222222222222",
    runId: "33333333-3333-4333-8333-333333333333",
    stepId: "start",
    attemptId: "44444444-4444-4444-8444-444444444444",
    planRevision: 1,
    ...overrides,
  };
}

function execution(kind: string): RunnerExecution {
  return { program: { kind } } as unknown as RunnerExecution;
}

function job(overrides: Partial<RunnerJob>): RunnerJob {
  return {
    jobId: "55555555-5555-4555-8555-555555555555",
    sessionId: SESSION_ID,
    status: "queued",
    ...overrides,
  };
}

function record(jobs: readonly RunnerJob[]): RunnerRecord {
  return { state: { jobs } } as unknown as RunnerRecord;
}

describe("credential digests", () => {
  it("hashes deterministically and compares in constant time", () => {
    expect(digest("token")).toMatch(/^[a-f0-9]{64}$/u);
    expect(matches("token", digest("token"))).toBe(true);
    expect(matches("other", digest("token"))).toBe(false);
  });
});

describe("repeatedRunnerJob", () => {
  const command = execution("cli");

  it("finds nothing for an unknown attempt", () => {
    expect(repeatedRunnerJob(record([]), binding(), command)).toBeUndefined();
  });

  it("returns the active job of an identical dispatch", () => {
    const active = job({ plan: binding(), execution: command });

    expect(repeatedRunnerJob(record([active]), binding(), command)).toBe(
      active,
    );
  });

  it("refuses a different binding or a different command of an active job", () => {
    const active = job({ plan: binding(), execution: command });

    expect(() =>
      repeatedRunnerJob(
        record([active]),
        binding({ planRevision: 2 }),
        command,
      ),
    ).toThrow("Conflicting runner plan binding");
    expect(() =>
      repeatedRunnerJob(record([active]), binding(), execution("script")),
    ).toThrow("Conflicting runner command");
  });

  it("prefers the active job over finished attempts", () => {
    const finished = job({
      jobId: "a",
      status: "failed",
      plan: binding(),
      execution: command,
    });
    const active = job({
      jobId: "b",
      status: "running",
      plan: binding(),
      execution: command,
    });

    expect(
      repeatedRunnerJob(record([finished, active]), binding(), command),
    ).toBe(active);
  });

  it("returns the last finished job for an identical retry", () => {
    const first = job({ status: "lost", plan: binding(), execution: command });
    const last = job({
      jobId: "last",
      status: "completed",
      plan: binding(),
      execution: command,
    });

    expect(repeatedRunnerJob(record([first, last]), binding(), command)).toBe(
      last,
    );
  });

  it("refuses a changed command after a finished job", () => {
    const finished = job({
      status: "interrupted",
      plan: binding(),
      execution: command,
    });

    expect(() =>
      repeatedRunnerJob(record([finished]), binding(), execution("script")),
    ).toThrow("Conflicting runner command");
  });

  it("allows an explicit rerun after a finished job", () => {
    const finished = job({
      status: "failed",
      plan: binding(),
      execution: command,
    });

    expect(
      repeatedRunnerJob(record([finished]), binding(), command, true),
    ).toBeUndefined();
  });
});

describe("queuedRunnerJob", () => {
  it("starts live history for a CLI program with a live runner", () => {
    const queued = queuedRunnerJob({
      sessionId: SESSION_ID,
      binding: binding(),
      execution: execution("cli"),
      hasLiveHistory: true,
    });

    expect(queued).toMatchObject({
      liveHistoryVersion: 1,
      outputJournalVersion: 2,
      historyCursor: 0,
      plan: binding(),
      sessionId: SESSION_ID,
      status: "queued",
    });
    expect(queued.jobId).toMatch(/^[a-f0-9-]{36}$/u);
  });

  it("omits history and optional parts otherwise", () => {
    const withoutHistory = queuedRunnerJob({
      sessionId: SESSION_ID,
      execution: execution("script"),
      hasLiveHistory: true,
    });
    const withoutLive = queuedRunnerJob({
      sessionId: SESSION_ID,
      execution: execution("cli"),
      hasLiveHistory: false,
    });
    const bare = queuedRunnerJob({
      sessionId: SESSION_ID,
      hasLiveHistory: true,
    });

    expect(withoutHistory.liveHistoryVersion).toBeUndefined();
    expect(withoutLive.liveHistoryVersion).toBeUndefined();
    expect(bare.execution).toBeUndefined();
    expect(bare.plan).toBeUndefined();
  });
});

describe("markRunnerSupport", () => {
  it("adds and removes a connection", () => {
    const connections = new Set<string>();

    markRunnerSupport(connections, "a", true);
    expect(connections.has("a")).toBe(true);
    markRunnerSupport(connections, "a", false);
    expect(connections.has("a")).toBe(false);
  });
});

describe("readRunnerProgress", () => {
  const runId = binding().runId;
  const attemptId = binding().attemptId;

  function store(overrides: Partial<RunnerStore>): RunnerStore {
    return overrides as unknown as RunnerStore;
  }

  it("returns a plain job of the live record", async () => {
    const live = job({ plan: binding() });
    const repository = store({ find: vi.fn(async () => record([live])) });

    await expect(
      readRunnerProgress(repository, "c", runId, attemptId),
    ).resolves.toBe(live);
  });

  it("falls back to the archive and survives missing archive support", async () => {
    const archived = job({ plan: binding() });
    const withArchive = store({
      find: vi.fn(async () => null),
      archivedAttempt: vi.fn(async () => archived),
    });
    const withoutArchive = store({ find: vi.fn(async () => null) });
    const planless = job({});
    const archivedWithoutPlan = store({
      find: vi.fn(async () => null),
      archivedAttempt: vi.fn(async () => planless),
    });
    const otherJob = job({ plan: binding({ runId: "other" }) });
    const mismatched = store({
      find: vi.fn(async () => record([otherJob])),
    });

    await expect(
      readRunnerProgress(withArchive, "c", runId, attemptId),
    ).resolves.toBe(archived);
    await expect(
      readRunnerProgress(archivedWithoutPlan, "c", runId, attemptId),
    ).resolves.toBe(planless);
    await expect(
      readRunnerProgress(withoutArchive, "c", runId, attemptId),
    ).resolves.toBeUndefined();
    await expect(
      readRunnerProgress(mismatched, "c", runId, attemptId),
    ).resolves.toBeUndefined();
  });

  it("attaches the native plan of a managed job by its recording attempt", async () => {
    const recordingAttemptId = "66666666-6666-4666-8666-666666666666";
    const nativePlan = vi.fn(async () => [
      { content: "x", status: "pending" as const },
    ]);
    const managed = job({
      plan: binding({ managed: true, recordingAttemptId }),
    });
    const plain = job({ plan: binding({ managed: true }) });

    const first = await readRunnerProgress(
      store({ find: async () => record([managed]), nativePlan }),
      "c",
      runId,
      attemptId,
    );
    const second = await readRunnerProgress(
      store({ find: async () => record([plain]), nativePlan }),
      "c",
      runId,
      attemptId,
    );
    const third = await readRunnerProgress(
      store({ find: async () => record([plain]) }),
      "c",
      runId,
      attemptId,
    );

    expect(nativePlan).toHaveBeenNthCalledWith(1, recordingAttemptId);
    expect(nativePlan).toHaveBeenNthCalledWith(2, attemptId);
    expect(first?.nativePlan).toHaveLength(1);
    expect(second?.nativePlan).toHaveLength(1);
    expect(third?.nativePlan).toBeUndefined();
  });
});

describe("readRunnerAvailability", () => {
  function catalog(isComplete: boolean): RunnerCatalog {
    return {
      generation: 1,
      checkedAt: new Date().toISOString(),
      isComplete,
      areToolsComplete: true,
      interpreters: [],
      tools: [],
      removedInterpreterIds: [],
    };
  }

  function current(): RunnerRecord {
    return {
      state: {
        runnerVersion: RUNNER_RELEASE,
        executionLeaseVersion: 1,
        planControlVersion: 1,
        managedExecutionVersion: 1,
      },
    } as unknown as RunnerRecord;
  }

  async function availability(input: {
    isPaired?: boolean;
    isReady?: boolean;
    hasCommunication?: boolean;
    record?: RunnerRecord | null;
    catalog?: RunnerCatalog;
  }): Promise<string | null> {
    return readRunnerAvailability({
      status: async () => ({
        isPaired: input.isPaired ?? true,
        isReady: input.isReady ?? true,
      }),
      hasCommunication: input.hasCommunication ?? true,
      record: async () =>
        input.record === undefined ? current() : input.record,
      catalog: async () => input.catalog,
    });
  }

  it("reports identity and offline states first", async () => {
    await expect(availability({ isPaired: false })).resolves.toBe(
      "remoteIdentity",
    );
    await expect(availability({ isReady: false })).resolves.toBe(
      "remoteOffline",
    );
  });

  it("reports a runner update for every missing contract", async () => {
    const state = current().state;
    const variants: (RunnerRecord | null)[] = [
      null,
      {
        state: { ...state, runnerVersion: "0.0.1" },
      } as unknown as RunnerRecord,
      {
        state: { ...state, runnerVersion: undefined },
      } as unknown as RunnerRecord,
      {
        state: { ...state, executionLeaseVersion: undefined },
      } as unknown as RunnerRecord,
      {
        state: { ...state, planControlVersion: undefined },
      } as unknown as RunnerRecord,
      {
        state: { ...state, managedExecutionVersion: undefined },
      } as unknown as RunnerRecord,
    ];

    for (const variant of variants)
      await expect(availability({ record: variant })).resolves.toBe(
        "remoteRunnerUpdate",
      );
    await expect(availability({ hasCommunication: false })).resolves.toBe(
      "remoteRunnerUpdate",
    );
  });

  it("separates a stale catalog from an available runner", async () => {
    await expect(availability({ catalog: catalog(true) })).resolves.toBeNull();
    await expect(availability({ catalog: catalog(false) })).resolves.toBe(
      "remoteCatalogStale",
    );
    await expect(availability({})).resolves.toBe("remoteCatalogStale");
  });
});

describe("readRunnerPlanProgress", () => {
  const runId = binding().runId;
  const attemptId = binding().attemptId;
  const attempts = [{ connectionId: "c", attemptId }];

  function store(overrides: Partial<RunnerStore>): RunnerStore {
    return overrides as unknown as RunnerStore;
  }

  it("reads each attempt singly without batch support and skips duplicates", async () => {
    const live = job({ plan: binding() });
    const find = vi.fn(async () => record([live]));
    const repository = store({ find });
    const missing = [
      ...attempts,
      ...attempts,
      { connectionId: "c", attemptId: "other" },
    ];

    const jobs = await readRunnerPlanProgress(repository, runId, missing);

    expect([...jobs.keys()]).toEqual([`c:${attemptId}`]);
    expect(find).toHaveBeenCalledTimes(2);
  });

  it("keeps the first wanted row of a batch read", async () => {
    const first = job({ plan: binding() });
    const second = job({ plan: binding(), status: "running" });
    const unplanned = job({});
    const unwanted = job({ plan: binding({ attemptId: "x" }) });
    const planAttempts = vi.fn(async () => [
      { connectionId: "c", job: unplanned, isArchived: false },
      { connectionId: "c", job: unwanted, isArchived: false },
      { connectionId: "c", job: first, isArchived: false },
      { connectionId: "c", job: second, isArchived: false },
    ]);

    const jobs = await readRunnerPlanProgress(
      store({ planAttempts }),
      runId,
      attempts,
    );

    expect(jobs.get(`c:${attemptId}`)).toBe(first);
    expect(jobs.size).toBe(1);
  });
});
