import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { AgentPlanForcedLockRelease } from "./AgentPlanForcedLockRelease";
import { probeRunnerJobHost } from "./AgentPlanRunnerHostProbe";
import { findLiveLocalWriter } from "./AgentPlanWriterProcesses";
import { runOf } from "./recovery/AgentPlanRecoveryTestFixture";

import type { ForcedReleaseObstacles } from "@/backend/database/repositories/agent/AgentPlanForcedLockReleaseRepository";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type {
  ForcedReleaseExecution,
  ForcedReleaseTarget,
} from "./AgentPlanForcedLockRelease";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentPlanWriterProcesses", () => ({
  findLiveLocalWriter: vi.fn(),
}));
vi.mock("./AgentPlanRunnerHostProbe", () => ({
  probeRunnerJobHost: vi.fn(),
}));

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

type Dependencies = ConstructorParameters<typeof AgentPlanForcedLockRelease>[0];

const NONE: ForcedReleaseObstacles = {
  leases: [],
  owners: [],
  cleanups: [],
  apiCleanups: [],
  commands: [],
};

const TARGET: ForcedReleaseTarget = {
  actorId: "admin",
  plan: { id: "plan", name: "Plan", workspaceId: "ws" },
  runId: "run",
};

const NOW = "2026-01-02T00:00:00.000Z";
const ACQUIRED = "2026-01-01T00:00:00.000Z";

interface Options {
  readonly run?: AgentPlanRun | null;
  readonly held?: number;
  readonly isEngineActive?: boolean;
}

interface Fixture {
  readonly forced: AgentPlanForcedLockRelease;
  readonly release: ReturnType<
    typeof vi.fn<Dependencies["repository"]["release"]>
  >;
  readonly obstacles: ReturnType<
    typeof vi.fn<Dependencies["repository"]["obstacles"]>
  >;
  readonly isActive: ReturnType<
    typeof vi.fn<Dependencies["engine"]["isActive"]>
  >;
}

function fixture(options: Options = {}): Fixture {
  const run = options.run === undefined ? runOf() : options.run;
  const release = vi.fn<Dependencies["repository"]["release"]>(
    async (write) => {
      await write.verify(await obstacles({ runId: "run", workspaceId: "ws" }));
      return write.resources;
    },
  );
  const obstacles = vi.fn<Dependencies["repository"]["obstacles"]>(
    async () => NONE,
  );
  const isActive = vi.fn<Dependencies["engine"]["isActive"]>(
    () => options.isEngineActive ?? false,
  );
  const forced = new AgentPlanForcedLockRelease({
    repository: {
      holdings: async () =>
        Array.from({ length: options.held ?? 1 }, () => ({
          resource: "ws",
          acquiredAt: ACQUIRED,
        })),
      obstacles,
      release,
    },
    runs: { find: async () => run },
    engine: { isActive },
    runners: {
      contact: () => double({ state: "disconnected" }),
      progress: async () => undefined,
    },
  });
  return { forced, release, obstacles, isActive };
}

async function executionOf(
  subject: Fixture,
  overrides: Partial<ForcedReleaseExecution> = {},
): Promise<ForcedReleaseExecution> {
  const preview = await subject.forced.preview(TARGET);
  return {
    target: TARGET,
    source: "ui",
    reason: " stale ",
    previewDigest: preview.previewDigest,
    isUnverifiedEndConfirmed: false,
    verifyActor: async () => {},
    ...overrides,
  };
}

/** A failed run with a claim whose runner cannot be asked. */
const UNVERIFIABLE: AgentPlanRun = {
  ...runOf(),
  runnerJobs: [
    double({
      stepId: "step",
      connectionId: "connection",
      attemptId: "attempt",
      jobId: "job",
      closeout: "pending",
    }),
  ],
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  vi.mocked(findLiveLocalWriter).mockReset().mockResolvedValue(null);
  vi.mocked(logCaughtError).mockReset();
  vi.mocked(probeRunnerJobHost).mockResolvedValue({
    process: "not_checked",
    scope: "not_checked",
  });
});

