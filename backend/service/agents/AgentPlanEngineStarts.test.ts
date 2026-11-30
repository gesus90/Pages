import { beforeEach, expect, it, vi } from "vitest";

import { SerialQueue } from "@/backend/concurrency/SerialQueue";
import { AgentPlanCallBlockedError } from "@/backend/error/AgentPlanCallBlockedError";
import { emptyAgentPlan } from "@/definition/AgentPlan";

import { AgentPlanEngineStarts } from "./AgentPlanEngineStarts";
import { readPlanSnapshot } from "./AgentPlanSnapshot";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanResourceStart } from "@/definition/AgentPlanResourceRelease";
import type { EngineDependencies } from "./AgentPlanEngineDependencies";
import type { ActivePlanRun } from "./AgentPlanRunState";
import type { AgentPlanSnapshot } from "./AgentPlanSnapshot";

const logCaughtError = vi.hoisted(() => vi.fn());

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError }));

function runOf(overrides: Partial<AgentPlanRun> = {}): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    planName: "Plan",
    planRevision: 1,
    userId: "user",
    startedAt: "2026-01-01T00:00:00Z",
    status: "running",
    stopRequested: false,
    steps: [],
    ...overrides,
  };
}

function snapshotOf(isCall = false): AgentPlanSnapshot {
  return readPlanSnapshot({
    plan: { ...emptyAgentPlan(), id: "plan", nodes: [], edges: [] },
    steps: [],
    invocation: isCall ? { id: "call" } : undefined,
  });
}

function activeOf(releaseDefinition?: () => Promise<void>): ActivePlanRun {
  return {
    groupCloseout: "open",
    hasPersistenceFailure: false,
    dispatched: new Set(),
    controllers: new Map([["node", new AbortController()]]),
    executions: new Set(),
    snapshot: snapshotOf(),
    view: runOf(),
    releaseDefinition,
  };
}

const release = vi.fn();
const releaseResources = vi.fn();
const reconcileResources = vi.fn();
const blockers = vi.fn();
const find = vi.fn();
const reset = vi.fn(
  async (
    unusedId: string,
    record: () => Promise<AgentPlanRun>,
  ): Promise<void> => {
    await record();
  },
);
const launch = vi.fn(async (run: AgentPlanRun) => run);

