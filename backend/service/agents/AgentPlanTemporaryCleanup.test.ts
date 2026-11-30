import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  removePlanTemporaryRun,
  removePlanTemporaryStep,
  temporaryPlanRunIds,
} from "@/backend/agents/PlanRunTemporaryDirectory";
import { AgentPlanPausedError } from "@/backend/error/AgentPlanPausedError";
import { logCaughtError } from "@/backend/logging/Logger";

import {
  cleanupEndedPlanTemporaryDirectory,
  cleanupFinishedStepTemporaryDirectory,
  cleanupOrphanedPlanTemporaryDirectories,
  isPlanTemporaryDirectoryReclaimable,
  retainedTemporaryIds,
} from "./AgentPlanTemporaryCleanup";
import { hasNoSessionProcesses } from "./AgentPlanRecovery";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

vi.mock("@/backend/agents/PlanRunTemporaryDirectory", () => ({
  removePlanTemporaryRun: vi.fn(),
  removePlanTemporaryStep: vi.fn(),
  temporaryPlanRunIds: vi.fn(),
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentPlanRecovery", () => ({ hasNoSessionProcesses: vi.fn() }));

function nodeOf(overrides: object = {}): never {
  return stubOf({
    run: { id: "run-1" },
    step: { step: { id: "step-1" } },
    record: { closeout: "confirmed" },
    ...overrides,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("cleanupFinishedStepTemporaryDirectory", () => {
  it("removes the step directory after a confirmed closeout", async () => {
    vi.mocked(removePlanTemporaryStep).mockResolvedValue(undefined);
    await cleanupFinishedStepTemporaryDirectory(nodeOf(), new Error("x"));
    expect(removePlanTemporaryStep).toHaveBeenCalledWith({
      runId: "run-1",
      stepId: "step-1",
    });
  });

  it("keeps the directory for session groups, open closeouts and pauses", async () => {
    await cleanupFinishedStepTemporaryDirectory(
      nodeOf({ sessionGroup: {} }),
      null,
    );
    await cleanupFinishedStepTemporaryDirectory(
      nodeOf({ record: undefined }),
      null,
    );
    await cleanupFinishedStepTemporaryDirectory(
      nodeOf(),
      new AgentPlanPausedError(),
    );
    expect(removePlanTemporaryStep).not.toHaveBeenCalled();
  });

  it("logs a failed removal instead of throwing", async () => {
    const error = new Error("disk");
    vi.mocked(removePlanTemporaryStep).mockRejectedValue(error);
    await cleanupFinishedStepTemporaryDirectory(nodeOf(), null);
    expect(logCaughtError).toHaveBeenCalledWith("AgentPlanStepRunner", error);
  });
});

describe("cleanupEndedPlanTemporaryDirectory", () => {
  it("keeps the directory of an active run", async () => {
    await cleanupEndedPlanTemporaryDirectory(stubOf({ status: "running" }));
    expect(removePlanTemporaryRun).not.toHaveBeenCalled();
  });

  it("keeps the directory while session processes remain", async () => {
    vi.mocked(hasNoSessionProcesses).mockResolvedValue(false);
    await cleanupEndedPlanTemporaryDirectory(stubOf({ status: "done" }));
    expect(removePlanTemporaryRun).not.toHaveBeenCalled();
  });

  it("removes the directory of an ended run without processes", async () => {
    vi.mocked(hasNoSessionProcesses).mockResolvedValue(true);
    await cleanupEndedPlanTemporaryDirectory(
      stubOf({
        id: "run-1",
        status: "done",
      }),
    );
    expect(removePlanTemporaryRun).toHaveBeenCalledWith("run-1");
  });
});

describe("cleanupOrphanedPlanTemporaryDirectories", () => {
  it("cleans known runs and leaves unknown owners", async () => {
    vi.mocked(temporaryPlanRunIds).mockResolvedValue(["a", "b"]);
    vi.mocked(hasNoSessionProcesses).mockResolvedValue(true);
    const find = vi.fn(async (id: string) =>
      id === "a" ? stubOf({ id: "a", status: "done" }) : null,
    );
    await cleanupOrphanedPlanTemporaryDirectories(find);
    expect(removePlanTemporaryRun).toHaveBeenCalledTimes(1);
    expect(removePlanTemporaryRun).toHaveBeenCalledWith("a");
  });
});

describe("isPlanTemporaryDirectoryReclaimable", () => {
  const abandonedBefore = Date.parse("2026-01-10T00:00:00Z");

  async function reclaimable(run: object | null): Promise<boolean> {
    return isPlanTemporaryDirectoryReclaimable(
      async () => stubOf(run),
      "run",
      abandonedBefore,
    );
  }

  it("keeps unknown and active runs", async () => {
    await expect(reclaimable(null)).resolves.toBe(false);
    await expect(reclaimable({ status: "running" })).resolves.toBe(false);
  });

  it("keeps a failed run until it is abandoned", async () => {
    vi.mocked(hasNoSessionProcesses).mockResolvedValue(true);
    await expect(
      reclaimable({
        status: "failed",
        startedAt: "2026-01-01T00:00:00Z",
        endedAt: "2026-01-11T00:00:00Z",
      }),
    ).resolves.toBe(false);
    await expect(
      reclaimable({
        status: "failed",
        startedAt: "2026-01-01T00:00:00Z",
        endedAt: "2026-01-05T00:00:00Z",
      }),
    ).resolves.toBe(true);
    await expect(
      reclaimable({ status: "failed", startedAt: "2026-01-02T00:00:00Z" }),
    ).resolves.toBe(true);
  });

  it("follows the process verdict for a finished run", async () => {
    vi.mocked(hasNoSessionProcesses).mockResolvedValue(false);
    await expect(
      reclaimable({ status: "done", startedAt: "2026-01-01T00:00:00Z" }),
    ).resolves.toBe(false);
  });
});

describe("retainedTemporaryIds", () => {
  it("collects run, session and script identifiers", () => {
    const run = stubOf({
      id: "run",
      steps: [
        { session: { instanceId: "session" } },
        { script: { instanceId: "script" } },
        {},
      ],
    });
    expect([...retainedTemporaryIds([run])].sort()).toEqual(
      ["run", "script", "session"].sort(),
    );
  });
});