describe("preview", () => {
  it("shows the reservations, their age and that nothing blocks", async () => {
    const preview = await fixture().forced.preview(TARGET);
    expect(preview).toMatchObject({
      planId: "plan",
      runId: "run",
      resources: ["ws"],
      acquiredAt: ACQUIRED,
      ageMilliseconds: 86_400_000,
      blockers: [],
      regularRefusal: null,
      canForceRelease: true,
      requiresUnverifiedConfirmation: false,
    });
  });

  it.each([null, runOf({ planId: "other" })])(
    "refuses a run that is not of the plan: %j",
    async (run) => {
      await expect(
        fixture({ run }).forced.preview(TARGET),
      ).rejects.toMatchObject({ code: "plan_run_unavailable" });
    },
  );

  it("refuses a run without a reservation", async () => {
    await expect(
      fixture({ held: 0 }).forced.preview(TARGET),
    ).rejects.toMatchObject({ refusal: { code: "no_reservation" } });
  });

  it("counts an active run as driven by the engine", async () => {
    const preview = await fixture({
      run: runOf({ status: "running" }),
    }).forced.preview(TARGET);
    expect(preview.blockers).toEqual([{ code: "run_active" }]);
    expect(preview.canForceRelease).toBe(false);
  });

  it("blocks on a live local writer", async () => {
    vi.mocked(findLiveLocalWriter).mockResolvedValue({
      stepId: "step",
      kind: "local_session",
      reason: "processes_remaining",
    });
    const preview = await fixture().forced.preview(TARGET);
    expect(preview.blockers).toEqual([
      {
        code: "local_writer_alive",
        stepId: "step",
        detail: "processes_remaining",
      },
    ]);
  });

  it("blocks when the local writers cannot be checked", async () => {
    vi.mocked(findLiveLocalWriter).mockRejectedValue(new Error("unreadable"));
    const preview = await fixture().forced.preview(TARGET);
    expect(preview.blockers).toEqual([
      { code: "local_writer_alive", detail: "unverifiable" },
    ]);
    expect(logCaughtError).toHaveBeenCalled();
  });
});

describe("release", () => {
  it("deletes the previewed reservations with the trimmed reason", async () => {
    const subject = fixture();
    const journal = vi.fn(async () => {});
    const verifyActor = vi.fn(async () => {});
    const execution = await executionOf(subject, { journal, verifyActor });
    expect(await subject.forced.release(execution)).toEqual(["ws"]);
    expect(verifyActor).toHaveBeenCalledTimes(2);
    const write = subject.release.mock.calls[0]?.[0];
    expect(write).toMatchObject({
      resources: ["ws"],
      workspaceId: "ws",
      journal,
      record: {
        actorId: "admin",
        source: "ui",
        entry: { reason: "stale", isUnverifiedEndConfirmed: false },
      },
    });
    expect(write?.record.logMessage).toContain("force-released by admin");
  });

  it("requires a reason before anything is read", async () => {
    const subject = fixture();
    const execution = await executionOf(subject, { reason: "  " });
    await expect(subject.forced.release(execution)).rejects.toMatchObject({
      refusal: { code: "reason_required" },
    });
    expect(subject.release).not.toHaveBeenCalled();
  });

  it("refuses with the first blocker", async () => {
    const subject = fixture();
    const execution = await executionOf(subject);
    subject.obstacles.mockResolvedValue({
      ...NONE,
      commands: [{ action: "stop" }],
    });
    await expect(subject.forced.release(execution)).rejects.toMatchObject({
      refusal: { code: "command_open" },
    });
    expect(subject.release).not.toHaveBeenCalled();
  });

  it("refuses when the facts changed since the preview", async () => {
    const subject = fixture();
    const execution = await executionOf(subject, {
      previewDigest: "0".repeat(64),
    });
    await expect(subject.forced.release(execution)).rejects.toMatchObject({
      refusal: { code: "preview_changed" },
    });
    expect(subject.release).not.toHaveBeenCalled();
  });

  it("needs the confirmation for an unverified end and records it", async () => {
    const subject = fixture({ run: UNVERIFIABLE });
    const execution = await executionOf(subject);
    await expect(subject.forced.release(execution)).rejects.toMatchObject({
      refusal: { code: "unverified_end_confirmation_required" },
    });
    await subject.forced.release({
      ...execution,
      isUnverifiedEndConfirmed: true,
    });
    expect(subject.release.mock.calls[0]?.[0].record.entry).toMatchObject({
      isUnverifiedEndConfirmed: true,
    });
  });

  it("stops inside the transaction when the engine took the run over", async () => {
    const subject = fixture();
    const execution = await executionOf(subject);
    subject.isActive.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(subject.forced.release(execution)).rejects.toMatchObject({
      refusal: { code: "engine_active" },
    });
  });

  it("stops inside the transaction for a new obligation", async () => {
    const subject = fixture();
    const execution = await executionOf(subject);
    subject.obstacles
      .mockResolvedValueOnce(NONE)
      .mockResolvedValueOnce({ ...NONE, commands: [{ action: "stop" }] });
    await expect(subject.forced.release(execution)).rejects.toMatchObject({
      refusal: { code: "command_open" },
    });
  });
});