function startsOf(
  active: Map<string, ActivePlanRun>,
  withResources = true,
): AgentPlanEngineStarts {
  const dependencies: EngineDependencies = {
    runs: {
      insert: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      find,
    },
    start: { control: vi.fn() },
    steps: { run: vi.fn(), closeGroups: vi.fn() },
    startResources: withResources
      ? {
          release,
          releaseResources,
          reconcile: reconcileResources,
          blockers,
        }
      : undefined,
  };
  return new AgentPlanEngineStarts({
    dependencies,
    active,
    writes: new SerialQueue(),
    reset,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  release.mockResolvedValue([]);
  releaseResources.mockResolvedValue(["owner"]);
  blockers.mockResolvedValue([]);
});

it("launches a fresh start unchanged when cleanup confirmed everything", async () => {
  const run = runOf();
  const result = await startsOf(new Map()).run(run, snapshotOf(), launch);
  expect(release).toHaveBeenCalledWith(
    run,
    expect.anything(),
    expect.any(Function),
  );
  expect(result).toBe(run);
});

it("records the owners whose cleanup could not be confirmed", async () => {
  release.mockResolvedValue(["old-owner"]);
  const result = await startsOf(new Map()).run(runOf(), snapshotOf(), launch);
  expect(result.startCleanupUnconfirmed).toEqual(["old-owner"]);
});

it("starts without cleanup when no resource coordination exists", async () => {
  const run = runOf();
  expect(await startsOf(new Map(), false).run(run, snapshotOf(), launch)).toBe(
    run,
  );
});

it("does not clean up for a resume and rejects a call that is blocked", async () => {
  const resume = runOf({
    origin: {
      kind: "resume",
      runId: "old",
      mode: "new_session",
      checkpointVersion: null,
      reusedStepIds: [],
      retriedStepIds: [],
      reviewedStepIds: [],
      requestedAt: "2026-01-01T00:00:00Z",
    },
  });
  await startsOf(new Map()).run(resume, snapshotOf(), launch);
  expect(release).not.toHaveBeenCalled();

  blockers.mockResolvedValue([{ runId: "owner" }]);
  await expect(
    startsOf(new Map()).run(runOf(), snapshotOf(true), launch),
  ).rejects.toBeInstanceOf(AgentPlanCallBlockedError);
  expect(launch).toHaveBeenCalledTimes(1);
});

it("lets a free call start and a call without coordination start", async () => {
  await startsOf(new Map()).run(runOf(), snapshotOf(true), launch);
  await startsOf(new Map(), false).run(runOf(), snapshotOf(true), launch);
  expect(release).not.toHaveBeenCalled();
  expect(launch).toHaveBeenCalledTimes(2);
});

it("prepares an API producer through the resource release", async () => {
  const start: AgentPlanResourceStart = {
    id: "start",
    userId: "user",
    planId: "plan",
  };
  releaseResources.mockImplementation(
    async (unusedStart, unusedKeys, retire) => {
      await retire("run", async () => runOf());
      return ["owner"];
    },
  );
  expect(await startsOf(new Map()).prepare(start, ["key"])).toEqual(["owner"]);
  expect(releaseResources).toHaveBeenCalledWith(
    start,
    ["key"],
    expect.any(Function),
  );
  expect(await startsOf(new Map(), false).prepare(start, [])).toEqual([]);
});

it("retires an active run that a release replaced and aborts its executions", async () => {
  const releaseDefinition = vi.fn(async () => {});
  const active = activeOf(releaseDefinition);
  const controller = active.controllers.get("node");
  const map = new Map([["run", active]]);
  const retired = runOf({ status: "cancelled" });
  release.mockImplementation(async (unusedRun, unusedSnapshot, retire) => {
    await retire("run", async () => retired);
    await retire("other", async () => retired);
    return [];
  });
  await startsOf(map).run(runOf(), snapshotOf(), launch);
  expect(active.view).toBe(retired);
  expect(active.hasPersistenceFailure).toBe(true);
  expect(controller?.signal.aborted).toBe(true);
  expect(map.has("run")).toBe(false);
  expect(releaseDefinition).toHaveBeenCalledTimes(1);
});

it("logs a definition release that fails while retiring a run", async () => {
  const failure = new Error("hold");
  const active = activeOf(async () => {
    throw failure;
  });
  release.mockImplementation(async (unusedRun, unusedSnapshot, retire) => {
    await retire("run", async () => runOf());
    return [];
  });
  await startsOf(new Map([["run", active]])).run(runOf(), snapshotOf(), launch);
  expect(logCaughtError).toHaveBeenCalledWith("AgentPlanEngineStarts", failure);
});

it("retires an active run without a definition hold", async () => {
  release.mockImplementation(async (unusedRun, unusedSnapshot, retire) => {
    await retire("run", async () => runOf());
    return [];
  });
  const map = new Map([["run", activeOf()]]);
  await startsOf(map).run(runOf(), snapshotOf(), launch);
  expect(map.size).toBe(0);
});

it("reconciles only stopped runs that ended as cancelled or failed", async () => {
  const map = new Map([
    ["missing", activeOf()],
    ["running", activeOf()],
    ["stopping", activeOf()],
    ["with-release", activeOf()],
    ["without-release", activeOf()],
  ]);
  const releases = [
    {
      id: "r",
      userId: "user",
      targetRunId: "t",
      createdAt: "2026-01-01T00:00:00Z",
      resources: [],
      processes: [],
      confirmed: true,
    },
  ];
  const stored: Record<string, AgentPlanRun | undefined> = {
    missing: undefined,
    running: runOf({ status: "failed", stopRequested: false }),
    stopping: runOf({ status: "running", stopRequested: true }),
    "with-release": runOf({
      status: "cancelled",
      stopRequested: true,
      resourceReleases: releases,
    }),
    "without-release": runOf({ status: "failed", stopRequested: true }),
  };
  find.mockImplementation(async (id: string) => stored[id]);
  await startsOf(map).reconcile();
  expect(reconcileResources).toHaveBeenCalledTimes(1);
  expect(reconcileResources).toHaveBeenCalledWith(stored["with-release"]);
  expect(reset).toHaveBeenCalledTimes(1);
  expect(reset).toHaveBeenCalledWith("without-release", expect.any(Function));
  expect(map.has("with-release")).toBe(false);
});

it("retires a reconciled run that has releases without resource coordination", async () => {
  const releases = [
    {
      id: "r",
      userId: "user",
      targetRunId: "t",
      createdAt: "2026-01-01T00:00:00Z",
      resources: [],
      processes: [],
      confirmed: true,
    },
  ];
  find.mockResolvedValue(
    runOf({
      status: "failed",
      stopRequested: true,
      resourceReleases: releases,
    }),
  );
  await startsOf(new Map([["run", activeOf()]]), false).reconcile();
  expect(reconcileResources).not.toHaveBeenCalled();
});
